# Flaregun

JavaScript helpers for Cloudflare dev services.

<img width="609" height="298" alt="flaregun3" src="https://github.com/user-attachments/assets/95b8eb01-fa37-4378-b209-5811b0362498" />

## Starter kit

Check out [the starter kit](https://github.com/treeder/flaregun-starter) for a quick start. This will setup everything you need to run a full-stack cloudflare app.

## Install

```sh
npm install treeder/flaregun
```

## D1 Sqlite Database

Flaregun offers a great wrapper around the default D1 interface that handles inserting and updating objects, assigning IDs,
querying nested JSON objects, merge updates, etc.

### Define your models

D1 uses [models](https://github.com/treeder/models) to resolve table names and parse fields (dates, booleans, JSON, etc.) into the proper JavaScript types. This uses the same format as [Lit](https://lit.dev) properties, and you can use the same models for automatic [migrations](https://github.com/treeder/migrations), JSON parsing, etc.

First, define your models with JavaScript types or custom parsers (see [models](https://github.com/treeder/models) for more info):

```js
export class User {
  // Table name defaults to 'users' (pluralized camelCase of the class name); set `static table = '...'` to override
  static properties = {
    id: {
      type: String,
      primaryKey: true,
    },
    createdAt: {
      type: Date,
    },
    updatedAt: {
      type: Date,
    },
    name: {
      type: String,
    },
    email: {
      type: String,
    },
    data: {
      type: Object, // stored as JSON; you can add sub-fields with `index: true` for automatic SQLite expression indexes
    },
  }
}
```

### Usage

Pass the model class (e.g. `User`) to all D1 methods instead of a string table name:

```js
import { D1 } from 'flaregun'
import { User, OrgUser } from './models/user.js'

// D1
let d1 = new D1(env.D1) // just adds some extra functionality to the built in d1 interface, you can still use it just as you normally would too.
// Optional retry config (D1 defaults to retries: 5 on transient errors; pass retries: 0 to disable)
// let d1 = new D1(env.D1, { retries: 3, maxElapsedMs: 8000 })

// then you can use the new functions
// insert new data
let user = {
  name: 'Jimbo',
  email: 'x@y.com',
  data: { role: 'admin', tempFlag: true, settings: { theme: 'dark', notifications: true } },
}
await d1.insert(User, user)

// partial updates — only pass the fields you want to change (no need to fetch first)
await d1.update(User, user.id, { name: 'Jim Bean' })

// JSON fields are automatically merged in SQLite using `json_patch` (RFC 7396),
// so you can update or add nested properties without fetching and merging manually:
// preserves `data.role`, `data.tempFlag`, and `data.settings.notifications`!
await d1.update(User, user.id, {
  data: {
    awesome: true,
    settings: { theme: 'light' },
  },
})

// set a JSON property to `null` to delete that key from the JSON object (per RFC 7396)
await d1.update(User, user.id, {
  data: { tempFlag: null },
})

// get object
user = await d1.get(User, user.id)

// querying (`all`, or `query` alias)
// simple equality queries
let users = await d1.all(User, {
  where: { email: 'x@y.com' },
})

// more complex queries
let users = await d1.all(User, {
  where: [
    ['orgId', '=', orgId],
    ['createdAt', '>', new Date(Date.now() - 48 * 60 * 60 * 1000)],
  ],
  order: ['createdAt', 'asc'],
  limit: 100,
})

// multiple order clauses
let users = await d1.all(User, {
  order: [
    ['lastName', 'asc'],
    ['firstName', 'asc'],
  ],
})

// OR queries
let where = []
where.push([['showAt', '<=', now], 'OR', ['showAt', 'IS', null]])
let users = await d1.all(User, {
  where,
})

// querying JSON data using path notation
let users = await d1.all(User, {
  where: [['data.awesome', '=', true]],
})

// join queries
let users = await d1.all(User, {
  where: [['createdAt', '>', new Date(Date.now() - 48 * 60 * 60 * 1000)]],
  join: [
    {
      type: 'INNER',
      table: OrgUser,
      on: ['id', '=', 'userId'],
      where: {
        // this is the same as regular where, but applies to this table
        status: 'active',
      },
    },
  ],
  order: ['createdAt', 'asc'],
  limit: 100,
})

// counts
let userCount = await d1.count(User, {
  where: { orgId },
})
```

### Partial Updates & JSON Merge (`json_patch`)

`d1.update(Model, id, patch)` only updates the columns you pass, and any plain object column (like `data`) is merged atomically in SQLite using `json_patch(COALESCE(field, '{}'), ?)` ([RFC 7396](https://datatracker.ietf.org/doc/html/rfc7396)). You can update one or two top-level or nested JSON fields directly without fetching the row first and merging in JavaScript (avoiding extra round-trips and read-modify-write race conditions). Setting a JSON key to `null` removes that key from the stored JSON object.

## KV

A wrapper around Cloudflare's KV binding that implements the standard JavaScript [Storage interface](https://developer.mozilla.org/en-US/docs/Web/API/Storage) (`getItem`, `setItem`, `removeItem`, `clear`), making it easy to swap with browser storage or standard storage providers:

```js
import { KV } from 'flaregun'

let kv = new KV(env.KV)

// Standard Storage interface methods
await kv.setItem('foo', 'bar')
let foo = await kv.getItem('foo') // 'bar'
await kv.removeItem('foo')

// setItem and set automatically handle string coercion and object serialization
await kv.setItem('isEnabled', true)
await kv.setItem('config', { theme: 'dark' })

// JSON convenience helpers
await kv.putJSON('user', { name: 'Jimbo', role: 'admin' })
let user = await kv.getJSON('user')

// Native Cloudflare KV methods (get, put, delete, list) and options are fully supported
await kv.put('key', 'value', { expirationTtl: 3600 })
let val = await kv.get('key')
await kv.delete('key')
let list = await kv.list({ prefix: 'user:' })

// Clear all keys
await kv.clear()

// Optional transient-error retries (disabled by default: retries: 0)
let resilientKv = new KV(env.KV, { retries: 3, baseDelayMs: 15, maxElapsedMs: 8000 })
```

### Scoped Storage (Namespacing)

You can scope KV by a prefix to treat it as isolated, user-specific, or tenant-specific storage:

```js
// Create a scoped KV instance (delimiter ':' is automatically added if omitted)
const userStorage = kv.scope(`user:${user.id}`)

// Keys are automatically prefixed under the hood (e.g. 'user:123:theme')
await userStorage.setItem('theme', 'dark')
await userStorage.putJSON('settings', { beta: true })

const theme = await userStorage.getItem('theme') // 'dark'

// list() returns keys with the scope prefix stripped
const { keys } = await userStorage.list() // [{ name: 'theme' }, { name: 'settings' }]

// clear() safely deletes ONLY keys within this scope
await userStorage.clear()

// Chaining scopes is also supported:
const tenantStorage = kv.scope('tenantA')
const scopedUserStorage = tenantStorage.scope(`user:${user.id}`) // prefix: 'tenantA:user:123:'
```

## R2

A lightweight wrapper around Cloudflare's R2 bucket binding (`get`, `head`, `put`, `delete`, `list`, `createMultipartUpload`, `resumeMultipartUpload`) with opt-in transient-error retries (`retries: 0` by default so behavior matches the raw binding unless enabled):

```js
import { R2 } from 'flaregun'

// No retries by default (exact native binding behavior)
let r2 = new R2(env.R2)

// Opt in to transient-error retries (e.g. Cloudflare R2 internal error 10001)
let resilientR2 = new R2(env.R2, { retries: 3, baseDelayMs: 15, maxElapsedMs: 8000 })

await resilientR2.put('uploads/logo.png', bytes, { httpMetadata: { contentType: 'image/png' } })
const obj = await resilientR2.get('uploads/logo.png')
```

> Note: `ReadableStream` values passed to `KV.put` or `R2.put` are never retried because streams cannot be safely re-read after consumption.

## Recommended Context Convention (`c.data`)

Initialize wrapped bindings once in your request setup middleware and read them from `c.data` everywhere instead of mutating `c.env`:

```js
c.data.d1 = new D1(c.env.D1)
c.data.kv = new KV(c.env.KV, { retries: 3 })
c.data.r2 = new R2(c.env.R2, { retries: 3 })
```

## Error Handler

This is a special error handler that will format your error nicely formatted for Cloudflare logging and
the ability to send notifications, etc.

In your global request handler (if you're using cloudflare workers file based routing, in your root `_middleware.js`).

```js
// define your ErrorHandler with options
const errorHandler = new ErrorHandler()

// then in your global wrapper:
try {
  await c.next()
} catch (err) {
  return errorHandler.handle(c, err)
}
```

### Error Alerts

You can have the errors sent to a webhook:

```js
const errorHandler = new ErrorHandler({
  postTo: {
    url: 'https://x.y/webhook',
    options: {
      method: 'POST',
      body: (message) => {
        return { text: message }
      },
    },
  },
})
```

Change the body function to change the format expected by the webhook service you are using.

To prevent duplicate errors, ensure you have a key/value store bound at `c.data.kv` or `c.env.KV`.

## Scheduler

This makes it easy to handle events on a schedule.

```js
const scheduler = new Scheduler()
scheduler.addEventListener('hour', myFunction)

// Daily schedules run at 00:00 (midnight) by default, or specify the hour (0-23):
scheduler.addEventListener('day', myDailyFunction, { hour: 2 }) // runs daily at 2:00 AM UTC
```

That will call `myFunction(c)` every hour. You can use minute, hour, day, week, month, 5minutes, 15minutes.

Setup a cron trigger in your worker settings to run every minute: `*/1 * * * *`

And add this scheduled function to your worker:

```js
async scheduled(event, env, ctx) {
  // let scheduledTime = new Date(event.scheduledTime)
  console.log(`Scheduled event fired. cron: ${event.cron}`)
  try {
    await scheduler.run(event)
  } catch(e){
    console.error(e)
  }
}
```

## Logging

You can use CloudflareLogger to get nicely formatted messages for cloudflare logging while
using it just like console.log. Setup in `_middleware.js` like this:

```js
let rid = nanoid()
let url = new URL(req.url)
c.data.logger = new CloudflareLogger({ data: { requestId: rid, path: url.pathname } })
```

The extra data added above will be logged in all messages for easy filtering.

Then use it:

```js
c.data.logger.log('This is a message')
// with more data
c.data.logger.log('This is a message', { foo: 'bar' })
// errors
c.data.logger.log(new Error('This is an error'))
```

If you want to add some data along the way, in middleware or during function chains:

```js
let logger = c.data.logger.with('foo', 'bar')
logger.log('This is a message')
```

## Middleware

If you're using file based routing, you can add our middleware.

Add this to your root `_middleware.js`:

```js
import { timer } from 'flaregun/middleware/timer.js'
import { cors } from 'flaregun/middleware/cors.js'

export async function wrap(c) {
  // your own things can go here
}

export const onRequest = [timer, cors, wrap]
```
