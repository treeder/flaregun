import { parseModel } from 'models'
import { nanoid } from 'nanoid'
import { DEFAULT_RETRIES, isRetryableD1Error, normalizeRetryOptions, withRetry } from './retry.js'

// This prevents TypeError: Do not know how to serialize a BigInt
// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt#use_within_json
BigInt.prototype.toJSON = function () {
  return this.toString()
}

const ALLOWED_OPS = new Set([
  '=',
  '==',
  '!=',
  '<>',
  '<',
  '<=',
  '>',
  '>=',
  'like',
  'not like',
  'glob',
  'not glob',
  'regexp',
  'not regexp',
  'match',
  'not match',
  'in',
  'not in',
  'is',
  'is not',
  'is null',
  'is not null',
])

export class D1 {
  /**
   * Pass in a sqlite or D1 instance,
   *
   * ```js
   * let d1 = new D1(env.D1)
   * ```
   *
   * @param {*} db a cloudflare d1 binding (ie: env.D1)
   * @param {object} [options]
   * @param {number} [options.retries=3] number of retries on transient D1 errors (default: 3)
   * @param {number} [options.baseDelayMs=15] base backoff delay in ms
   * @param {number} [options.maxDelayMs=1000] maximum backoff delay in ms
   * @param {number} [options.maxElapsedMs=0] optional total retry time budget in ms
   * @param {(err: any, attempt: number) => boolean} [options.shouldRetry] custom retry predicate
   * @param {boolean} [options.debug=false] log queries and retry attempts
   */
  constructor(db, options = {}) {
    this.db = db
    this.retryOptions = normalizeRetryOptions(options, {
      retries: DEFAULT_RETRIES,
      shouldRetry: isRetryableD1Error,
    })
    this.debug = this.retryOptions.debug
  }

  prepare(s) {
    return this.db.prepare(s)
  }

  async retry(fn) {
    if (this.retryOptions.retries <= 0) {
      return await fn()
    }
    return await withRetry(fn, {
      ...this.retryOptions,
      debug: this.debug,
      shouldRetry: (err, attempt) => this.shouldRetry(err, attempt),
      label: 'D1 operation',
    })
  }

  shouldRetry(err, attempt) {
    if (attempt > this.retryOptions.retries || !err) return false
    const predicate = this.retryOptions.shouldRetry || isRetryableD1Error
    return predicate(err, attempt)
  }

  /**
   * Get the table name for a class or string.
   * @param {String|class} clzOrName
   * @returns
   */
  tableName(clzOrName) {
    if (typeof clzOrName == 'string') {
      return clzOrName
    }
    return clzOrName.table || toTableName(clzOrName.name)
  }

  /**
   * Get a single record by id.
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} id
   * @param {*} q
   * @returns
   */
  async get(table, id, q = {}) {
    if (!id) throw new Error('get needs an id')
    if (typeof table != 'string') {
      q.model = table
    }
    let r = await this.retry(async () => {
      return await this.db
        .prepare(`SELECT * FROM ${this.tableName(table)} where id = ?`)
        .bind(id)
        .first()
    })
    parseModel(r, q.model, { parseJSON: true })
    return r
  }

  /**
   * Delete a single record by id.
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} id
   * @returns
   */
  async delete(table, id) {
    return await this.retry(async () => {
      return await this.db
        .prepare(`DELETE FROM ${this.tableName(table)} where id = ?`)
        .bind(id)
        .run()
    })
  }

  /**
   * Retrieve all matching records. See README for example.
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} q
   * @returns
   */
  async all(table, q = {}) {
    if (typeof table != 'string') {
      q.model = table
    }
    let r = await this.retry(async () => {
      let st = this.prepStmt(table, q)
      return await st.all()
    })
    // console.log("ALL:", r)
    this.parseResults(table, q, r.results)
    return r.results
  }

  /**
   * Query for data (alias for `all`). See README for example.
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} q
   * @returns
   */
  async query(table, q = {}) {
    return this.all(table, q)
  }

