import { describe, it, expect, vi } from 'vitest'
import {
  D1,
  KV,
  R2,
  ErrorHandler,
  withRetry,
  isRetryableD1Error,
  isRetryableKVError,
  isRetryableR2Error,
} from '../index.js'

describe('retry helpers (retry.js)', () => {
  it('classifies transient KV and R2 errors and short-circuits 4xx statuses', () => {
    expect(isRetryableKVError(new Error('Worker exceeded memory limit.'))).toBe(true)
    expect(isRetryableKVError(new Error('Worker exceeded CPU time limit.'))).toBe(true)
    expect(isRetryableKVError(new Error('KV PUT failed: 500 Internal Server Error'))).toBe(true)
    expect(isRetryableKVError(new Error('We encountered an internal error. Please try again.'))).toBe(true)
    expect(isRetryableKVError(Object.assign(new Error('Upstream error'), { status: 503 }))).toBe(true)
    expect(isRetryableKVError(Object.assign(new Error('Upstream error'), { statusCode: 503 }))).toBe(true)
    expect(isRetryableKVError(new Error('KV put() limit exceeded for the day.'))).toBe(false)
    expect(
      isRetryableKVError(Object.assign(new Error('Too many requests, please try again later'), { status: 429 })),
    ).toBe(false)
    expect(
      isRetryableKVError(Object.assign(new Error('Too many requests, please try again later'), { statusCode: 429 })),
    ).toBe(false)
    expect(isRetryableKVError(new Error('KV PUT failed: 429 Too Many Requests: Please try again later'))).toBe(false)
    expect(isRetryableKVError(new Error('KV PUT failed: 400 Bad Request: Please try again'))).toBe(false)

    expect(isRetryableR2Error(new Error('get: We encountered an internal error. Please try again. (10001)'))).toBe(true)
    expect(isRetryableR2Error(new Error('500 Internal Server Error'))).toBe(true)
    expect(isRetryableR2Error(Object.assign(new Error('Bad Gateway'), { status: 502 }))).toBe(true)
    expect(isRetryableR2Error(new Error('Invalid key format'))).toBe(false)
    expect(isRetryableR2Error(new Error('Invalid key "uploads/10001.png"'))).toBe(false)
    expect(isRetryableR2Error(new Error('R2 PUT failed: 403 Forbidden: Please try again'))).toBe(false)
    expect(isRetryableR2Error(Object.assign(new Error('Please try again'), { status: 400 }))).toBe(false)

    expect(isRetryableD1Error(new Error('D1_ERROR: internal error'))).toBe(true)
    expect(isRetryableD1Error(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'))).toBe(false)
  })

  it('defaults to 3 retries in withRetry, supports disabling via retries: 0, and respects maxElapsedMs', async () => {
    let defaultCalls = 0
    await expect(
      withRetry(
        async () => {
          defaultCalls++
          throw new Error('transient')
        },
        { baseDelayMs: 1, maxDelayMs: 5 },
      ),
    ).rejects.toThrow('transient')
    expect(defaultCalls).toBe(4)

    let disabledCalls = 0
    await expect(
      withRetry(
        async () => {
          disabledCalls++
          throw new Error('transient')
        },
        { retries: 0 },
      ),
    ).rejects.toThrow('transient')
    expect(disabledCalls).toBe(1)

    let retryCalls = 0
    const val = await withRetry(
      async () => {
        retryCalls++
        if (retryCalls < 3) throw new Error('transient')
        return 'ok'
      },
      { retries: 3, baseDelayMs: 1, maxDelayMs: 5 },
    )
    expect(val).toBe('ok')
    expect(retryCalls).toBe(3)

    // maxElapsedMs stops further retries once elapsed budget is exceeded
    let slowCalls = 0
    await expect(
      withRetry(
        async () => {
          slowCalls++
          await new Promise((r) => setTimeout(r, 25))
          throw new Error('transient')
        },
        { retries: 5, baseDelayMs: 1, maxElapsedMs: 20 },
      ),
    ).rejects.toThrow('transient')
    expect(slowCalls).toBe(1)

    // maxDelayMs clamps total delay including jitter, and delay >= remaining throws immediately without sleeping
    const delays = []
    const origSetTimeout = globalThis.setTimeout
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
      delays.push(ms)
      return origSetTimeout(fn, 0, ...args)
    })
    try {
      let clampedCalls = 0
      await expect(
        withRetry(
          async () => {
            clampedCalls++
            throw new Error('transient')
          },
          { retries: 2, baseDelayMs: 500, maxDelayMs: 100 },
        ),
      ).rejects.toThrow('transient')
      expect(clampedCalls).toBe(3)
      expect(delays.length).toBe(2)
      for (const d of delays) {
        expect(d).toBeLessThanOrEqual(100)
      }

      delays.length = 0
      let overBudgetCalls = 0
      await expect(
        withRetry(
          async () => {
            overBudgetCalls++
            throw new Error('transient')
          },
          { retries: 3, baseDelayMs: 100, maxDelayMs: 500, maxElapsedMs: 50 },
        ),
      ).rejects.toThrow('transient')
      expect(overBudgetCalls).toBe(1)
      expect(delays.length).toBe(0)
    } finally {
      timeoutSpy.mockRestore()
    }
  })
})

