export class ApiError extends Error {
  constructor(code, message, status = 502, retryable = false) { super(message); this.code = code; this.statusCode = status; this.retryable = retryable }
}
export const abortError = () => new DOMException('Operation cancelled', 'AbortError')

export class WorkQueue {
  constructor({ concurrency = 2, maxPending = 12 } = {}) { this.concurrency = concurrency; this.maxPending = maxPending; this.active = 0; this.pending = [] }
  run(task, signal) {
    if (signal?.aborted) return Promise.reject(abortError())
    if (this.pending.length >= this.maxPending) return Promise.reject(new ApiError('RATE_LIMITED', 'Источник занят. Попробуй немного позже.', 429, true))
    return new Promise((resolve, reject) => {
      const entry = { task, resolve, reject, signal }
      entry.abort = () => { const i = this.pending.indexOf(entry); if (i >= 0) { this.pending.splice(i, 1); reject(abortError()) } }
      signal?.addEventListener('abort', entry.abort, { once: true }); this.pending.push(entry); this.drain()
    })
  }
  drain() {
    while (this.active < this.concurrency && this.pending.length) {
      const item = this.pending.shift(); item.signal?.removeEventListener('abort', item.abort)
      if (item.signal?.aborted) { item.reject(abortError()); continue }
      this.active++
      Promise.resolve().then(item.task).then(item.resolve, item.reject).finally(() => { this.active--; this.drain() })
    }
  }
}