  async count(table, q = {}) {
    if (typeof table != 'string') {
      q.model = table
    }
    delete q.offset
    let col = 'count(*)'
    q.columns = [col]
    let r = await this.retry(async () => {
      let st = this.prepStmt(table, q)
      return await st.first()
    })
    console.log('COUNT:', r)
    return r[col]
  }

  async first(table, q = {}) {
    if (typeof table != 'string') {
      q.model = table
    }
    q.limit = 1
    let r = await this.retry(async () => {
      let st = this.prepStmt(table, q)
      return await st.first()
    })
    // console.log("FIRST:", r)
    if (r) {
      this.parseResults(table, q, [r])
    }
    return r
  }

  normalizeJoin(j) {
    if (!j) return null
    if (typeof j === 'function' || (typeof j === 'object' && j.properties && !j.on)) {
      return { table: j, model: j }
    }
    if (typeof j === 'object') {
      let copy = { ...j }
      if (!copy.table && copy.model) {
        copy.table = copy.model
      }
      return copy
    }
    return j
  }

  inferOnClause(mainTableOrModel, j) {
    let mainModel = typeof mainTableOrModel !== 'string' && mainTableOrModel?.properties ? mainTableOrModel : null
    let joinModel = j.model || (typeof j.table !== 'string' && j.table?.properties ? j.table : null)
    let mainTable = this.tableName(mainTableOrModel)
    let joinTable = this.tableName(j.table)

    if (mainModel && joinModel) {
      let mainPk = Object.keys(mainModel.properties).find((k) => mainModel.properties[k].primaryKey) || 'id'
      let joinPk = Object.keys(joinModel.properties).find((k) => joinModel.properties[k].primaryKey) || 'id'

      // Check if joinModel has a reference to mainModel
      let mainName = mainModel.name ? toCamelCase(mainModel.name) : singular(mainTable)
      let candidateFksJoin = [
        `${mainName}Id`,
        `${singular(mainTable)}Id`,
        `${singular(mainTable)}_id`,
        `${mainName}_id`,
      ]
      for (let fk of candidateFksJoin) {
        if (joinModel.properties[fk]) {
          return `${joinTable}.${fk} = ${mainTable}.${mainPk}`
        }
      }

      // Check if mainModel has a reference to joinModel
      let joinName = joinModel.name ? toCamelCase(joinModel.name) : singular(joinTable)
      let candidateFksMain = [
        `${joinName}Id`,
        `${singular(joinTable)}Id`,
        `${singular(joinTable)}_id`,
        `${joinName}_id`,
      ]
      for (let fk of candidateFksMain) {
        if (mainModel.properties[fk]) {
          return `${mainTable}.${fk} = ${joinTable}.${joinPk}`
        }
      }
    }

    throw new Error(`Cannot infer ON clause for join on '${joinTable}'. Please specify 'on' condition.`)
  }