describe('KV retry options', () => {
  it('defaults to 3 retries on transient errors and allows disabling via { retries: 0 }', async () => {
    let defaultPutCalls = 0
    const kv = new KV(
      {
        async put() {
          defaultPutCalls++
          if (defaultPutCalls < 4) throw new Error('Worker exceeded memory limit.')
        },
      },
      { baseDelayMs: 1, maxDelayMs: 5 },
    )

    expect(kv.retryOptions.retries).toBe(3)
    await kv.put('k', 'v')
    expect(defaultPutCalls).toBe(4)

    let disabledPutCalls = 0
    const noRetryKv = new KV(
      {
        async put() {
          disabledPutCalls++
          throw new Error('Worker exceeded memory limit.')
        },
      },
      { retries: 0 },
    )

    await expect(noRetryKv.put('k', 'v')).rejects.toThrow('Worker exceeded memory limit.')
    expect(disabledPutCalls).toBe(1)
  })

  it('retries transient errors when retries > 0, preserves options across scope(), and skips ReadableStream put', async () => {
    let putCalls = 0
    let getCalls = 0
    let streamPutCalls = 0
    const store = new Map()

    const raw = {
      async put(key, value) {
        if (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream) {
          streamPutCalls++
          throw new Error('Worker exceeded memory limit.')
        }
        putCalls++
        if (putCalls < 3) throw new Error('Worker exceeded memory limit.')
        store.set(key, value)
      },
      async get(key) {
        getCalls++
        if (getCalls === 1) throw new Error('KV GET failed: 500 Internal Server Error')
        return store.get(key) ?? null
      },
      async getWithMetadata(key) {
        return { value: store.get(key) ?? null, metadata: null }
      },
      async delete(key) {
        store.delete(key)
      },
      async list() {
        return { keys: Array.from(store.keys()).map((name) => ({ name })), list_complete: true }
      },
    }

    const kv = new KV(raw, { retries: 3, baseDelayMs: 1, maxDelayMs: 5 })
    const scoped = kv.scope('tenant1')

    await scoped.put('lock', '1')
    expect(putCalls).toBe(3)
    expect(await scoped.get('lock')).toBe('1')
    expect(getCalls).toBe(2)

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.close()
      },
    })
    await expect(scoped.put('stream', stream)).rejects.toThrow('Worker exceeded memory limit.')
    expect(streamPutCalls).toBe(1)
  })

  it('allows scope() to override retry options via nested retry syntax and inherits post-construction debug', () => {
    const raw = { get: async () => null }
    const kv = new KV(raw, { retries: 3, baseDelayMs: 25, maxDelayMs: 500 })
    kv.debug = true

    const inherited = kv.scope('a')
    expect(inherited.retryOptions.retries).toBe(3)
    expect(inherited.retryOptions.baseDelayMs).toBe(25)
    expect(inherited.debug).toBe(true)

    const disabled = kv.scope('b', { retry: false })
    expect(disabled.retryOptions.retries).toBe(0)
    expect(disabled.prefix).toBe('b:')

    const numeric = kv.scope('c', { retry: 1 })
    expect(numeric.retryOptions.retries).toBe(1)
    expect(numeric.retryOptions.baseDelayMs).toBe(25)

    const nested = kv.scope('d', { retry: { retries: 1, baseDelayMs: 50 } })
    expect(nested.retryOptions.retries).toBe(1)
    expect(nested.retryOptions.baseDelayMs).toBe(50)
    expect(nested.retryOptions.maxDelayMs).toBe(500)

    const wrapped = new KV(kv)
    expect(wrapped.debug).toBe(true)
  })
})

