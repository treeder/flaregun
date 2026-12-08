import { isRetryableKVError, normalizeRetryOptions, withRetry } from './retry.js'

export class KV {
  /**
   *
   * @param {*} kv cloudflare KV binding or another KV instance
   * @param {object} [options] options object
   * @param {string} [options.prefix] prefix string to prepend to all keys
   * @param {string} [options.delimiter] delimiter for scoping (default: ':')
   * @param {number} [options.retries=0] number of retries on transient KV errors (default: 0)
   * @param {number} [options.baseDelayMs=15] base backoff delay in ms
   * @param {number} [options.maxDelayMs=1000] maximum backoff delay in ms
   * @param {number} [options.maxElapsedMs=0] optional total retry time budget in ms
   * @param {(err: any, attempt: number) => boolean} [options.shouldRetry] custom retry predicate
   * @param {boolean} [options.debug=false] log retry attempts
   */
  constructor(kv, options = {}) {
    if (kv instanceof KV) {
      this.kv = kv.kv
      this.delimiter = options.delimiter !== undefined ? options.delimiter : kv.delimiter
      this.prefix = (kv.prefix || '') + (options.prefix || '')
      this.retryOptions = normalizeRetryOptions(options, kv.retryOptions)
    } else {
      this.kv = kv
      this.prefix = options.prefix || ''
      this.delimiter = options.delimiter !== undefined ? options.delimiter : ':'
      this.retryOptions = normalizeRetryOptions(options, {
        retries: 0,
        shouldRetry: isRetryableKVError,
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
      label: 'KV operation',
    })
  }

  /**
   * Returns a new KV instance scoped with the given prefix.
   *
   * @param {string} prefix prefix string to scope by
   * @param {object} [options] options object
   * @param {string} [options.delimiter] delimiter for scoping (default: ':')
   * @returns {KV}
   */
  scope(prefix, options = {}) {
    const delimiter = options.delimiter !== undefined ? options.delimiter : this.delimiter
    let p = String(prefix || '')
    if (p && delimiter && !p.endsWith(delimiter)) {
      p += delimiter
    }
    const nextPrefix = this.prefix ? `${this.prefix}${p}` : p
    return new KV(this.kv, {
      ...this.retryOptions,
      debug: this.debug,
      ...options,
      prefix: nextPrefix,
      delimiter,
    })
  }

  _key(key) {
    return this.prefix ? `${this.prefix}${key}` : key
  }

  _unprefixKey(key) {
    if (this.prefix && key.startsWith(this.prefix)) {
      return key.slice(this.prefix.length)
    }
    return key
  }

  async putJSON(key, value, options = {}) {
    return await this.put(key, JSON.stringify(value), options)
  }

  async getJSON(key, options = {}) {
    let r = await this.get(key, options)
    if (r) r = JSON.parse(r)
    return r
  }

  async get(key, options = {}) {
    const prefixedKey = this._key(key)
    return await this._retry(() => this.kv.get(prefixedKey, options))
  }

  async getWithMetadata(key, options = {}) {
    const prefixedKey = this._key(key)
    return await this._retry(() => this.kv.getWithMetadata(prefixedKey, options))
  }

  /**
   *
   * @param {string} key key string
   * @param {string|ReadableStream|ArrayBuffer} value value string
   * @param {object} [options]
   * @param {string} [options.expiration] when to expire in seconds since epoch
   * @param {string} [options.expirationTtl] Ttl in seconds.
   * @param {object} [options.metadata] metadata object to store with the value.
   * @returns
   */
  async put(key, value, options = {}) {
    const prefixedKey = this._key(key)
    // ReadableStream bodies cannot be safely re-read after consumption
    if (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream) {
      return await this.kv.put(prefixedKey, value, options)
    }
    return await this._retry(() => this.kv.put(prefixedKey, value, options))
  }

  async delete(key) {
    const prefixedKey = this._key(key)
    return await this._retry(() => this.kv.delete(prefixedKey))
  }

  async list(options = {}) {
    const listOptions = { ...options }
    if (this.prefix) {
      listOptions.prefix = `${this.prefix}${options.prefix || ''}`
    }
    const res = await this._retry(() => this.kv.list(listOptions))
    if (this.prefix && res && Array.isArray(res.keys)) {
      return {
        ...res,
        keys: res.keys.map((k) => ({
          ...k,
          name: this._unprefixKey(k.name),
        })),
      }
    }
    return res
  }

  async set(key, value, options = {}) {
    return await this.setItem(key, value, options)
  }

  async getItem(key, options = {}) {
    return await this.get(key, options)
  }

  async setItem(key, value, options = {}) {
    if (
      typeof value !== 'string' &&
      !(value instanceof ArrayBuffer) &&
      !ArrayBuffer.isView(value) &&
      !(typeof ReadableStream !== 'undefined' && value instanceof ReadableStream)
    ) {
      value = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
    }
    return await this.put(key, value, options)
  }

  async removeItem(key) {
    return await this.delete(key)
  }

  async clear() {
    let list = await this.list()
    while (list && list.keys && list.keys.length > 0) {
      await Promise.all(list.keys.map((k) => this.delete(k.name)))
      if (list.list_complete) break
      list = await this.list({ cursor: list.cursor })
    }
  }
}
