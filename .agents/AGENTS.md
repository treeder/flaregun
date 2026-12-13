# Flaregun Library Usage Rules

Guidelines and instructions for using the `flaregun` library on Cloudflare.

## D1 Database Wrapper (`flaregun/d1.js`)

The `D1` class wraps the native Cloudflare D1 Database binding to add advanced object mapping, query builders, and automated field formatting.

### Instantiation

- Instantiate with `new D1(env.D1, options)` or retrieve from context if pre-initialized (e.g. `c.data.d1`).
- Retry options: `retries` (default `3`, pass `{ retries: 0 }` to disable), `baseDelayMs` (default `15`), `maxDelayMs` (default `1000`), `maxElapsedMs` (default `0` / unlimited), `shouldRetry`, and `debug`.
- You can enable debugging by setting `d1.debug = true` or passing `{ debug: true }`.

### Models and Table Names

- Always pass the model class (using the `models` npm library) rather than a string table name for database operations (`get`, `insert`, `update`, `delete`, `all`, `first`, `count`, and joins). String table names are supported only as a fallback when no model class exists.
  ```js
  import { User } from './models/User.js'
  // Resolves the table name from the class name ('users', or User.table if overridden) and parses fields automatically
  const user = await d1.get(User, userId)
  ```
- Using model classes ensures date strings, booleans, and JSON properties are parsed into native JavaScript types based on the model's `static properties`.
- Table names default to the pluralized `camelCase` of the model class name (e.g., `User` -> `'users'`, `OrgUser` -> `'orgUsers'`), or `static table` if explicitly set on the class.
- Prefer `camelCase` for values stored in the database (e.g., `product.type = 'teddyBears'` instead of `'teddy_bears'` or `'teddy-bears'`).

### Schema Design & the `data` JSON Column

- Include a `data: { type: Object }` JSON column on models and **prefer storing miscellaneous, optional, or primarily display-oriented fields inside `data`** instead of adding top-level table columns.
- **Keep top-level columns for fields that matter to the relational schema**: primary keys (`id`), foreign keys (`userId`, `orgId`), timestamps (`createdAt`, `updatedAt`), fields with indexes or unique constraints (`email`, `status`, `slug`), join keys, or fields frequently used in SQL filtering, sorting, or aggregation.
- **Put display/metadata fields in `data`**: UI labels, descriptions, avatars/thumbnails, settings, preferences, tags, feature flags, notes, or evolving domain attributes that are mostly rendered rather than indexed.
- This keeps tables lean and avoids schema migrations when adding or changing fields, while still supporting atomic partial updates via `json_patch` (`d1.update(Model, id, { data: { subtitle: 'New' } })`) and occasional JSON path queries (`[['data.category', '=', 'books']]`).
  ```js
  export class Product {
    static properties = {
      id: { type: String, primaryKey: true },
      userId: { type: String, index: true },
      status: { type: String, index: true },
      price: { type: Number },
      data: { type: Object }, // display & flexible fields: category, tags, discount, badges, etc.
      createdAt: { type: Date },
      updatedAt: { type: Date },
    }
  }
  ```

### Database Operations

- **Get**: `await d1.get(User, id, q = {})` retrieves a single record by ID.
- **Delete**: `await d1.delete(User, id)` deletes a record by ID.
- **Insert**: `await d1.insert(User, obj)` inserts a new record.
  - Automatically generates an alphanumeric ID using `nanoid()` if `id` is omitted.
  - Automatically inserts `createdAt` and `updatedAt` timestamps.