  parseResults(table, q, results) {
    if (!results || results.length === 0) return
    if (!q.model && !q.join) return

    if (q.join && !q.columns) {
      const modelMap = new Map()

      let mainModel = q.model || (typeof table !== 'string' && table?.properties ? table : null)
      let mainAlias = mainModel
        ? mainModel.name
          ? toCamelCase(mainModel.name)
          : toCamelCase(singular(this.tableName(table)))
        : null
      if (mainModel && mainAlias) {
        modelMap.set(mainAlias, mainModel)
      }

      let joins = []
      if (Array.isArray(q.join)) {
        joins = q.join.map((j) => this.normalizeJoin(j)).filter(Boolean)
      } else if (typeof q.join === 'object' || typeof q.join === 'function') {
        let norm = this.normalizeJoin(q.join)
        if (norm) joins = [norm]
      }

      for (let j of joins) {
        if (!j) continue
        let joinModel = j.model || (typeof j.table !== 'string' && j.table?.properties ? j.table : null)
        if (joinModel) {
          let alias =
            j.as ||
            j.alias ||
            (joinModel.name ? toCamelCase(joinModel.name) : toCamelCase(singular(this.tableName(j.table))))
          modelMap.set(alias, joinModel)
        }
      }

      for (let r2 of results) {
        for (let k in r2) {
          let val = r2[k]
          if (val === null || val === undefined) {
            continue
          }
          if (typeof val === 'string' && (val.startsWith('{') || val.startsWith('['))) {
            try {
              val = JSON.parse(val)
              r2[k] = val
            } catch (e) {
              // ignore
            }
          }
          if (typeof r2[k] === 'object' && r2[k] !== null) {
            let model = modelMap.get(k)
            let items = Array.isArray(r2[k]) ? r2[k] : [r2[k]]
            for (let item of items) {
              if (typeof item !== 'object' || item === null) continue
              if (model) {
                try {
                  parseModel(item, model, { parseJSON: true })
                } catch (e) {
                  // ignore
                }
              }
              if (typeof item.data === 'string' && (item.data.startsWith('{') || item.data.startsWith('['))) {
                try {
                  item.data = JSON.parse(item.data)
                } catch (e) {
                  // ignore
                }
              }
            }
          }
        }
      }
    } else {
      for (let r2 of results) {
        if (q.model) {
          try {
            parseModel(r2, q.model, { parseJSON: true })
          } catch (e) {
            // ignore
          }
        }
        if (typeof r2.data === 'string' && (r2.data.startsWith('{') || r2.data.startsWith('['))) {
          try {
            r2.data = JSON.parse(r2.data)
          } catch (e) {
            // ignore
          }
        }
      }
    }
  }

