import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { createWorker } from '../worker.js'

const originalRedirect = Response.redirect

describe('worker middleware and routing', () => {
  const mockCtx = { waitUntil: () => {} }
  const mockEnv = { ASSETS: { fetch: async () => new Response('ASSETS fallback', { status: 404 }) } }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(() => {
    Response.redirect = originalRedirect
  })

  function createRoutingWorker(log) {
    const modules = {
      // Root middleware
      './functions/_middleware.js': async () => ({
        onRequest: async (c) => {
          log.push(`root: params=${JSON.stringify(c.params)}`)
          c.data.root = true
          return c.next()
        },
      }),

      // Static subdirectory middleware
      './functions/api/_middleware.js': async () => ({
        onRequest: async (c) => {
          log.push(`api: params=${JSON.stringify(c.params)}`)
          c.data.api = true
          return c.next()
        },
      }),

      // Parameterized subdirectory middleware
      './functions/users/[id]/_middleware.js': async () => ({
        onRequest: async (c) => {
          log.push(`users_id: params=${JSON.stringify(c.params)}`)
          c.data.userId = c.params.id
          return c.next()
        },
      }),

      // Endpoint under parameterized subdirectory
      './functions/users/[id]/profile.js': async () => ({
        onRequest: async (c) => {
          return new Response(
            JSON.stringify({
              data: c.data,
              params: c.params,
            }),
            {
              headers: { 'Content-Type': 'application/json' },
            },
          )
        },
      }),

      // Catch-all subdirectory middleware
      './functions/docs/[[slug]]/_middleware.js': async () => ({
        onRequest: async (c) => {
          log.push(`docs_slug: params=${JSON.stringify(c.params)}`)
          return c.next()
        },
      }),

      // Endpoint under catch-all subdirectory
      './functions/docs/[[slug]]/index.js': async () => ({
        onRequest: async () => {
          return new Response('docs page')
        },
      }),

      // Multi-parameter nested middleware
      './functions/orgs/[orgId]/projects/[projectId]/_middleware.js': async () => ({
        onRequest: async (c) => {
          log.push(`org_project_mw: params=${JSON.stringify(c.params)}`)
          return c.next()
        },
      }),

      // Multi-parameter endpoint
      './functions/orgs/[orgId]/projects/[projectId]/index.js': async () => ({
        onRequest: async (c) => {
          return new Response(JSON.stringify(c.params), {
            headers: { 'Content-Type': 'application/json' },
          })
        },
      }),
    }

    return createWorker({ modules })
  }

  it('runs root and parameterized subdirectory middleware for /users/:id/profile', async () => {
    const log = []
    const worker = createRoutingWorker(log)

    const req = new Request('http://localhost/users/42/profile')
    const res = await worker.fetch(req, mockEnv, mockCtx)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(log).toEqual(['root: params={"id":"42"}', 'users_id: params={"id":"42"}'])
    expect(body.data.root).toBe(true)
    expect(body.data.userId).toBe('42')
    expect(body.params.id).toBe('42')
  })

  it('runs root and static subdirectory middleware for /api/users', async () => {
    const log = []
    const worker = createRoutingWorker(log)

    const req = new Request('http://localhost/api/users')
    const res = await worker.fetch(req, mockEnv, mockCtx)

    expect(res.status).toBe(404)
    expect(log).toEqual(['root: params={}', 'api: params={}'])
  })

  it('runs root and catch-all subdirectory middleware for /docs/guides/intro', async () => {
    const log = []
    const worker = createRoutingWorker(log)

    const req = new Request('http://localhost/docs/guides/intro')
    const res = await worker.fetch(req, mockEnv, mockCtx)
    const text = await res.text()

    expect(res.status).toBe(200)
    expect(text).toBe('docs page')
    expect(log).toEqual(['root: params={"slug":["guides","intro"]}', 'docs_slug: params={"slug":["guides","intro"]}'])
  })

  it('runs root and multi-parameter nested middleware for /orgs/:orgId/projects/:projectId', async () => {
    const log = []
    const worker = createRoutingWorker(log)

    const req = new Request('http://localhost/orgs/acme/projects/proj-101')
    const res = await worker.fetch(req, mockEnv, mockCtx)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ orgId: 'acme', projectId: 'proj-101' })
    expect(log).toEqual([
      'root: params={"orgId":"acme","projectId":"proj-101"}',
      'org_project_mw: params={"orgId":"acme","projectId":"proj-101"}',
    ])
  })

  describe('error logging', () => {
    function createErrorWorker() {
      return createWorker({
        modules: {
          './functions/_middleware.js': async () => ({
            onRequest: async (c) => {
              try {
                return await c.next()
              } catch (err) {
                return new Response(err.message, { status: err.status || 500 })
              }
            },
          }),
          './functions/test-401.js': async () => ({
            onRequest: async () => {
              const err = new Error('Unauthorized')
              err.status = 401
              throw err
            },
          }),
          './functions/test-500.js': async () => ({
            onRequest: async () => {
              const err = new Error('Database crash')
              err.status = 500
              throw err
            },
          }),
        },
      })
    }

    it('does not log client errors (400-499) to console.error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const errorWorker = createErrorWorker()

      const res = await errorWorker.fetch(new Request('http://localhost/test-401'), mockEnv, mockCtx)
      expect(res.status).toBe(401)
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it('logs server errors (>= 500) to console.error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const errorWorker = createErrorWorker()

      const res = await errorWorker.fetch(new Request('http://localhost/test-500'), mockEnv, mockCtx)
      expect(res.status).toBe(500)
      expect(errorSpy).toHaveBeenCalledTimes(1)
    })
  })

  it('exposes ctx and ctx.exports on c in fetch, queue, and scheduled', async () => {
    const mockExports = { Sandbox: { idFromName: () => 'do-id' } }
    const ctxWithExports = {
      exports: mockExports,
      waitUntil: () => {},
      passThroughOnException: () => {},
    }
    let queueCtxCaptured = null
    let scheduledCtxCaptured = null
    const exportsWorker = createWorker({
      modules: {
        './functions/exports-check.js': async () => ({
          onRequest: async (c) => {
            return new Response(
              JSON.stringify({
                hasCtx: c.ctx === ctxWithExports,
                hasExports: c.exports === mockExports,
                hasSandbox: typeof c.exports?.Sandbox?.idFromName === 'function',
              }),
              { headers: { 'Content-Type': 'application/json' } },
            )
          },
        }),
        './functions/queue.js': async () => ({
          queue: async (c) => {
            queueCtxCaptured = c
          },
        }),
        './functions/scheduled.js': async () => ({
          scheduled: async (c) => {
            scheduledCtxCaptured = c
          },
        }),
      },
    })

    const resExports = await exportsWorker.fetch(new Request('http://localhost/exports-check'), mockEnv, ctxWithExports)
    const exportsBody = await resExports.json()
    expect(exportsBody).toEqual({
      hasCtx: true,
      hasExports: true,
      hasSandbox: true,
    })

    await exportsWorker.queue({ messages: [] }, mockEnv, ctxWithExports)
    expect(queueCtxCaptured?.ctx).toBe(ctxWithExports)
    expect(queueCtxCaptured?.exports).toBe(mockExports)

    await exportsWorker.scheduled({ cron: '* * * * *' }, mockEnv, ctxWithExports)
    expect(scheduledCtxCaptured?.ctx).toBe(ctxWithExports)
    expect(scheduledCtxCaptured?.exports).toBe(mockExports)
  })

  it('returns 404 for vulnerability scan probes without invoking middleware or ASSETS.fetch', async () => {
    let assetsCalls = 0
    let mwCalls = 0
    const scanWorker = createWorker({
      modules: {
        './functions/_middleware.js': async () => ({
          onRequest: async (c) => {
            mwCalls++
            return c.next()
          },
        }),
      },
    })
    const scanEnv = {
      ASSETS: {
        fetch: async () => {
          assetsCalls++
          return new Response('asset', { status: 200 })
        },
      },
    }

    for (const probe of ['/.git/HEAD', '/main/.env', '/wp-admin/install.php', '/phpinfo.php', '/_profiler/phpinfo']) {
      const res = await scanWorker.fetch(new Request(`http://localhost${probe}`), scanEnv, mockCtx)
      expect(res.status, `Expected 404 for ${probe}`).toBe(404)
    }
    expect(mwCalls).toBe(0)
    expect(assetsCalls).toBe(0)
  })

  it('propagates middleware mutations to c.env through c.next(), and explicit nextEnv takes precedence', async () => {
    const envWorker = createWorker({
      modules: {
        './functions/_middleware.js': async () => ({
          onRequest: async (c) => {
            c.env = { ...c.env, mutated: 'from-root-mw' }
            return c.next()
          },
        }),
        './functions/override/_middleware.js': async () => ({
          onRequest: async (c) => {
            c.env = { ...c.env, mutated: 'ignored-because-explicit-nextEnv' }
            return c.next(c.request, { ...c.env, mutated: 'from-explicit-nextEnv' })
          },
        }),
        './functions/propagated.js': async () => ({
          onRequest: async (c) => new Response(JSON.stringify({ mutated: c.env.mutated, base: c.env.base })),
        }),
        './functions/override/index.js': async () => ({
          onRequest: async (c) => new Response(JSON.stringify({ mutated: c.env.mutated, base: c.env.base })),
        }),
      },
    })

    const baseEnv = { ...mockEnv, base: 'initial' }
    const resPropagated = await envWorker.fetch(new Request('http://localhost/propagated'), baseEnv, mockCtx)
    expect(await resPropagated.json()).toEqual({ mutated: 'from-root-mw', base: 'initial' })

    const resOverride = await envWorker.fetch(new Request('http://localhost/override'), baseEnv, mockCtx)
    expect(await resOverride.json()).toEqual({ mutated: 'from-explicit-nextEnv', base: 'initial' })
  })

  describe('WebSocket routing', () => {
    it('dispatches WebSocket upgrades to matched function routes and middleware', async () => {
      const log = []
      const wsResponse = { status: 101, webSocket: {} }
      let assetsCalls = 0
      const wsWorker = createWorker({
        modules: {
          './functions/_middleware.js': async () => ({
            onRequest: async (c) => {
              log.push(`mw:${c.params.venue}`)
              return c.next()
            },
          }),
          './functions/v1/venues/[venue]/ws.js': async () => ({
            onRequestGet: async (c) => {
              log.push(`route:${c.params.venue}`)
              return wsResponse
            },
          }),
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => {
            assetsCalls++
            return new Response('asset', { status: 404 })
          },
        },
      }

      const req = new Request('http://localhost/v1/venues/my-bar/ws?role=kds', {
        headers: { Upgrade: 'websocket' },
      })
      const res = await wsWorker.fetch(req, env, mockCtx)

      expect(res).toBe(wsResponse)
      expect(log).toEqual(['mw:my-bar', 'route:my-bar'])
      expect(assetsCalls).toBe(0)
    })

    it('forwards unmatched WebSocket upgrades directly to ASSETS without running middleware', async () => {
      let mwCalls = 0
      const assetWsResponse = { status: 101, webSocket: { source: 'assets' } }
      const wsWorker = createWorker({
        modules: {
          './functions/_middleware.js': async () => ({
            onRequest: async (c) => {
              mwCalls++
              return c.next()
            },
          }),
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => assetWsResponse,
        },
      }

      const req = new Request('http://localhost/unmatched-ws', {
        headers: { Upgrade: 'websocket' },
      })
      const res = await wsWorker.fetch(req, env, mockCtx)

      expect(res).toBe(assetWsResponse)
      expect(mwCalls).toBe(0)
    })

    it('returns 404 for unmatched WebSocket upgrades when env.ASSETS is absent', async () => {
      let mwCalls = 0
      const wsWorker = createWorker({
        modules: {
          './functions/_middleware.js': async () => ({
            onRequest: async (c) => {
              mwCalls++
              return c.next()
            },
          }),
        },
      })

      const req = new Request('http://localhost/unmatched-ws', {
        headers: { Upgrade: 'websocket' },
      })
      const res = await wsWorker.fetch(req, {}, mockCtx)

      expect(res.status).toBe(404)
      expect(mwCalls).toBe(0)
    })

    it('forwards Vite HMR WebSockets directly to ASSETS even when / matches a route', async () => {
      let indexCalls = 0
      const hmrResponse = { status: 101, webSocket: { source: 'vite-hmr' } }
      const wsWorker = createWorker({
        modules: {
          './functions/index.js': async () => ({
            onRequestGet: async () => {
              indexCalls++
              return new Response('<html>home</html>')
            },
          }),
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => hmrResponse,
        },
      }

      const req = new Request('http://localhost/', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': 'vite-hmr',
        },
      })
      const res = await wsWorker.fetch(req, env, mockCtx)

      expect(res).toBe(hmrResponse)
      expect(indexCalls).toBe(0)

      const pingReq = new Request('http://localhost/', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': 'custom-proto, Vite-Ping',
        },
      })
      const pingRes = await wsWorker.fetch(pingReq, env, mockCtx)

      expect(pingRes).toBe(hmrResponse)
      expect(indexCalls).toBe(0)
    })

    it('still blocks vulnerability scan paths even when Upgrade: websocket or spoofed vite-hmr protocol is sent', async () => {
      let assetsCalls = 0
      const wsWorker = createWorker({ modules: {} })
      const env = {
        ASSETS: {
          fetch: async () => {
            assetsCalls++
            return new Response('asset', { status: 200 })
          },
        },
      }

      const req = new Request('http://localhost/.env', {
        headers: { Upgrade: 'websocket' },
      })
      const res = await wsWorker.fetch(req, env, mockCtx)

      expect(res.status).toBe(404)
      expect(assetsCalls).toBe(0)

      const spoofedReq = new Request('http://localhost/.env', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': 'vite-hmr',
        },
      })
      const spoofedRes = await wsWorker.fetch(spoofedReq, env, mockCtx)

      expect(spoofedRes.status).toBe(404)
      expect(assetsCalls).toBe(0)
    })
  })

  describe('safe ASSETS fallback', () => {
    it('rejects non-GET/HEAD unmatched requests with 404 without calling ASSETS.fetch', async () => {
      let assetsCalls = 0
      const worker = createWorker({
        modules: {
          './functions/_middleware.js': async () => ({
            onRequest: async (c) => c.next(),
          }),
          './functions/get-only.js': async () => ({
            onRequestGet: async () => new Response('ok'),
          }),
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => {
            assetsCalls++
            return new Response('asset', { status: 200 })
          },
        },
      }

      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const res = await worker.fetch(new Request('http://localhost/unmatched', { method }), env, mockCtx)
        expect(res.status, `Expected 404 for ${method} /unmatched`).toBe(404)
        expect(await res.text()).toBe('Not Found')
      }

      // Also verify method mismatch on a GET-only route does not fall through to ASSETS.fetch
      const postGetOnly = await worker.fetch(new Request('http://localhost/get-only', { method: 'POST' }), env, mockCtx)
      expect(postGetOnly.status).toBe(404)
      expect(assetsCalls).toBe(0)

      // GET and HEAD still reach ASSETS.fetch for unmatched static paths
      const getRes = await worker.fetch(new Request('http://localhost/app.js', { method: 'GET' }), env, mockCtx)
      expect(getRes.status).toBe(200)
      const headRes = await worker.fetch(new Request('http://localhost/app.js', { method: 'HEAD' }), env, mockCtx)
      expect(headRes.status).toBe(200)
      expect(assetsCalls).toBe(2)
    })

    it('returns a clean 404 without throwing when env.ASSETS is missing', async () => {
      const worker = createWorker({ modules: {} })

      const resEmptyEnv = await worker.fetch(new Request('http://localhost/missing.png'), {}, mockCtx)
      expect(resEmptyEnv.status).toBe(404)
      expect(await resEmptyEnv.text()).toBe('Not Found')

      const resUndefinedEnv = await worker.fetch(new Request('http://localhost/missing.png'), undefined, mockCtx)
      expect(resUndefinedEnv.status).toBe(404)
      expect(await resUndefinedEnv.text()).toBe('Not Found')
    })

    it('supports opt-in assetFilter callback (sync and async) for static ASSETS fallback', async () => {
      let assetsCalls = 0
      const seenContexts = []
      const worker = createWorker({
        modules: {
          './functions/api/ping.js': async () => ({
            onRequestGet: async () => new Response('pong'),
          }),
        },
        assetFilter: async (req, { pathname, url, env }) => {
          seenContexts.push({ method: req.method, pathname, origin: url.origin, hasAssets: Boolean(env?.ASSETS) })
          return pathname.startsWith('/assets/')
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => {
            assetsCalls++
            return new Response('static-ok', { status: 200 })
          },
        },
      }

      // Matched function route bypasses assetFilter completely
      const apiRes = await worker.fetch(new Request('http://localhost/api/ping'), env, mockCtx)
      expect(apiRes.status).toBe(200)
      expect(await apiRes.text()).toBe('pong')
      expect(seenContexts).toHaveLength(0)

      // Disallowed path returns 404 without calling ASSETS.fetch
      const blockedRes = await worker.fetch(new Request('http://localhost/random-page'), env, mockCtx)
      expect(blockedRes.status).toBe(404)
      expect(await blockedRes.text()).toBe('Not Found')
      expect(assetsCalls).toBe(0)

      // Allowed GET and HEAD paths reach ASSETS.fetch
      const allowedRes = await worker.fetch(new Request('http://localhost/assets/logo.png'), env, mockCtx)
      expect(allowedRes.status).toBe(200)
      expect(await allowedRes.text()).toBe('static-ok')
      const allowedHeadRes = await worker.fetch(
        new Request('http://localhost/assets/logo.png', { method: 'HEAD' }),
        env,
        mockCtx,
      )
      expect(allowedHeadRes.status).toBe(200)
      const blockedHeadRes = await worker.fetch(
        new Request('http://localhost/random-page', { method: 'HEAD' }),
        env,
        mockCtx,
      )
      expect(blockedHeadRes.status).toBe(404)
      expect(assetsCalls).toBe(2)

      // Non-GET/HEAD requests return 404 without invoking assetFilter or ASSETS.fetch
      const postRes = await worker.fetch(
        new Request('http://localhost/assets/logo.png', { method: 'POST' }),
        env,
        mockCtx,
      )
      expect(postRes.status).toBe(404)
      expect(assetsCalls).toBe(2)

      // Missing env.ASSETS returns 404 without invoking assetFilter
      const missingAssetsRes = await worker.fetch(new Request('http://localhost/assets/logo.png'), {}, mockCtx)
      expect(missingAssetsRes.status).toBe(404)

      expect(seenContexts).toEqual([
        { method: 'GET', pathname: '/random-page', origin: 'http://localhost', hasAssets: true },
        { method: 'GET', pathname: '/assets/logo.png', origin: 'http://localhost', hasAssets: true },
        { method: 'HEAD', pathname: '/assets/logo.png', origin: 'http://localhost', hasAssets: true },
        { method: 'HEAD', pathname: '/random-page', origin: 'http://localhost', hasAssets: true },
      ])

      // Synchronous boolean-returning assetFilter works identically
      let syncAssetsCalls = 0
      const syncWorker = createWorker({
        modules: {},
        assetFilter: (_req, { pathname }) => pathname.startsWith('/public/'),
      })
      const syncEnv = {
        ASSETS: {
          fetch: async () => {
            syncAssetsCalls++
            return new Response('sync-ok', { status: 200 })
          },
        },
      }
      const syncBlocked = await syncWorker.fetch(new Request('http://localhost/private.txt'), syncEnv, mockCtx)
      expect(syncBlocked.status).toBe(404)
      const syncAllowed = await syncWorker.fetch(new Request('http://localhost/public/app.css'), syncEnv, mockCtx)
      expect(syncAllowed.status).toBe(200)
      expect(await syncAllowed.text()).toBe('sync-ok')
      expect(syncAssetsCalls).toBe(1)
    })

    it('prevents spoofed WebSocket or Vite HMR headers from bypassing method guard or assetFilter', async () => {
      let assetsCalls = 0
      let filterCalls = 0
      const worker = createWorker({
        modules: {
          './functions/get-only.js': async () => ({
            onRequestGet: async () => new Response('ok'),
          }),
          './functions/post-only.js': async () => ({
            onRequestPost: async () => new Response('created', { status: 201 }),
          }),
        },
        assetFilter: (_req, { pathname }) => {
          filterCalls++
          return pathname.startsWith('/assets/')
        },
      })
      const env = {
        ASSETS: {
          fetch: async () => {
            assetsCalls++
            return new Response('leaked-static', { status: 200 })
          },
        },
      }

      // Spoofed Upgrade: websocket on POST unmatched and method-mismatched routes returns 404 without filter or ASSETS
      const postUnmatchedWs = await worker.fetch(
        new Request('http://localhost/assets/logo.png', {
          method: 'POST',
          headers: { Upgrade: 'websocket' },
        }),
        env,
        mockCtx,
      )
      expect(postUnmatchedWs.status).toBe(404)

      const postGetOnlyWs = await worker.fetch(
        new Request('http://localhost/get-only', {
          method: 'POST',
          headers: { Upgrade: 'websocket' },
        }),
        env,
        mockCtx,
      )
      expect(postGetOnlyWs.status).toBe(404)

      const postHmrSpoof = await worker.fetch(
        new Request('http://localhost/disallowed', {
          method: 'POST',
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr' },
        }),
        env,
        mockCtx,
      )
      expect(postHmrSpoof.status).toBe(404)
      expect(filterCalls).toBe(0)
      expect(assetsCalls).toBe(0)

      // Spoofed GET with Upgrade: websocket on disallowed unmatched path is blocked by assetFilter before ASSETS.fetch
      const getDisallowedWs = await worker.fetch(
        new Request('http://localhost/disallowed', {
          headers: { Upgrade: 'websocket' },
        }),
        env,
        mockCtx,
      )
      expect(getDisallowedWs.status).toBe(404)
      expect(filterCalls).toBe(1)
      expect(assetsCalls).toBe(0)

      // Spoofed GET with Upgrade: websocket on matched POST-only route (runTask fallback) is blocked by assetFilter
      const getPostOnlyWs = await worker.fetch(
        new Request('http://localhost/post-only', {
          headers: { Upgrade: 'websocket' },
        }),
        env,
        mockCtx,
      )
      expect(getPostOnlyWs.status).toBe(404)
      expect(filterCalls).toBe(2)
      expect(assetsCalls).toBe(0)

      // Spoofed GET with vite-hmr protocol returning non-101 static file is blocked by assetFilter
      const getHmrSpoofDisallowed = await worker.fetch(
        new Request('http://localhost/disallowed', {
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr' },
        }),
        env,
        mockCtx,
      )
      expect(getHmrSpoofDisallowed.status).toBe(404)
      expect(filterCalls).toBe(3)

      // GET with vite-hmr protocol returning non-101 static file on an allowed path is permitted by assetFilter
      const getHmrAllowed = await worker.fetch(
        new Request('http://localhost/assets/logo.png', {
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr' },
        }),
        env,
        mockCtx,
      )
      expect(getHmrAllowed.status).toBe(200)
      expect(filterCalls).toBe(4)

      // Real Vite HMR 101 WebSocket upgrade still succeeds even when assetFilter rejects /
      const hmrUpgradeResponse = { status: 101, webSocket: { source: 'vite-hmr' } }
      const hmrEnv = {
        ASSETS: {
          fetch: async () => hmrUpgradeResponse,
        },
      }
      const realHmrRes = await worker.fetch(
        new Request('http://localhost/', {
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr' },
        }),
        hmrEnv,
        mockCtx,
      )
      expect(realHmrRes).toBe(hmrUpgradeResponse)

      // Cancels unconsumed non-101 Vite HMR response body if assetFilter throws
      const cancelSpy = vi.fn().mockResolvedValue(undefined)
      const throwingWorker = createWorker({
        modules: {},
        assetFilter: async () => {
          throw new Error('filter failed')
        },
      })
      const throwingEnv = {
        ASSETS: {
          fetch: async () => ({ status: 200, body: { cancel: cancelSpy } }),
        },
      }
      await expect(
        throwingWorker.fetch(
          new Request('http://localhost/disallowed', {
            headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr' },
          }),
          throwingEnv,
          mockCtx,
        ),
      ).rejects.toThrow('filter failed')
      expect(cancelSpy).toHaveBeenCalledTimes(1)
    })

    it('throws TypeError if assetFilter option is not a function', () => {
      expect(() => createWorker({ modules: {}, assetFilter: 'invalid' })).toThrow(TypeError)
    })
  })
})
