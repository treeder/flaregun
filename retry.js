export const DEFAULT_RETRIES = 3
export const DEFAULT_RETRY_BASE_DELAY_MS = 15
export const DEFAULT_RETRY_MAX_DELAY_MS = 1000

export const RETRYABLE_D1_PATTERNS = [
  'network connection lost',
  'storage caused object to be reset',
  'reset because its code was updated',
  'd1_error: internal error',
  'd1 db is overloaded',
  'requests queued for too long',
  'too many requests queued',
  'cannot resolve d1 db due to transient issue',
  'cannot resolve durable object due to transient issue',
  'replica disconnected from primary',
]

export const RETRYABLE_KV_PATTERNS = [
  'worker exceeded memory limit',
  'worker exceeded cpu time limit',
  'please try again',
  'internal error',
  'internal server error',
  'network connection lost',
  'storage caused object to be reset',
  'reset because its code was updated',
  'service unavailable',
  'temporarily unavailable',
  'bad gateway',
  'gateway timeout',
]

export const RETRYABLE_R2_PATTERNS = [
  '(10001)',
  'please try again',
  'internal error',
  'internal server error',
  'network connection lost',
  'storage caused object to be reset',
  'reset because its code was updated',
  'service unavailable',
  'temporarily unavailable',
  'bad gateway',
  'gateway timeout',
]

const NON_RETRYABLE_HTTP_4XX_RE =
  /(?:failed:\s*|http\s+|status[:\s]+)4\d{2}\b|\b(?:400 bad request|401 unauthorized|403 forbidden|404 not found|409 conflict|412 precondition failed|413 payload too large|429 too many requests|too many requests)\b/i

function checkHttpStatus(err) {
  if (err && typeof err === 'object') {
    const rawStatus = err.status ?? err.statusCode
    if (rawStatus !== undefined && rawStatus !== null && rawStatus !== '') {
      const status = Number(rawStatus)
      if (Number.isFinite(status)) {
        if (status >= 500 && status < 600) return true
        if (status >= 400 && status < 500) return false
      }
    }
  }
  const msg = String(err?.message || err)
  if (NON_RETRYABLE_HTTP_4XX_RE.test(msg)) return false
  return null
}

/**
 * Determines whether a D1 error is a transient Cloudflare/SQLite error worth retrying.
 *
 * @param {any} err
 * @returns {boolean}
 */
export function isRetryableD1Error(err) {
  if (!err) return false
  const msg = String(err?.message || err).toLowerCase()
  return RETRYABLE_D1_PATTERNS.some((pattern) => msg.includes(pattern))
}

/**
 * Determines whether a KV error is a transient Cloudflare backend error worth retrying.
 *
 * @param {any} err
 * @returns {boolean}
 */
export function isRetryableKVError(err) {
  if (!err) return false
  const statusDecision = checkHttpStatus(err)
  if (statusDecision !== null) return statusDecision
  const msg = String(err?.message || err).toLowerCase()
  return RETRYABLE_KV_PATTERNS.some((pattern) => msg.includes(pattern))
}

/**
 * Determines whether an R2 error is a transient Cloudflare backend error worth retrying.
 *
 * @param {any} err
 * @returns {boolean}
 */
export function isRetryableR2Error(err) {
  if (!err) return false
  const statusDecision = checkHttpStatus(err)
  if (statusDecision !== null) return statusDecision
  const msg = String(err?.message || err).toLowerCase()
  return RETRYABLE_R2_PATTERNS.some((pattern) => msg.includes(pattern))
}

/**
 * Normalizes retry configuration from flat options (`{ retries: 3, baseDelayMs, ... }`)
 * or nested `retry` option (`{ retry: { retries: 3 } }` or `{ retry: 3 }` or `{ retry: false }`).
 *
 * @param {object} [options]
 * @param {object} [defaults]
 * @returns {{ retries: number, baseDelayMs: number, maxDelayMs: number, maxElapsedMs: number, shouldRetry: Function|null, debug: boolean }}
 */
