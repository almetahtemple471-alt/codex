import { setTimeout as sleep } from 'node:timers/promises'

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(label + ' must be an integer from ' + min + ' to ' + max)
  }
}

// A slot owns one resource at a time, including during startup and disposal.
export class Fleet {
  #slots = new Set()
  #pending = []
  #jobs = new Map()
  #stopping = false
  #drained = Promise.withResolvers()
  #counts = { completed: 0, failed: 0, retries: 0, joined: 0, disposalErrors: 0 }
  #options

  constructor({ open, max = 3, keep = 1, idleMs = 30000, backlog = 100,
    retries = 2, backoffMs = 200 } = {}) {
    if (typeof open !== 'function') throw new TypeError('open must be a function')
    integer(max, 1, 128, 'max')
    integer(keep, 0, max, 'keep')
    integer(idleMs, 1, 2147483647, 'idleMs')
    integer(backlog, 0, 100000, 'backlog')
    integer(retries, 0, 10, 'retries')
    integer(backoffMs, 0, 60000, 'backoffMs')
    this.#options = { open, max, keep, idleMs, backlog, retries, backoffMs }
  }

  submit(key, read) {
    if (this.#stopping) return Promise.reject(new Error('Fleet closed'))
    if (typeof key !== 'string' || !key.trim() || typeof read !== 'function') {
      return Promise.reject(new TypeError('Expected a nonempty key and a read function'))
    }
    const existing = this.#jobs.get(key)
    if (existing) {
      this.#counts.joined++
      return existing.promise
    }
    if (this.#jobs.size >= this.#options.max + this.#options.backlog) {
      return Promise.reject(new Error('Fleet capacity reached'))
    }
    const job = { ...Promise.withResolvers(), key, read }
    this.#jobs.set(key, job)
    this.#pending.push(job)
    this.#pump()
    return job.promise
  }

  stats() {
    const slots = [...this.#slots]
    return {
      max: this.#options.max, slots: slots.length,
      busy: slots.filter(s => s.state === 'busy').length,
      idle: slots.filter(s => s.state === 'idle').length,
      retiring: slots.filter(s => s.state === 'retiring').length,
      queued: this.#pending.length, stopping: this.#stopping, ...this.#counts,
    }
  }

  // Stop admission immediately but honor every accepted job.
  close() {
    this.#stopping = true
    this.#pump()
    return this.#drained.promise
  }

  #pump() {
    while (this.#pending.length) {
      let slot = [...this.#slots].find(s => s.state === 'idle')
      if (!slot) {
        if (this.#slots.size >= this.#options.max) return
        slot = {}
        this.#slots.add(slot)
      }
      clearTimeout(slot.timer)
      slot.state = 'busy'
      const job = this.#pending.shift()
      // Reserve the slot before invoking user code, even for reentrant submissions.
      queueMicrotask(() => this.#run(slot, job))
    }
    if (this.#stopping) {
      for (const slot of this.#slots) {
        if (slot.state === 'idle') void this.#retire(slot)
      }
      if (!this.#slots.size) this.#drained.resolve()
    }
  }

  async #dispose(slot) {
    const resource = slot.resource
    slot.resource = undefined
    try {
      await resource?.close()
    } catch {
      this.#counts.disposalErrors++
    }
  }

  async #retire(slot) {
    clearTimeout(slot.timer)
    slot.state = 'retiring'
    await this.#dispose(slot)
    this.#slots.delete(slot)
    this.#pump()
  }

  async #run(slot, job) {
    const { open, retries, backoffMs, keep, idleMs } = this.#options
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          slot.resource ??= await open()
          const value = await job.read(slot.resource, attempt)
          this.#counts.completed++
          job.resolve(value)
          break
        } catch (error) {
          // Never return a failed resource to another job.
          await this.#dispose(slot)
          if (error?.retryable !== true || attempt >= retries) throw error
          this.#counts.retries++
          await sleep(Math.min(60000, backoffMs * 2 ** attempt))
        }
      }
    } catch (error) {
      this.#counts.failed++
      job.reject(error)
    } finally {
      this.#jobs.delete(job.key)
      if (!slot.resource) this.#slots.delete(slot)
      else {
        slot.state = 'idle'
        slot.timer = setTimeout(() => {
          const live = [...this.#slots].filter(s => s.state !== 'retiring')
          if (slot.state === 'idle' && live.length > keep) void this.#retire(slot)
        }, idleMs)
        slot.timer.unref()
      }
      this.#pump()
    }
  }
}