- **Update**: `await d1.update(User, id, obj)` updates a record by ID.
  - Supports partial updates: pass only the columns/fields you want to modify without fetching the record first.
  - Automatically updates the `updatedAt` field to the current timestamp.
  - **JSON Merge Patch (`json_patch`)**: Object properties inside the update payload are merged atomically in SQLite using `json_patch(COALESCE(field, '{}'), ?)` ([RFC 7396](https://datatracker.ietf.org/doc/html/rfc7396)). You can update or add nested JSON fields without fetching the object and merging manually (and set a key to `null` to remove it):
    ```js
    // Merges into existing `data` JSON without overwriting sibling/nested keys
    await d1.update(User, userId, {
      data: { settings: { theme: 'light' }, tempFlag: null },
    })
    ```
- **Count**: `await d1.count(User, q = {})` returns the count of matching rows.
- **First**: `await d1.first(User, q = {})` retrieves the first matching record.
- **All**: `await d1.all(User, q = {})` (or `d1.query(User, q = {})`) retrieves all matching records.

### Advanced Querying (`d1.all(User, q)` / `d1.query(User, q)`)

The `all` / `query` methods accept a query options object `q` with the following parameters:

- `where`: Filters the query.
  - **Equality Object**: `{ email: 'user@example.com', status: 'active' }` (creates `WHERE email = ? AND status = ?`).
  - **Operator Array**: `[['createdAt', '>', date], ['orgId', '=', orgId]]`.
  - **OR Conditions**: `[[['status', '=', 'pending'], 'or', ['status', '=', 'failed']]]`.
  - **JSON Path Querying**: Query nested JSON properties using dot notation: `[['data.role', '=', 'admin']]` (compiles to SQL `json_extract(data, '$.role')`).
- `order`: Specifies ordering. Accepts a single order `['createdAt', 'desc']`, multiple orders `[['lastName', 'asc'], ['firstName', 'asc']]`, an object `{ lastName: 'asc', firstName: 'asc' }`, or a string `'createdAt desc'`. Supports JSON paths and table prefixes.
- `limit`: Maximum number of records to return, e.g., `100`.
- `offset`: Query offset.
- `columns`: Array of specific columns to retrieve.
- `join`: Join query configuration using model classes (e.g., `join: [OrgUser]` or `join: [{ type: 'INNER', table: OrgUser, on: ['id', '=', 'userId'] }]`).

---

## KV Wrapper (`flaregun/kv.js`)

A wrapper around the Cloudflare KV binding that simplifies reading and writing JSON objects.

- **Instantiation**: Instantiate with `new KV(env.KV, options)` or retrieve from context (e.g. `c.data.kv`).
- **Retry Options**: Retries transient Cloudflare KV errors by default (`retries: 3`; pass `{ retries: 0 }` or `{ retry: false }` to disable). Supports `retries`, `baseDelayMs`, `maxDelayMs`, `maxElapsedMs`, `shouldRetry`, `debug`; inherited by `kv.scope(...)`; `ReadableStream` `put` bodies are never retried.
- **JSON Storage**:
  - Store objects: `await kv.putJSON(key, { foo: 'bar' })`.
  - Retrieve objects: `const data = await kv.getJSON(key)`. (Automatically returns `null` or parsed JSON).
- **Standard Operations**: Use `get`, `put`, `delete`, and `list` for standard string values.
- **Web Storage API**: Implements `getItem`, `setItem`, `removeItem`, and `clear`.
- **Scoped Storage**: Create isolated namespaces with ``const userKV = kv.scope(`user:${user.id}`)``.
  - Prefixing is handled automatically on reads/writes.
  - `list()` strips the scope prefix from returned key names.
  - `clear()` deletes only keys within that scope, leaving the rest of KV untouched.

---

## R2 Wrapper (`flaregun/r2.js`)

A lightweight wrapper around Cloudflare's R2 bucket binding with automatic transient-error retries.

- **Instantiation**: Instantiate with `new R2(env.R2, options)` or retrieve from context (e.g. `c.data.r2`).
- **Retry Options**: Retries transient Cloudflare R2 errors by default (`retries: 3`, e.g., error `(10001)`, `5xx`, network resets; pass `{ retries: 0 }` or `{ retry: false }` to disable). `ReadableStream` `put` bodies are passed through without retry.
- **Methods**: `get`, `head`, `put`, `delete`, `list`, `createMultipartUpload`, and `resumeMultipartUpload`.

---

## Logger (`flaregun/logger.js`)

`CloudflareLogger` formats logging messages and includes request metadata.

- **Contextual Logger**: Use `logger.with(key, value)` to clone the logger and add metadata fields:
  ```js
  const logger = c.data.logger.with('userId', user.id)
  logger.log('User signed in')
  ```
- **Logging Behavior**:
  - Calling `logger.log(...)` behaves like `console.log`.
  - If the last argument is an object, it is serialized under a `data` field in the log.
  - If the last argument is an `Error` object, it is logged with `level: 'error'` and includes the full error message, stack trace, status, and cause.

---

## Error Handler (`flaregun/errors.js`)

Formats errors for Cloudflare Logs, responds with clean JSON errors, and handles webhook alerting.

- **Integration**: Typically invoked in a global wrapper or middleware try-catch block:
  ```js
  try {
    await c.next()
  } catch (err) {
    return errorHandler.handle(c, err)
  }
  ```
- **Alert Webhooks**: Configured via `options.postTo`.
- **Deduplication**: Automatically suppresses duplicate error reports for 2 days by checking and recording occurrences in `c.data.kv` (falling back to `c.env.KV` if bound).

---

## Scheduler (`flaregun/scheduler.js`)

Triggers scheduled functions at custom intervals using a single Cloudflare minute cron trigger.

- **Setup**: Add event listeners for `'minute'`, `'5minutes'`, `'15minutes'`, `'hour'`, or `'day'`:
  ```js
  const scheduler = new Scheduler()
  scheduler.addEventListener('hour', myHourlyJob)
  // Daily tasks default to hour 0 (midnight UTC), or specify target hour (0-23):
  scheduler.addEventListener('day', myDailyJob, { hour: 2 }) // runs at 2:00 AM
  ```
- **Execution**: Trigger the scheduler inside the worker `scheduled` handler:
  ```js
  export async function scheduled(c) {
    await c.data.globals.scheduler.run(c, c.controller)
  }
  ```

---

## Worker Router & Context (`flaregun/worker.js`)

`createWorker` builds a Cloudflare Worker router supporting Pages Functions-style routing (`functions/`), middleware, `queue`, and `scheduled` handlers.

- **Safe `ASSETS` Fallback**:
  - Unmatched vulnerability scanner probes are blocked with `404` before running middleware or `ASSETS.fetch`.
  - Non-`GET`/`HEAD` (non-WebSocket) requests that fall through to static assets return `404` without invoking `env.ASSETS.fetch`.
  - Missing `env.ASSETS` bindings return a clean `404` instead of throwing.
  - Pass an optional `assetFilter(request, { pathname, url, env })` callback to `createWorker({ modules, assetFilter })` to restrict which `GET`/`HEAD` requests may fall through to `env.ASSETS.fetch` (returning falsy yields `404`).

- **Context Properties (`c`)**:
  - `c.request`: Incoming `Request` (in `fetch` handlers).
  - `c.env`: Cloudflare Worker environment bindings (`env`).
  - `c.ctx`: Cloudflare Worker `ExecutionContext` (`ctx`).
  - `c.exports`: Same-worker loopback exports (`ctx.exports`, e.g. Durable Objects, Workflows, and WorkerEntrypoints declared under `exports` in `cloudflare.config.ts`).
  - `c.params`: Route path parameters.
  - `c.data`: Per-request shared state object populated by middleware.
  - `c.waitUntil(promise)`: Schedules background work on `ctx`.
  - `c.passThroughOnException()`: Tells Cloudflare to pass unhandled exceptions through to the origin (fetch handlers only).
