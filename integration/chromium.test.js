import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { browserFleet } from '../src/browser.js'
import { monitor } from '../src/monitor.js'

test('Chromium retries one empty 503, skips permanent failures and renders the monitor',
  { timeout: 30000 }, async t => {
    const hits = new Map()
    const site = createServer((req, res) => {
      const n = (hits.get(req.url) || 0) + 1
      hits.set(req.url, n)
      if (req.url === '/temporary' && n === 1) return res.writeHead(503).end()
      if (req.url === '/missing') return res.writeHead(404).end()
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Ready</h1>')
    })
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
    t.after(() => site.close())
    const url = 'http://127.0.0.1:' + site.address().port
    const executablePath = process.env.CHROMIUM_PATH
    const pool = browserFleet({ executablePath, max: 2, backoffMs: 5 })
    t.after(() => pool.close())
    const board = await monitor(pool)
    t.after(() => board.close())
    const a = pool.read('a', url + '/temporary', 'h1')
    const joined = pool.read('a', url + '/temporary', 'h1')
    const b = pool.read('b', url + '/normal', 'h1')
    assert.deepEqual(await Promise.all([a, joined, b]), ['Ready','Ready','Ready'])
    await assert.rejects(pool.read('c', url + '/missing', 'h1'))
    assert.equal(hits.get('/temporary'), 2)
    assert.equal(hits.get('/missing'), 1)
    assert.equal(pool.stats().retries, 1)
    assert.equal(pool.stats().failed, 1)
    const browser = await chromium.launch({ executablePath })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 375, height: 700 } })
    await page.goto(board.url)
    await page.waitForFunction(() => document.querySelector('#status').innerText === 'Connected')
    assert.equal(await page.locator('#completed').innerText(), '2')
    assert.equal(await page.locator('#joined').innerText(), '1')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await pool.read('d', url + '/after', 'h1')
    await page.waitForFunction(() => document.querySelector('#completed').innerText === '3')
  })

test('a refused connection recovers after the local service comes back',
  { timeout: 20000 }, async t => {
    const site = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Reconnected</p>')
    })
    const listen = port => new Promise((resolve, reject) => {
      site.once('error', reject)
      site.listen(port, '127.0.0.1', resolve)
    })
    await listen(0)
    const port = site.address().port
    await new Promise(resolve => site.close(resolve))
    const pool = browserFleet({ executablePath: process.env.CHROMIUM_PATH,
      max: 1, retries: 3, backoffMs: 350 })
    t.after(async () => {
      await pool.close()
      if (site.listening) site.close()
    })
    const read = pool.read('offline', 'http://127.0.0.1:' + port, 'p')
    const timeout = AbortSignal.timeout(10000)
    while (!pool.stats().retries && !pool.stats().failed && !pool.stats().completed) {
      timeout.throwIfAborted()
      await Promise.race([new Promise(resolve => setTimeout(resolve, 25)), read.catch(() => {})])
    }
    await listen(port)
    assert.equal(await read, 'Reconnected')
    assert.ok(pool.stats().retries > 0)
    assert.equal(pool.stats().failed, 0)
  })
