const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export async function cors(c) {
  let r
  if (c.request.method == 'OPTIONS') {
    r = new Response(null, {
      status: 204,
    })
  } else {
    r = await c.next()
    if (!r || r.status === 101 || r.webSocket || r.status < 200 || r.status > 599) {
      return r
    }
    r = new Response(NULL_BODY_STATUSES.has(r.status) ? null : r.body, {
      status: r.status,
      statusText: r.statusText,
      headers: r.headers,
    })
  }
  const allowedOrigin = c.env?.CORS_ORIGIN || '*'
  r.headers.set('Access-Control-Allow-Origin', allowedOrigin)
  r.headers.set('Access-Control-Max-Age', '86400')
  r.headers.set('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS')
  r.headers.set('Access-Control-Allow-Headers', '*')
  return r
}
