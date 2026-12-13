// Helper to escape regex special characters except brackets
function escapeRegex(str) {
  return str.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')
}

// Sort routes: static segments first, then params, then catchalls
function getSegmentScore(segment) {
  if (segment.startsWith('[[') && segment.endsWith(']]')) {
    return 2 // Catch-all: lowest priority
  }
  if (segment.startsWith('[') && segment.endsWith(']')) {
    return 1 // Parameter: medium priority
  }
  return 0 // Static: highest priority
}

function parsePathPattern(pathStr, isMiddleware = false) {
  const segments = pathStr.split('/').filter(Boolean)
  let regexStr = ''
  const paramNames = []

  for (const segment of segments) {
    if (segment.startsWith('[[') && segment.endsWith(']]')) {
      const name = segment.slice(2, -2)
      paramNames.push({ name, isCatchAll: true })
      regexStr += '(?:/(.*))?'
    } else if (segment.startsWith('[') && segment.endsWith(']')) {
      const name = segment.slice(1, -1)
      paramNames.push({ name, isCatchAll: false })
      regexStr += '/([^/]+)'
    } else {
      regexStr += '/' + escapeRegex(segment)
    }
  }

  if (regexStr === '') {
    regexStr = '/'
  }

  const regex = isMiddleware
    ? regexStr === '/'
      ? new RegExp('^(?:/.*)?$')
      : new RegExp(`^${regexStr}(?:/.*)?$`)
    : new RegExp(`^${regexStr}/?$`)

  return { regex, paramNames, segments }
}

const SCANNER_DOTFILE_SEGMENT_RE =
  /(?:^|\/)\.(?:git|svn|hg|bzr|env|aws|ssh|docker|kube|vscode|idea|ds_store|htaccess|htpasswd|npmrc|yarnrc|gitlab-ci|github|circleci|travis|bashrc|profile|bash_history|config|local|cache)(?:$|\/|\.|[-_])/i

const SCANNER_EXTENSION_RE =
  /\.(?:php\d?|phtml|phar|asp|aspx|jsp|jspx|cgi|pl|sh|bash|env|ini|conf|cfg|bak|old|orig|save|swp|sql|sqlite|sqlite3|db|log|pem|key|crt|p12|pfx)(?:$|\/)/i

const SCANNER_PATH_RE =
  /(?:^|\/)(?:wp-admin|wp-includes|wp-content|wp-login|wlwmanifest\.xml|xmlrpc\.php|phpmyadmin|pma|myadmin|adminer|actuator|_profiler|_ignition|telescope|phpinfo|php_info|server-status|server-info|cgi-bin|vendor\/phpunit|credentials\.json|secrets\.json|service-account\.json|web\.config|composer\.(?:json|lock)|dockerfile|docker-compose(?:\.ya?ml)?|etc\/(?:passwd|shadow|hosts)|proc\/self|windows\/win\.ini|boot\.ini)(?:$|\/)/i

function extractRawPathname(rawUrl = '') {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  const withoutHash = rawUrl.split('#')[0]
  const withoutQuery = withoutHash.split('?')[0]
  const schemeIdx = withoutQuery.indexOf('://')
  if (schemeIdx >= 0) {
    const slashIdx = withoutQuery.indexOf('/', schemeIdx + 3)
    return slashIdx >= 0 ? withoutQuery.slice(slashIdx) : '/'
  }
  return withoutQuery
}

export function isVulnerabilityScanPath(pathname = '', rawUrl = '') {
  if (typeof pathname !== 'string' || !pathname) return false
  const rawPath = extractRawPathname(rawUrl) || pathname
  if (/(?:%2e%2e|%252e|%00|\\)/i.test(rawPath)) {
    return true
  }
  let decoded = pathname
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return true
  }
  if (decoded.includes('..') || decoded.includes('\0') || decoded.includes('\\')) {
    return true
  }
  if (decoded.startsWith('/node_modules/.vite/') || decoded.startsWith('/@')) {
    return false
  }
  if (SCANNER_DOTFILE_SEGMENT_RE.test(decoded)) return true
  if (SCANNER_EXTENSION_RE.test(decoded)) return true
  if (SCANNER_PATH_RE.test(decoded)) return true
  return false
}

function isViteHmrWebSocket(request) {
  const protocol = request.headers.get('Sec-WebSocket-Protocol')
  if (!protocol) return false
  return protocol
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .some((p) => p === 'vite-hmr' || p === 'vite-ping')
}

function notFoundResponse() {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  })
}

function notFoundScanResponse() {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}

async function resolveHandlers(module, method) {
  const handlerName = 'onRequest' + method.charAt(0).toUpperCase() + method.slice(1).toLowerCase()
  let handler = module[handlerName] || module.onRequest || module.default
  if (!handler) return []
  if (Array.isArray(handler)) return handler
  return [handler]
}