export function normalizeRetryOptions(options = {}, defaults = {}) {
  const nested = options && typeof options.retry === 'object' && options.retry !== null ? options.retry : {}

  let rawRetries
  if (options?.retries !== undefined) {
    rawRetries = options.retries
  } else if (typeof options?.retry === 'number') {
    rawRetries = options.retry
  } else if (options?.retry === false) {
    rawRetries = 0
  } else if (nested.retries !== undefined) {
    rawRetries = nested.retries
  } else if (defaults.retries !== undefined) {
    rawRetries = defaults.retries
  } else {
    rawRetries = DEFAULT_RETRIES
  }

  const parsedRetries = Number(rawRetries)
  const retries = Number.isFinite(parsedRetries) ? Math.max(0, Math.floor(parsedRetries)) : 0

  const rawBase = options?.baseDelayMs ?? nested.baseDelayMs ?? defaults.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
  const parsedBase = Number(rawBase)
  const baseDelayMs = Number.isFinite(parsedBase) && parsedBase >= 0 ? parsedBase : DEFAULT_RETRY_BASE_DELAY_MS

  const rawMax = options?.maxDelayMs ?? nested.maxDelayMs ?? defaults.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS
  const parsedMax = Number(rawMax)
  const maxDelayMs = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax : DEFAULT_RETRY_MAX_DELAY_MS

  const rawElapsed = options?.maxElapsedMs ?? nested.maxElapsedMs ?? defaults.maxElapsedMs ?? 0
  const parsedElapsed = Number(rawElapsed)
  const maxElapsedMs = Number.isFinite(parsedElapsed) && parsedElapsed > 0 ? parsedElapsed : 0

  const shouldRetry =
    typeof options?.shouldRetry === 'function'
      ? options.shouldRetry
      : typeof nested.shouldRetry === 'function'
        ? nested.shouldRetry
        : typeof defaults.shouldRetry === 'function'
          ? defaults.shouldRetry
          : null

  const debug = Boolean(options?.debug ?? nested.debug ?? defaults.debug ?? false)

  return {
    retries,
    baseDelayMs,
    maxDelayMs,
    maxElapsedMs,
    shouldRetry,
    debug,
  }
}

/**
 * Executes an async operation with exponential backoff + jitter on retryable errors.
 * Defaults to `DEFAULT_RETRIES` (3) retries unless overridden (pass `retries: 0` or `retry: false` to disable).
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {object} [options]
 * @param {number} [options.retries=3] Number of retries after the initial attempt
 * @param {number} [options.baseDelayMs=15] Base backoff delay in ms
 * @param {number} [options.maxDelayMs=1000] Maximum backoff delay in ms
 * @param {number} [options.maxElapsedMs=0] Optional total elapsed-time budget in ms (0 = unlimited)
 * @param {(err: any, attempt: number) => boolean} [options.shouldRetry] Predicate deciding if an error is retryable
 * @param {boolean} [options.debug=false] Log retry attempts
 * @param {string} [options.label='operation'] Label used in debug log output
 * @returns {Promise<T>}
 */
export async function withRetry(fn, options = {}) {
  const cfg = normalizeRetryOptions(options)
  if (cfg.retries <= 0) {
    return await fn()
  }

  const shouldRetry = cfg.shouldRetry || (() => true)
  const label = options?.label || 'operation'
  const startedAt = cfg.maxElapsedMs > 0 ? Date.now() : 0
  let attempt = 1

  while (true) {
    try {
      return await fn()
    } catch (err) {
      const remaining = cfg.maxElapsedMs > 0 ? cfg.maxElapsedMs - (Date.now() - startedAt) : Infinity
      if (attempt <= cfg.retries && remaining > 0 && shouldRetry(err, attempt)) {
        const delay = Math.min(cfg.maxDelayMs, Math.pow(2, attempt) * cfg.baseDelayMs + Math.random() * cfg.baseDelayMs)
        if (cfg.maxElapsedMs > 0 && delay >= remaining) {
          throw err
        }
        if (cfg.debug) {
          console.log(`Retrying ${label}, attempt ${attempt}: ${err?.message || err}`)
        }
        await new Promise((r) => setTimeout(r, delay))
        attempt++
        continue
      }
      throw err
    }
  }
}
