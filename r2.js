import { isRetryableR2Error, normalizeRetryOptions, withRetry } from './retry.js'

export class R2 {
  /**
   * Wrapper around a Cloudflare R2 bucket binding with optional transient-error retries.
   * Retries are disabled by default (`retries: 0`) to preserve exact native binding behavior.
   *
   * @param {*} r2 Cloudflare R2 bucket binding or another R2 instance
   * @param {object} [options]
   * @param {number} [options.retries=0] Number of retries on transient R2 errors (default: 0)
   * @param {number} [options.baseDelayMs=15] Base backoff delay in ms
   * @param {number} [options.maxDelayMs=1000] Maximum backoff delay in ms
   * @param {number} [options.maxElapsedMs=0] Optional total retry time budget in ms
   * @param {(err: any, attempt: number) => boolean} [options.shouldRetry] Custom retry predicate
   * @param {boolean} [options.debug=false] Log retry attempts
   */
  constructor(r2, options = {}) {
    if (r2 instanceof R2) {
      this.r2 = r2.r2
      this.retryOptions = normalizeRetryOptions(options, {
        ...r2.retryOptions,
        debug: r2.debug,
      })
    } else {
      this.r2 = r2
      this.retryOptions = normalizeRetryOptions(options, {
        retries: 0,
        shouldRetry: isRetryableR2Error,
      })
    }
    this.debug = this.retryOptions.debug
  }

  _retry(fn) {
    if (this.retryOptions.retries <= 0) {
      return fn()
    }
    return withRetry(fn, {
      ...this.retryOptions,
      debug: this.debug,
      label: 'R2 operation',
    })
  }

  async get(key, options) {
    return await this._retry(() => (options === undefined ? this.r2.get(key) : this.r2.get(key, options)))
  }

  async head(key) {
    return await this._retry(() => this.r2.head(key))
  }

  async put(key, value, options) {
    // ReadableStream bodies cannot be safely re-read after consumption
    if (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream) {
      return await (options === undefined ? this.r2.put(key, value) : this.r2.put(key, value, options))
    }
    return await this._retry(() => (options === undefined ? this.r2.put(key, value) : this.r2.put(key, value, options)))
  }

  async delete(keys) {
    return await this._retry(() => this.r2.delete(keys))
  }

  async list(options) {
    return await this._retry(() => (options === undefined ? this.r2.list() : this.r2.list(options)))
  }

  createMultipartUpload(key, options) {
    return options === undefined ? this.r2.createMultipartUpload(key) : this.r2.createMultipartUpload(key, options)
  }

  resumeMultipartUpload(key, uploadId) {
    return this.r2.resumeMultipartUpload(key, uploadId)
  }
}
