import { describe, it, expect } from 'vitest'
import { D1 } from '../d1.js'

class FakeBig {
  constructor(val) {
    this.val = String(val)
  }
  toString() {
    return this.val
  }
  toJSON() {
    return this.val
  }
}

describe('D1 value serialization for objects with primitive toJSON()', () => {
  it('treats Big-like objects and URLs as primitives instead of JSON objects', () => {
    const d1 = new D1({})
    const amount = new FakeBig('5.00')
    const url = new URL('https://example.com/test')

    expect(d1.isObject(amount)).toBe(false)
    expect(d1.toValue(amount)).toBe('5.00')

    expect(d1.isObject(url)).toBe(false)
    expect(d1.toValue(url)).toBe('https://example.com/test')

    expect(d1.isObject({ toJSON: () => null })).toBe(false)
    expect(d1.toValue({ toJSON: () => null })).toBeNull()

    expect(d1.isObject({ toJSON: () => true })).toBe(false)
    expect(d1.toValue({ toJSON: () => true })).toBe(1)

    expect(d1.isObject({ toJSON: () => 42 })).toBe(false)
    expect(d1.toValue({ toJSON: () => 42 })).toBe(42)

    expect(d1.isObject({ toJSON: () => 42n })).toBe(false)
    expect(d1.toValue({ toJSON: () => 42n })).toBe('42')
  })

  it('still treats plain objects and objects whose toJSON() returns an object as JSON objects', () => {
    const d1 = new D1({})
    const plain = { a: 1, amount: new FakeBig('5.00') }
    const nullProto = Object.assign(Object.create(null), { a: 1 })
    const customObj = { toJSON: () => ({ x: 1 }) }
    const customArr = { toJSON: () => ['a', 'b'] }
    const nonFnProp = { toJSON: 'not-a-function' }

    expect(d1.isObject(plain)).toBe(true)
    expect(d1.toValue(plain)).toBe('{"a":1,"amount":"5.00"}')

    expect(d1.isObject(nullProto)).toBe(true)
    expect(d1.toValue(nullProto)).toBe('{"a":1}')

    expect(d1.isObject(customObj)).toBe(true)
    expect(d1.toValue(customObj)).toBe('{"x":1}')

    expect(d1.isObject(customArr)).toBe(false)
    expect(d1.toValue(customArr)).toBe('["a","b"]')

    expect(d1.isObject(nonFnProp)).toBe(true)
    expect(d1.toValue(nonFnProp)).toBe('{"toJSON":"not-a-function"}')
  })

  it('binds plain primitive values without json_patch on update, insert, and where', async () => {
    const queries = []
    const mockDb = {
      prepare: (sql) => ({
        bind: (...args) => {
          queries.push({ sql, args })
          return {
            run: async () => ({ success: true }),
            first: async () => null,
          }
        },
      }),
    }
    const d1 = new D1(mockDb)
    const amount = new FakeBig('10.50')

    await d1.insert('payments', { id: 'p1', amount, data: { amount } })
    expect(queries[0].sql).toContain('INSERT INTO payments')
    expect(queries[0].args[1]).toBe('10.50')
    expect(queries[0].args[2]).toBe('{"amount":"10.50"}')

    await d1.update('payments', 'p1', { amount, data: { amount } })
    expect(queries[1].sql).toContain('amount = ?')
    expect(queries[1].sql).not.toContain('json_patch(COALESCE(amount')
    expect(queries[1].sql).toContain("data = json_patch(COALESCE(data, '{}'), ?)")
    expect(queries[1].args[0]).toBe('10.50')
    expect(queries[1].args[1]).toBe('{"amount":"10.50"}')

    await d1.first('payments', { where: { amount } })
    expect(queries[2].sql).toContain('WHERE amount = ?')
    expect(queries[2].args).toEqual(['10.50'])
  })
})
