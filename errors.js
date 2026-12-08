import api from 'api'
import { CloudflareLogger } from './logger.js'

/**
 * Error handler for Cloudflare Workers.
 *
 * - Prints to console nicely for Cloudflare logging
 * - Responds with nice error response based on ARF
 * - Posts to a webhook if configured (ie: into a chat) and only once per 2 days per error.
 *
 */
export class ErrorHandler {
  constructor(options = {}) {
    this.options = options
    this.logger = this.options.logger || new CloudflareLogger()
  }

  /**
   * This will log the error, post an alert to a webhook if postTo is set and respond with a JSON error response.
   *
   * @param {*} c
   * @param {*} err
   * @returns
   */
  async handle(c, err) {
    await this.logc(c, err)
    return Response.json({ error: { message: err.message } }, { status: err.status || 500 })
  }

  /**
   * This will log and post to webhook, but does not generate a response. Good for use in
   * parts where you aren't throwing to exit, but just logging and continuing.
   *
   * Called it logc to keep log open for the future and stay compatible with regular logging.
   *
   * @param {*} c
   * @param {*} err
   * @returns
   */
  async logc(c, err) {
    // Only log server errors (status >= 500) or crashes (no status).
    if (err.status == null || err.status >= 500) {
      this.logger.error(err.message, err)
    }
    c.waitUntil(this.doPost(c, err))
  }

  async doPost(c, err) {
    // Do not post client errors (status < 500) to the webhook.
    if (err.status && err.status < 500) return
    // console.log('POST TO:', this.options.postTo)
    if (this.options.postTo) {
      let postTo = this.options.postTo
      postTo.options ||= {}
      postTo.options.method ||= 'POST'
      let options = { ...postTo.options }

      let causeStr = ''
      let currentCause = err.cause
      const seenCauses = new WeakSet()
      if (typeof err === 'object' && err !== null) seenCauses.add(err)
      while (currentCause) {
        if (typeof currentCause === 'object' && currentCause !== null) {
          if (seenCauses.has(currentCause)) {
            causeStr += '\n\nCaused by: [Circular Reference]'
            break
          }
          seenCauses.add(currentCause)
        }
        if (currentCause instanceof Error) {
          causeStr += `\n\nCaused by: ${currentCause.name}: ${currentCause.message}\n${currentCause.stack || ''}`
          currentCause = currentCause.cause
        } else if (typeof currentCause === 'object') {
          causeStr += `\n\nCaused by: ${JSON.stringify(currentCause, null, '  ')}`
          currentCause = currentCause.cause
        } else {
          causeStr += `\n\nCaused by: ${String(currentCause)}`
          break
        }
      }

      let dataStr = this.logger?.data ? '\n\n' + JSON.stringify(this.logger.data, null, '  ') : ''

      let message = `${err.name}: ${err.message}${causeStr}${dataStr}\n\n${err.stack}`
      if (this.options.appName) message = `${this.options.appName}\n${message}`

      if (options.body) {
        options.body = options.body(message)
      }

      let filenameAndLineNumbers = err.stack ? err.stack.split('\n').find((l) => l.match(/.*:\d+:\d+/)) : null
      if (!filenameAndLineNumbers) {
        filenameAndLineNumbers = err.message.replace(/\s/g, '_')
      }
      filenameAndLineNumbers = filenameAndLineNumbers.trim()
      // console.log('ErrorHandler: filenameAndLineNumbers:', filenameAndLineNumbers)
      const dataKv = c?.data?.kv
      const kv = (dataKv && (!('kv' in dataKv) || dataKv.kv) ? dataKv : null) || c?.env?.KV
      if (!this.options.force && kv) {
        try {
          // console.log('checking KV for duplicates')
          let key = `errors/${filenameAndLineNumbers}`
          let errorKV = await kv.get(key)
          if (errorKV) {
            // console.log('found duplicate error, not posting')
            return
          }
          // console.log("posting to KV so we don't send duplicates")
          await kv.put(key, message, {
            expirationTtl: 60 * 60 * 24 * 2, // 2 days
          })
        } catch (e) {
          console.log('ErrorHandler: error accessing KV for deduplication:', e)
        }
      }
      try {
        let r = await api(postTo.url, options)
      } catch (e) {
        console.log('ErrorHandler: error posting to postTo:', e)
      }
    }
  }
}