describe('R2 wrapper & retry options', () => {
  it('defaults to 3 retries, allows disabling via { retries: 0 }, and delegates all bucket methods', async () => {
    let getCalls = 0
    let failDefaultCalls = 0
    const mockR2 = {
      async get(key) {
        if (key === 'fail') {
          getCalls++
          throw new Error('We encountered an internal error. Please try again. (10001)')
        }
        if (key === 'flaky') {
          failDefaultCalls++
          if (failDefaultCalls < 4) throw new Error('We encountered an internal error. Please try again. (10001)')
          return { key, body: 'recovered' }
        }
        return { key, body: 'data' }
      },
      async head(key) {
        return { key, size: 4 }
      },
      async put(key, value) {
        return { key, size: value.length }
      },
      delete: vi.fn(async () => {}),
      async list() {
        return { objects: [], truncated: false }
      },
      createMultipartUpload(key) {
        return { key, uploadId: 'up1' }
      },
      resumeMultipartUpload(key, uploadId) {
        return { key, uploadId }
      },
    }

    const r2 = new R2(mockR2, { baseDelayMs: 1, maxDelayMs: 5 })
    expect(r2.retryOptions.retries).toBe(3)
    expect(await r2.get('flaky')).toEqual({ key: 'flaky', body: 'recovered' })
    expect(failDefaultCalls).toBe(4)

    const noRetryR2 = new R2(mockR2, { retries: 0 })
    await expect(noRetryR2.get('fail')).rejects.toThrow('10001')
    expect(getCalls).toBe(1)

    expect(await r2.get('ok')).toEqual({ key: 'ok', body: 'data' })
    expect(await r2.head('ok')).toEqual({ key: 'ok', size: 4 })
    expect(await r2.put('ok', 'abcd')).toEqual({ key: 'ok', size: 4 })
    await r2.delete('ok')
    await r2.delete(['a', 'b'])
    expect(mockR2.delete).toHaveBeenCalledTimes(2)
    expect(mockR2.delete).toHaveBeenNthCalledWith(1, 'ok')
    expect(mockR2.delete).toHaveBeenNthCalledWith(2, ['a', 'b'])
    expect(await r2.list()).toEqual({ objects: [], truncated: false })
    expect(r2.createMultipartUpload('big')).toEqual({ key: 'big', uploadId: 'up1' })
    expect(r2.resumeMultipartUpload('big', 'up1')).toEqual({ key: 'big', uploadId: 'up1' })
  })

  it('retries transient R2 errors when configured and skips ReadableStream put', async () => {
    let getCalls = 0
    let putCalls = 0
    let streamCalls = 0
    const mockR2 = {
      async get(key) {
        getCalls++
        if (getCalls < 3) throw new Error('get: We encountered an internal error. Please try again. (10001)')
        return { key, ok: true }
      },
      async put(key, value) {
        if (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream) {
          streamCalls++
          throw new Error('put: We encountered an internal error. Please try again. (10001)')
        }
        putCalls++
        if (putCalls === 1) throw new Error('500 Internal Server Error')
        return { key }
      },
    }

    const r2 = new R2(mockR2, { retries: 3, baseDelayMs: 1, maxDelayMs: 5 })
    expect(await r2.get('logo.png')).toEqual({ key: 'logo.png', ok: true })
    expect(getCalls).toBe(3)

    expect(await r2.put('logo.png', new Uint8Array([1, 2]))).toEqual({ key: 'logo.png' })
    expect(putCalls).toBe(2)

    // Wrapping another R2 inherits its retry options and post-construction debug flag
    r2.debug = true
    const r2Again = new R2(r2)
    expect(r2Again.retryOptions.retries).toBe(3)
    expect(r2Again.debug).toBe(true)

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([9]))
        controller.close()
      },
    })
    await expect(r2.put('stream.bin', stream)).rejects.toThrow('10001')
    expect(streamCalls).toBe(1)
  })
})

describe('D1 configurable retries & ErrorHandler c.data.kv preference', () => {
  it('defaults D1 to 3 retries and allows disabling via { retries: 0 }', async () => {
    let defaultAttempts = 0
    const flakyDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            defaultAttempts++
            throw new Error('D1_ERROR: internal error; reference = xyz')
          },
        }),
      }),
    }
    const defaultD1 = new D1(flakyDb, { baseDelayMs: 1, maxDelayMs: 5 })
    expect(defaultD1.retryOptions.retries).toBe(3)
    await expect(defaultD1.get('users', 'u1')).rejects.toThrow('D1_ERROR: internal error')
    expect(defaultAttempts).toBe(4)

    let attempts = 0
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            attempts++
            throw new Error('D1_ERROR: internal error; reference = xyz')
          },
        }),
      }),
    }
    const d1 = new D1(mockDb, { retries: 0 })
    await expect(d1.get('users', 'u1')).rejects.toThrow('D1_ERROR: internal error')
    expect(attempts).toBe(1)
  })

  it('prefers c.data.kv over c.env.KV in ErrorHandler deduplication', async () => {
    const dataKvGet = vi.fn(async () => 'already-reported')
    const envKvGet = vi.fn(async () => null)
    const handler = new ErrorHandler({
      postTo: { url: 'https://example.com/webhook' },
    })
    const c = {
      data: { kv: { get: dataKvGet, put: vi.fn() } },
      env: { KV: { get: envKvGet, put: vi.fn() } },
    }
    await handler.doPost(c, new Error('boom'))
    expect(dataKvGet).toHaveBeenCalledTimes(1)
    expect(envKvGet).not.toHaveBeenCalled()
  })

  it('still delivers webhook alerts when c.data.kv wraps an undefined binding or KV throws', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }))
    try {
      const handler = new ErrorHandler({
        postTo: { url: 'https://example.com/webhook' },
      })

      // Unbound KV wrapper (new KV(undefined)) skips deduplication instead of throwing TypeError
      await handler.doPost({ data: { kv: new KV(undefined) }, env: {} }, new Error('unbound kv boom'))
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      // Failing KV during deduplication still delivers the webhook alert
      const failingKv = {
        get: vi.fn(async () => {
          throw new Error('KV outage')
        }),
        put: vi.fn(),
      }
      await handler.doPost({ data: { kv: failingKv }, env: {} }, new Error('kv outage boom'))
      expect(failingKv.get).toHaveBeenCalledTimes(1)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
