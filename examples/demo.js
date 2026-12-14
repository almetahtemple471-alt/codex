import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { browserFleet } from '../src/browser.js'
import { monitor } from '../src/monitor.js'

const fixture = createServer((req, res) => {
  const id = Number(req.url.slice(1))
  if (!Number.isSafeInteger(id) || id < 1) return res.writeHead(404).end()
  if (id % 5 === 0 && !failed.has(id)) {
    failed.add(id)
    return res.writeHead(503).end()
  }
  setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html' })
    .end('<h1>Sample ' + id + '</h1>'), 800)
})
const failed = new Set()
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + fixture.address().port
const pool = browserFleet({ max: 3, keep: 1, idleMs: 3000, executablePath: process.env.CHROMIUM_PATH })
const board = await monitor(pool)
console.log('Open the queue monitor at ' + board.url + ' (Ctrl+C to stop)')
let running = true
const abort = new AbortController()
process.once('SIGINT', () => { running = false; abort.abort() })
try {
  let id = 0
  while (running) {
    const batch = Array.from({ length: 12 }, () => {
      const key = String(++id)
      return pool.read(key, url + '/' + key, 'h1')
    })
    batch.push(pool.read(String(id), url + '/' + id, 'h1'))
    const results = await Promise.all(batch)
    console.log(results.length + ' reads finished', pool.stats())
    failed.clear()
    if (process.argv.includes('--once')) break
    await sleep(6500, undefined, { signal: abort.signal }).catch(e => {
      if (e.name !== 'AbortError') throw e
    })
  }
} finally {
  await pool.close()
  await board.close()
  fixture.close()
}
