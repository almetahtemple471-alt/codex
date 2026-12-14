import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { Fleet } from '../src/fleet.js'
import { monitor } from '../src/monitor.js'

const open = () => ({ close() {} })
const transient = () => Object.assign(new Error('offline'), { retryable: true })

test('reject invalid settings and invalid tasks', async () => {
  assert.throws(() => new Fleet(), TypeError)
  for (const option of [{ max: 0 }, { keep: 4 }, { idleMs: NaN }, { retries: -1 }]) {
    assert.throws(() => new Fleet({ open, ...option }), RangeError)
  }
  const pool = new Fleet({ open })
  await assert.rejects(pool.submit('', () => {}), TypeError)
  await pool.close()
})

test('bounded FIFO with exclusive ownership and graceful drain', async () => {
  const pool = new Fleet({ open, max: 2 })
  const active = new Set(), order = []
  const gate = Promise.withResolvers()
  const jobs = Array.from({ length: 12 }, (_, i) => pool.submit(String(i), async resource => {
    assert(!active.has(resource))
    active.add(resource)
    order.push(i)
    await gate.promise
    active.delete(resource)
    return i
  }))
  assert.equal(pool.stats().busy, 2)
  assert.equal(pool.stats().queued, 10)
  const done = pool.close()
  await assert.rejects(pool.submit('late', open), /closed/)
  gate.resolve()
  assert.deepEqual(await Promise.all(jobs), Array.from({ length: 12 }, (_, i) => i))
  assert.deepEqual(order, Array.from({ length: 12 }, (_, i) => i))
  await done
  assert.equal(pool.stats().slots, 0)
  await pool.close()
})

test('joins running and queued keys even at capacity, then permits reuse', async () => {
  const pool = new Fleet({ open, max: 1, backlog: 1 })
  const gate = Promise.withResolvers()
  const a = pool.submit('a', () => gate.promise)
  const b = pool.submit('b', () => 2)
  assert.equal(pool.submit('a', assert.fail), a)
  assert.equal(pool.submit('b', assert.fail), b)
  await assert.rejects(pool.submit('c', open), /capacity/)
  gate.resolve(1)
  assert.deepEqual(await Promise.all([a, b]), [1, 2])
  assert.equal(await pool.submit('b', () => 3), 3)
  assert.equal(pool.stats().joined, 2)
  await pool.close()
})

test('replaces a disconnected resource and caps retries', async () => {
  const closed = []
  let id = 0
  const pool = new Fleet({ max: 1, backoffMs: 1, retries: 2,
    open: () => ({ id: ++id, close() { closed.push(this.id) } }) })
  const result = await pool.submit('a', (resource, attempt) => {
    if (!attempt) throw transient()
    return resource.id
  })
  assert.equal(result, 2)
  await assert.rejects(pool.submit('b', () => { throw transient() }), /offline/)
  assert.deepEqual(closed, [1, 2, 3, 4])
  assert.equal(pool.stats().retries, 3)
  assert.equal(pool.stats().failed, 1)
  await pool.close()
})

test('failed startup and close errors do not block the next job', async () => {
  let attempts = 0
  const pool = new Fleet({ max: 1, open() {
    if (!attempts++) throw new Error('launch')
    return { close() { throw new Error('already gone') } }
  } })
  const a = pool.submit('a', assert.fail)
  const b = pool.submit('b', () => 2)
  await assert.rejects(a, /launch/)
  assert.equal(await b, 2)
  await pool.close()
  assert.equal(pool.stats().disposalErrors, 1)
  assert.equal(pool.stats().retries, 0)
})

test('idle retirement protects active resources and retains one warm slot', async () => {
  const pool = new Fleet({ max: 3, keep: 1, idleMs: 15, open })
  const gate = Promise.withResolvers()
  const long = pool.submit('slow', () => gate.promise)
  await Promise.all(['a','b'].map(k => pool.submit(k, () => 1)))
  await sleep(60)
  assert.equal(pool.stats().slots, 1)
  assert.equal(pool.stats().busy, 1)
  gate.resolve()
  await long
  await sleep(60)
  assert.equal(pool.stats().idle, 1)
  await pool.close()
})

test('no oversubscription while a slot closes', async () => {
  const release = Promise.withResolvers()
  const pool = new Fleet({ max: 1, keep: 0, idleMs: 10,
    open: () => ({ close: () => release.promise }) })
  await pool.submit('a', () => 1)
  await sleep(40)
  assert.equal(pool.stats().retiring, 1)
  const next = pool.submit('b', () => 2)
  assert.equal(pool.stats().queued, 1)
  release.resolve()
  assert.equal(await next, 2)
  await pool.close()
})

test('loopback monitor returns only counters and rejects writes', async t => {
  const pool = new Fleet({ open })
  const board = await monitor(pool)
  t.after(async () => { await board.close(); await pool.close() })
  await pool.submit('private-key-example', () => 'private-result-example')
  const snapshot = await (await fetch(board.url + '/stats')).json()
  assert.deepEqual(snapshot, pool.stats())
  assert.doesNotMatch(JSON.stringify(snapshot), /private/)
  assert.equal((await fetch(board.url + '/stats', { method: 'POST' })).status, 404)
  assert.equal((await fetch(board.url + '/other')).status, 404)
})