export function createWorker(options = {}) {
  const { modules, queue: staticQueue, scheduled: staticScheduled, assetFilter } = options
  if (assetFilter !== undefined && typeof assetFilter !== 'function') {
    throw new TypeError('createWorker option "assetFilter" must be a function')
  }

  // Override Response.redirect to return mutable Response objects (fixes workerd immutable header errors)
  Response.redirect = function (url, status = 302) {
    return new Response(null, {
      status,
      headers: { Location: url },
    })
  }

  // Parse modules into middlewares and route endpoints
  const middlewares = []
  const routes = []

  for (const key of Object.keys(modules || {})) {
    const isMiddleware = key.endsWith('_middleware.js')

    // Normalize path relative to 'functions'
    let relPath = key.replace(/^(\.\.?\/)?functions/, '')

    if (isMiddleware) {
      let prefix = relPath.slice(0, -'/_middleware.js'.length)
      if (prefix === '') prefix = '/'

      const { regex, paramNames, segments } = parsePathPattern(prefix, true)

      middlewares.push({
        key,
        prefix,
        regex,
        paramNames,
        segments,
        importModule: modules[key],
      })
    } else {
      // Skip queue.js and scheduled.js as they are worker event handlers rather than request endpoints
      if (relPath === '/queue.js' || relPath === '/scheduled.js') {
        continue
      }

      let routePath = relPath.replace(/\.js$/, '')
      if (routePath.endsWith('/index')) {
        routePath = routePath.slice(0, -6)
      }
      if (routePath === '/index' || routePath === '') {
        routePath = '/'
      }

      const { regex, paramNames, segments } = parsePathPattern(routePath, false)

      routes.push({
        key,
        routePath,
        regex,
        paramNames,
        segments,
        importModule: modules[key],
      })
    }
  }

  // Sort routes: static segments first, then params, then catchalls
  routes.sort((a, b) => {
    const minLen = Math.min(a.segments.length, b.segments.length)
    for (let i = 0; i < minLen; i++) {
      const scoreA = getSegmentScore(a.segments[i])
      const scoreB = getSegmentScore(b.segments[i])
      if (scoreA !== scoreB) {
        return scoreA - scoreB
      }
    }
    return b.segments.length - a.segments.length
  })

  // Sort middlewares by segment count ascending (root first), then by segment score
  middlewares.sort((a, b) => {
    const minLen = Math.min(a.segments.length, b.segments.length)
    for (let i = 0; i < minLen; i++) {
      const scoreA = getSegmentScore(a.segments[i])
      const scoreB = getSegmentScore(b.segments[i])
      if (scoreA !== scoreB) {
        return scoreA - scoreB
      }
    }
    return a.segments.length - b.segments.length
  })

  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url)
      const pathname = url.pathname
      const method = request.method
      const requestMethod = (method || 'GET').toUpperCase()
      const isWebSocket = requestMethod === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
      if (
        isWebSocket &&
        isViteHmrWebSocket(request) &&
        typeof env?.ASSETS?.fetch === 'function' &&
        !isVulnerabilityScanPath(pathname, request.url)
      ) {
        const hmrResponse = await env.ASSETS.fetch(request)
        if (hmrResponse.status === 101 || typeof assetFilter !== 'function') {
          return hmrResponse
        }
        try {
          if (await assetFilter(request, { pathname, url, env })) {
            return hmrResponse
          }
        } catch (err) {
          await hmrResponse.body?.cancel?.()
          throw err
        }
        await hmrResponse.body?.cancel?.()
        return notFoundResponse()
      }

      const safeDecode = (str) => {
        try {
          return decodeURIComponent(str)
        } catch {
          return str
        }
      }

      // Find matching middlewares and endpoint
      const matchedMiddlewares = []
      let params = {}

      for (const m of middlewares) {
        const match = pathname.match(m.regex)
        if (match) {
          matchedMiddlewares.push(m)
          let matchIndex = 1
          for (const paramInfo of m.paramNames) {
            const val = match[matchIndex++]
            if (paramInfo.isCatchAll) {
              params[paramInfo.name] = val ? val.split('/').map(safeDecode) : []
            } else {
              params[paramInfo.name] = val ? safeDecode(val) : undefined
            }
          }
        }
      }

      let matchedRoute = null

      for (const route of routes) {
        const match = pathname.match(route.regex)
        if (match) {
          matchedRoute = route
          let matchIndex = 1
          for (const paramInfo of route.paramNames) {
            const val = match[matchIndex++]
            if (paramInfo.isCatchAll) {
              params[paramInfo.name] = val ? val.split('/').map(safeDecode) : []
            } else {
              params[paramInfo.name] = val ? safeDecode(val) : undefined
            }
          }
          break
        }
      }

      if (!matchedRoute && isVulnerabilityScanPath(pathname, request.url)) {
        return notFoundScanResponse()
      }

      if (isWebSocket && !matchedRoute) {
        if (typeof env?.ASSETS?.fetch !== 'function') {
          return notFoundResponse()
        }
        if (typeof assetFilter === 'function') {
          const allowed = await assetFilter(request, { pathname, url, env })
          if (!allowed) {
            return notFoundResponse()
          }
        }
        return await env.ASSETS.fetch(request)
      }

      const tasks = matchedMiddlewares.map((m) => ({ type: 'middleware', info: m }))
      if (matchedRoute) {
        tasks.push({ type: 'endpoint', info: matchedRoute })
      }

      const data = {}

      async function runTask(taskIdx, handlerIdx, currentHandlers, req, environment) {
        if (handlerIdx < currentHandlers.length) {
          const handler = currentHandlers[handlerIdx]
          const context = {
            request: req,
            env: environment,
            ctx,
            exports: ctx.exports,
            params,
            data,
            waitUntil: ctx.waitUntil.bind(ctx),
            passThroughOnException: () => ctx.passThroughOnException(),
            next: (nextReq, nextEnv) =>
              runTask(taskIdx, handlerIdx + 1, currentHandlers, nextReq || req, nextEnv || context.env),
          }
          return await handler(context)
        }

        if (taskIdx < tasks.length) {
          const task = tasks[taskIdx]
          try {
            const module = await task.info.importModule()
            const handlers = await resolveHandlers(module, method)
            return await runTask(taskIdx + 1, 0, handlers, req, environment)
          } catch (err) {
            const status = err?.status || err?.statusCode || err?.options?.status
            if (!status || status >= 500) {
              console.error(`Error executing handler for ${task.info.key}:`, err)
            }
            throw err
          }
        }

        // Reached the end of the chain, fallback to ASSETS (never forward vulnerability scanner probes,
        // non-GET/HEAD requests, or requests rejected by an opt-in assetFilter)
        let reqUrl
        try {
          reqUrl = new URL(req.url)
        } catch {
          return notFoundScanResponse()
        }
        if (isVulnerabilityScanPath(reqUrl.pathname, req.url)) {
          return notFoundScanResponse()
        }
        const reqMethod = (req.method || 'GET').toUpperCase()
        const isReqWebSocket = reqMethod === 'GET' && req.headers.get('Upgrade')?.toLowerCase() === 'websocket'
        if (reqMethod !== 'GET' && reqMethod !== 'HEAD') {
          return notFoundResponse()
        }
        if (typeof environment?.ASSETS?.fetch !== 'function') {
          return notFoundResponse()
        }
        if (typeof assetFilter === 'function') {
          const allowed = await assetFilter(req, { pathname: reqUrl.pathname, url: reqUrl, env: environment })
          if (!allowed) {
            return notFoundResponse()
          }
        }
        try {
          const fallbackResponse = await environment.ASSETS.fetch(req)
          if (isReqWebSocket || fallbackResponse.status === 101) {
            return fallbackResponse
          }
          return new Response(fallbackResponse.body, fallbackResponse)
        } catch (e) {
          return new Response(`Not Found: ${e.message}`, { status: 404 })
        }
      }

      return await runTask(0, 0, [], request, env)
    },

    async queue(batch, env, ctx) {
      let queueFn = staticQueue
      if (!queueFn && modules) {
        const key = Object.keys(modules).find((k) => k.endsWith('/queue.js'))
        if (key) {
          const mod = await modules[key]()
          queueFn = mod.queue || mod.default
        }
      }
      if (queueFn) {
        const c = {
          batch,
          env,
          ctx,
          exports: ctx.exports,
          data: {},
          waitUntil: (promise) => ctx.waitUntil(promise),
          passThroughOnException: () => ctx.passThroughOnException(),
        }
        return await queueFn(c)
      }
    },

    async scheduled(controller, env, ctx) {
      let scheduledFn = staticScheduled
      if (!scheduledFn && modules) {
        const key = Object.keys(modules).find((k) => k.endsWith('/scheduled.js'))
        if (key) {
          const mod = await modules[key]()
          scheduledFn = mod.scheduled || mod.default
        }
      }
      if (scheduledFn) {
        const c = {
          controller,
          env,
          ctx,
          exports: ctx.exports,
          data: {},
          waitUntil: (promise) => ctx.waitUntil(promise),
          passThroughOnException: () => ctx.passThroughOnException(),
        }
        return await scheduledFn(c)
      }
    },
  }
}