  prepStmt(table, q = {}) {
    // console.log("stmt", q)
    let mainTableName = this.tableName(table)
    let knownTables = [mainTableName]
    let joins = []

    if (q.join) {
      if (Array.isArray(q.join)) {
        joins = q.join.map((j) => this.normalizeJoin(j)).filter(Boolean)
      } else if (typeof q.join === 'object' || typeof q.join === 'function') {
        let norm = this.normalizeJoin(q.join)
        if (norm) joins = [norm]
      } else if (typeof q.join === 'string') {
        // string join, ignore for object processing
      }

      for (const j of joins) {
        if (j.table) {
          knownTables.push(this.tableName(j.table))
        }
      }
    }

    let mainModel = q.model || (typeof table !== 'string' && table?.properties ? table : null)
    let cols = '*'
    if (q.columns) {
      cols = q.columns.join(', ')
    } else if (q.join) {
      // if columns are not specified, and we have a join, let's do the json_object trick
      let newCols = []
      if (mainModel && mainModel.properties) {
        let mainAlias = mainModel.name ? toCamelCase(mainModel.name) : toCamelCase(singular(mainTableName))
        newCols.push(this.jsonObjectCol(mainModel, mainAlias))
      }

      for (const j of joins) {
        let model = j.model || (typeof j.table !== 'string' && j.table?.properties ? j.table : null)
        if (model) {
          let alias =
            j.as || j.alias || (model.name ? toCamelCase(model.name) : toCamelCase(singular(this.tableName(j.table))))
          newCols.push(this.jsonObjectCol(model, alias))
        }
      }
      if (newCols.length > 0) {
        cols = newCols.join(', ')
      }
    }

    let s = 'SELECT ' + cols + ' FROM ' + mainTableName
    if (q.join) {
      if (joins.length > 0) {
        for (const j of joins) {
          let onClause = j.on
          if (Array.isArray(j.on)) {
            let left = this.processCol(j.on[0], knownTables, mainTableName)
            let op = j.on[1]
            let right = this.processCol(j.on[2], knownTables, this.tableName(j.table))
            onClause = `${left} ${op} ${right}`
          } else if (!onClause) {
            onClause = this.inferOnClause(mainModel || table, j)
          }
          s += ` ${j.type || 'INNER'} JOIN ${this.tableName(j.table)} ON ${onClause}`
        }
      } else if (typeof q.join === 'string') {
        s += ' ' + q.join
      }
    }

    let w = []
    let binds = []

    // Process join wheres
    for (const j of joins) {
      if (j.where && j.table) {
        this.addWhere(j.where, w, binds, knownTables, this.tableName(j.table))
      }
    }

    // Process main where
    if (q.where) {
      let prefix = q.join ? mainTableName : null
      this.addWhere(q.where, w, binds, knownTables, prefix)
    }

    if (w.length > 0) s += ' WHERE ' + w.join(' ')

    if (q.order) {
      let prefix = q.join ? mainTableName : null
      let orderClauses = []

      if (typeof q.order === 'string') {
        const parts = q.order
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
        for (const part of parts) {
          const match = part.match(/^(\S+?)(?:\s+(.*))?$/)
          if (!match) {
            throw new Error(`Invalid ORDER BY clause: ${q.order}`)
          }
          const o = this.processCol(match[1], knownTables, prefix)
          const dir = this.validateOrderDir(match[2])
          orderClauses.push(`${o}${dir}`)
        }
      } else if (Array.isArray(q.order)) {
        if (q.order.length > 0) {
          if (Array.isArray(q.order[0])) {
            for (const item of q.order) {
              if (Array.isArray(item) && item.length > 0) {
                let o = this.processCol(item[0], knownTables, prefix)
                let dir = this.validateOrderDir(item[1])
                orderClauses.push(`${o}${dir}`)
              } else if (typeof item === 'string') {
                orderClauses.push(this.processCol(item, knownTables, prefix))
              }
            }
          } else {
            let o = this.processCol(q.order[0], knownTables, prefix)
            let dir = this.validateOrderDir(q.order[1])
            orderClauses.push(`${o}${dir}`)
          }
        }
      } else if (typeof q.order === 'object') {
        for (const [col, dir] of Object.entries(q.order)) {
          let o = this.processCol(col, knownTables, prefix)
          let d = this.validateOrderDir(dir)
          orderClauses.push(`${o}${d}`)
        }
      }

      if (orderClauses.length > 0) {
        s += ' ORDER BY ' + orderClauses.join(', ')
      }
    }
    if (q.limit) {
      const limit = Number(q.limit)
      if (!Number.isInteger(limit) || limit < 0) {
        throw new Error(`Invalid LIMIT value: ${q.limit}`)
      }
      s += ' LIMIT ' + limit
    }
    if (q.offset) {
      const offset = Number(q.offset)
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error(`Invalid OFFSET value: ${q.offset}`)
      }
      s += ' OFFSET ' + offset
    }
    if (this.debug) console.log('SQL:', s, binds)
    let st = this.db.prepare(s).bind(...binds)
    return st
  }

  validateOrderDir(dir) {
    if (!dir) return ''
    const trimmed = String(dir).trim()
    if (!/^(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?$/i.test(trimmed)) {
      throw new Error(`Invalid ORDER BY direction: ${dir}`)
    }
    return ` ${trimmed}`
  }

  addWhere(whereClause, w, binds, knownTables, prefix) {
    if (Array.isArray(whereClause)) {
      if (whereClause.length > 0) {
        let i = 0
        for (const q2 of whereClause) {
          // console.log("Q2:", q2)

          if (w.length > 0) w.push(' AND')

          if (q2[1].toLowerCase() == 'or') {
            let w1 = this.singleW(q2[0], knownTables, prefix)
            let w2 = this.singleW(q2[2], knownTables, prefix)
            w.push(`(${w1.w.join(' ')} OR ${w2.w.join(' ')})`)
            binds.push(...w1.binds, ...w2.binds)
          } else {
            let w1 = this.singleW(q2, knownTables, prefix)
            w.push(w1.w.join(' '))
            binds.push(...w1.binds)
          }
          i++
        }
      }
    } else if (typeof whereClause === 'object') {
      // if where is an object, then exact match
      let i = 0
      for (const q2 in whereClause) {
        // console.log("Q2:", q2)
        if (w.length > 0) w.push(' AND')
        let k = this.processCol(q2, knownTables, prefix)
        let v = whereClause[q2]
        if (v === null) {
          w.push(`${k} IS NULL`)
        } else {
          w.push(`${k} = ?`)
          binds.push(this.toValue(v))
        }
        i++
      }
    } else {
      throw new Error("Unknown type for 'where', must be an array or object")
    }
  }

  processCol(col, knownTables = [], prefix = null) {
    if (typeof col !== 'string') return col
    let q0 = col

    // Preserve leading unary operators (e.g. '+threads.showAt' or '-threads.score')
    let unary = ''
    if ((q0.startsWith('+') || q0.startsWith('-')) && q0.length > 1) {
      unary = q0[0]
      q0 = q0.slice(1)
    }

    let checkCol = q0
    if (checkCol.startsWith('(') && checkCol.endsWith(')')) {
      checkCol = checkCol.slice(1, -1).trim()
    }
    if ((checkCol.startsWith('+') || checkCol.startsWith('-')) && checkCol.length > 1) {
      checkCol = checkCol.slice(1)
    }

    const isExplicitJsonExtract = /^json_extract\(\s*[a-zA-Z0-9_.]+\s*,\s*'\$\.[a-zA-Z0-9_.]+'\s*\)$/i.test(checkCol)
    if (!isExplicitJsonExtract && !/^[a-zA-Z0-9_.]+$/.test(checkCol)) {
      throw new Error(`Invalid column name: ${col}`)
    }

    // Auto prefix
    if (prefix && !(q0.includes('$') || q0.includes('('))) {
      if (!q0.includes('.')) {
        q0 = prefix + '.' + q0
      } else {
        let split = q0.split('.')
        // if it has a dot, we only prefix if the first part is NOT a known table
        // this allows us to use implicit prefixes for join wheres even with dot notation
        if (!knownTables.includes(split[0])) {
          q0 = prefix + '.' + q0
        }
      }
    }

    if (q0.includes('.') && !(q0.includes('$') || q0.includes('('))) {
      let split = q0.split('.')
      // Check if it's a known table
      if (knownTables.includes(split[0])) {
        // It's a table column, keep as is unless it has dot notation for json
        if (split.length > 2) {
          q0 = `json_extract(${split[0]}.${split[1]}, '$.${split.slice(2).join('.')}')`
        }
      } else {
        // then it's a path into a json object. We reject $ and ( so it's not already an explicity json function
        q0 = `json_extract(${split[0]}, '$.${split.slice(1).join('.')}')`
      }
    }
    return unary + q0
  }

  singleW(q2, knownTables = [], prefix = null) {
    let w = []
    let binds = []
    let q0 = this.processCol(q2[0], knownTables, prefix)
    let op = q2[1]?.toLowerCase()?.trim()
    if (!op || !ALLOWED_OPS.has(op)) {
      throw new Error(`Invalid SQL operator: ${q2[1]}`)
    }
    let val = q2[2]

    if (op === 'is null' || ((op === '=' || op === '==' || op === 'is') && val === null)) {
      w.push(` ${q0} IS NULL`)
    } else if (op === 'is not null' || ((op === '!=' || op === '<>' || op === 'is not') && val === null)) {
      w.push(` ${q0} IS NOT NULL`)
    } else if (op === 'in' || op === 'not in') {
      if (!Array.isArray(val) || val.length === 0) {
        throw new Error(`Operator '${op}' requires a non-empty array`)
      }
      w.push(` ${q0} ${op.toUpperCase()} (${val.map(() => '?').join(',')})`)
      binds.push(...this.toValues(val))
    } else {
      w.push(` ${q0} ${q2[1]} ?`)
      binds.push(this.toValue(val))
    }
    return { w, binds }
  }

  async _insertp(table, obj, opts = {}) {
    if (typeof table != 'string') {
      opts.model = table
    }
    let ob = null
    let fields = []
    let values = []
    if (obj instanceof Object && !Array.isArray(obj)) {
      ob = obj
      values = []
      let f2 = []
      for (const f in obj) {
        f2.push(f)
        values.push(obj[f])
      }
      fields = f2
    } else {
      // deprecated
      fields = obj
      values = opts
      ob = {}
      opts = {}
    }
    let id
    if (!fields.includes('id')) {
      id = nanoid()
      fields.push('id')
      values.push(id)
      ob.id = id
    } else {
      id = values[fields.indexOf('id')]
      if (!id) {
        id = nanoid()
        values[fields.indexOf('id')] = id
        ob.id = id
      }
    }
    let now = new Date()
    if (!fields.includes('createdAt')) {
      fields.push('createdAt')
      values.push(now)
      ob.createdAt = now
    }
    if (!fields.includes('updatedAt')) {
      fields.push('updatedAt')
      values.push(now)
      ob.updatedAt = now
    }
    for (let f of fields) {
      if (!/^[a-zA-Z0-9_]+$/.test(f)) {
        throw new Error('Field must be alphanumeric')
      }
    }
    let s = `INSERT INTO ${this.tableName(table)} (${fields.join(', ')}) VALUES (${fields.map((f) => '?').join(',')})`
    if (this.debug) console.log('SQL:', s, values)
    return { id: id, stmt: this.db.prepare(s).bind(...this.toValues(values)), object: ob }
  }

  /**
   * Prepare insert a new record.
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} obj the object to store.
   * @param {*} opts
   * @returns
   */
  async insertp(table, obj, opts = {}) {
    let r = await this._insertp(table, obj, opts)
    return r.stmt
  }

  /**
   * Insert a new record.
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} obj the object to store.
   * @param {*} opts
   * @returns
   */
  async insert(table, obj, opts = {}) {
    let { id, stmt: st, object: ob } = await this._insertp(table, obj, opts)
    let r = await this.retry(async () => {
      return await st.run()
    })
    return { id: id, response: r, object: ob }
  }

  async _updatep(table, id, obj, opts = {}) {
    if (typeof table != 'string') {
      opts.model = table
    }
    let ob = null
    let fields = []
    let values = []
    if (obj instanceof Object && !Array.isArray(obj)) {
      ob = obj
      values = []
      let f2 = []
      for (const f in obj) {
        if (f == 'id') continue
        if (f == 'createdAt') continue // skip, already set on create
        if (f == 'updatedAt') continue // skip, we'll set below
        f2.push(f)
        values.push(obj[f])
      }
      fields = f2
    } else {
      fields = obj
      values = opts
      ob = {}
      opts = {}
    }
    opts.isUpdate = true
    let now = new Date()
    fields.push('updatedAt')
    values.push(now)
    ob.updatedAt = now
    for (let f of fields) {
      if (!/^[a-zA-Z0-9_]+$/.test(f)) {
        throw new Error('Field must be alphanumeric')
      }
    }
    let fieldsAndValues = this.toFields(fields, values, opts)
    values = fieldsAndValues.values
    let s = `UPDATE ${this.tableName(table)} SET ${fieldsAndValues.fieldString} WHERE id = ?`
    let vs = this.toValues(values)
    vs.push(id)
    if (this.debug) console.log('SQL:', s, vs)
    return { id: id, stmt: this.db.prepare(s).bind(...vs), object: ob }
  }

  /**
   * Prepare update an existing record.
   *
   * This will merge all data according to [rfc7396](https://datatracker.ietf.org/doc/html/rfc7396)
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} id
   * @param {*} obj
   * @param {*} opts
   * @returns
   */
  async updatep(table, id, obj, opts = {}) {
    let r = await this._updatep(table, id, obj, opts)
    return r.stmt
  }

  /**
   * Update an existing record.
   *
   * This will merge all data according to [rfc7396](https://datatracker.ietf.org/doc/html/rfc7396)
   *
   * @param {Function|Object|string} table Model class (preferred) or string table name.
   * @param {*} id
   * @param {*} obj
   * @param {*} opts
   * @returns
   */
  async update(table, id, obj, opts = {}) {
    let { id: _id, stmt: st, object: ob } = await this._updatep(table, id, obj, opts)
    let r = await this.retry(async () => {
      return await st.run()
    })
    return { id: id, response: r, object: ob }
  }

  async batch(sts) {
    let r = await this.retry(async () => {
      return await this.db.batch(sts)
    })
    return { response: r }
  }

  toValues(values) {
    return values.map((v) => {
      return this.toValue(v)
    })
  }

  toValue(v) {
    // console.log("type of v:", f, typeof v)
    if (v == null) return null
    if (v instanceof Date) return v.toISOString()
    let t = typeof v
    if (t == 'undefined') return null
    if (t == 'boolean') return v ? 1 : 0
    if (t === 'bigint') return v.toString()
    if (t == 'object') {
      if (typeof v.toJSON === 'function') {
        const jsonVal = v.toJSON()
        if (jsonVal == null || typeof jsonVal !== 'object') {
          return this.toValue(jsonVal)
        }
      }
      return JSON.stringify(v)
    }
    return v
  }

  /**
   * Only if it's a basic object, not a date or anything else
   * @param {*} v
   * @returns
   */
  isObject(v) {
    if (v == null) return false
    if (v instanceof Date) return false
    if (typeof v == 'undefined') return false
    if (typeof v == 'boolean') return false
    if (typeof v == 'number') return false
    if (typeof v == 'bigint') return false
    if (typeof v !== 'object' || Array.isArray(v)) return false
    if (typeof v.toJSON === 'function') {
      const jsonVal = v.toJSON()
      if (jsonVal == null || typeof jsonVal !== 'object' || Array.isArray(jsonVal)) return false
    }
    return true
  }

  toFields(fields, values, opts) {
    // replacing: let s = `UPDATE ${table} SET ${fields.map(f => f + ' = ?').join(',')} WHERE id = ?`
    let r = ''
    let values2 = []
    for (let i = 0; i < fields.length; i++) {
      let f = fields[i]
      if (i > 0) r += ', '
      let vw = this.valueWrap(f, values[i], opts)
      r += f + ' = ' + vw.str
      for (let j = 0; j < vw.numValues; j++) {
        values2.push(values[i])
      }
      // if (vw.numValues > 1) {
      //   values.splice(i, 0, ...values.splice(i + 1, vw.numValues - 1))
      // }
    }
    return { fieldString: r, values: values2 }
  }

  valueWrap(f, v, opts) {
    if (opts.isUpdate && this.isObject(v)) {
      // console.log("isObject:", v)
      // then we'll do JSON patch here
      // stringifying so we don't need to have to bind values
      return { str: `json_patch(COALESCE(${f}, '{}'), ?)`, numValues: 1 }
    }
    return { str: '?', numValues: 1 }
  }

  jsonObjectCol(model, aliasOverride) {
    let tableName = this.tableName(model)
    // alias?
    let alias = aliasOverride || (model.name ? toCamelCase(model.name) : toCamelCase(singular(tableName)))
    let fields = Object.keys(model.properties)
    let args = fields.map((f) => `'${f}', ${tableName}.${f}`).join(', ')
    // we need to check if the record exists, if not, return null
    // we do this by checking if the primary key is null
    // Use the primary key defined in the model, or default to 'id'
    const pk = Object.keys(model.properties).find((key) => model.properties[key].primaryKey) || 'id'
    return `CASE WHEN ${tableName}.${pk} IS NULL THEN NULL ELSE json_object(${args}) END as "${alias}"`
  }
}

// this is copied from migrations, should share these. Probably in this library and have migrations use this.
export function toTableName(str) {
  return pluralize(toCamelCase(str))
}

export function toCamelCase(str) {
  if (!str || typeof str !== 'string') return ''
  return str.charAt(0).toLowerCase() + str.slice(1)
}

export function pluralize(str) {
  if (!str || typeof str !== 'string') return ''
  if (str.endsWith('y') && !/[aeiou]y$/i.test(str)) {
    return str.slice(0, -1) + 'ies'
  }
  if (str.endsWith('s')) {
    return str + 'es'
  }
  return str + 's'
}

export function singular(str) {
  if (!str || typeof str !== 'string') return ''
  if (str.endsWith('ies')) {
    return str.slice(0, -3) + 'y'
  }
  if (str.endsWith('sses')) {
    return str.slice(0, -2)
  }
  if (str.endsWith('ss')) {
    return str
  }
  if (str.endsWith('s')) {
    return str.slice(0, -1)
  }
  return str
}
