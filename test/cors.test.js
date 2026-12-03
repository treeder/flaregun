import { describe, it, expect } from 'vitest'
import { cors } from '../middleware/cors.js'

function makeImmutableResponse(body, init = {}) {
  const res = new Response(body, init)
  const rawHeaders = new Headers(res.headers)
  const immutableHeaders = new Proxy(rawHeaders, {
    get(target, prop) {
      if (prop === 'set' || prop === 'append' || prop === 'delete') {
        return () => {
          throw new TypeError("Can't modify immutable headers.")
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  Object.defineProperty(res, 'headers', {
    get() {
      return immutableHeaders
    },
    configurable: true,
  })
  return res
}

describe('cors middleware', () => {
  it('handles responses with immutable headers without throwing', async () => {
    const immutableRes = makeImmutableResponse('cached-body', {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400',
      },
    })

    const res = await cors({
      request: new Request('https://example.com/v1/favicon?url=https%3A%2F%2Fexample.com'),
      env: {},
      next: async () => immutableRes,
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400')
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('*')
    expect(await res.text()).toBe('cached-body')
  })

  it('handles native Response.redirect() immutable headers and respects CORS_ORIGIN', async () => {
    const redirect = Response.redirect('https://example.com/login', 302)
    const res = await cors({
      request: new Request('https://example.com/dashboard'),
      env: { CORS_ORIGIN: 'https://app.example.com' },
      next: async () => redirect,
    })

    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://example.com/login')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com')
  })

  it('preserves multiple Set-Cookie headers when cloning responses', async () => {
    const headers = new Headers()
    headers.append('Set-Cookie', 'a=1; Path=/; HttpOnly')
    headers.append('Set-Cookie', 'b=2; Path=/')

    const res = await cors({
      request: new Request('https://example.com/auth'),
      env: {},
      next: async () => new Response('ok', { status: 200, headers }),
    })

    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/; HttpOnly', 'b=2; Path=/'])
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('handles OPTIONS preflight requests with 204', async () => {
    let nextCalled = false
    const res = await cors({
      request: new Request('https://example.com/api', { method: 'OPTIONS' }),
      env: {},
      next: async () => {
        nextCalled = true
        return new Response('should not run')
      },
    })

    expect(nextCalled).toBe(false)
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('handles null-body statuses (204, 304) with immutable headers', async () => {
    for (const status of [204, 304]) {
      const res = await cors({
        request: new Request('https://example.com/resource'),
        env: {},
        next: async () => makeImmutableResponse(null, { status, headers: { ETag: '"v1"' } }),
      })

      expect(res.status).toBe(status)
      expect(res.headers.get('ETag')).toBe('"v1"')
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    }
  })

  it('passes through WebSocket 101 and Response.error() responses unchanged', async () => {
    const wsRes = { status: 101, webSocket: {} }
    expect(
      await cors({
        request: new Request('https://example.com/ws'),
        env: {},
        next: async () => wsRes,
      }),
    ).toBe(wsRes)

    const netErr = Response.error()
    expect(
      await cors({
        request: new Request('https://example.com/fail'),
        env: {},
        next: async () => netErr,
      }),
    ).toBe(netErr)
  })
})
