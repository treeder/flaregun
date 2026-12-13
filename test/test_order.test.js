import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('test multiple order clauses', async () => {
  const d1 = getD1()
  const timestamp = Date.now()
  const usersToCreate = [
    { name: `OrderUser B_${timestamp}`, email: `order_b1_${timestamp}@example.com`, data: { priority: 2 } },
    { name: `OrderUser A_${timestamp}`, email: `order_a1_${timestamp}@example.com`, data: { priority: 1 } },
    { name: `OrderUser B_${timestamp}`, email: `order_b2_${timestamp}@example.com`, data: { priority: 1 } },
    { name: `OrderUser A_${timestamp}`, email: `order_a2_${timestamp}@example.com`, data: { priority: 2 } },
  ]

  for (const user of usersToCreate) {
    await d1.insert(User, user)
    expect(user.id).toBeDefined()
  }

  // 1. Test multiple order array: name asc, email desc
  let r1 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: [
      ['name', 'asc'],
      ['email', 'desc'],
    ],
  })
  expect(r1.length).toBe(4)
  expect(r1[0].email).toBe(`order_a2_${timestamp}@example.com`)
  expect(r1[1].email).toBe(`order_a1_${timestamp}@example.com`)
  expect(r1[2].email).toBe(`order_b2_${timestamp}@example.com`)
  expect(r1[3].email).toBe(`order_b1_${timestamp}@example.com`)

  // 2. Test single order array (legacy backward compatibility): email desc
  let r2 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: ['email', 'desc'],
  })
  expect(r2.length).toBe(4)
  expect(r2[0].email).toBe(`order_b2_${timestamp}@example.com`)
  expect(r2[1].email).toBe(`order_b1_${timestamp}@example.com`)
  expect(r2[2].email).toBe(`order_a2_${timestamp}@example.com`)
  expect(r2[3].email).toBe(`order_a1_${timestamp}@example.com`)

  // 3. Test object order: { name: 'asc', email: 'asc' }
  let r3 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: { name: 'asc', email: 'asc' },
  })
  expect(r3.length).toBe(4)
  expect(r3[0].email).toBe(`order_a1_${timestamp}@example.com`)
  expect(r3[1].email).toBe(`order_a2_${timestamp}@example.com`)
  expect(r3[2].email).toBe(`order_b1_${timestamp}@example.com`)
  expect(r3[3].email).toBe(`order_b2_${timestamp}@example.com`)

  // 4. Test json path ordering with multiple clauses
  let r4 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: [
      ['data.priority', 'asc'],
      ['name', 'desc'],
    ],
  })
  expect(r4.length).toBe(4)
  expect(r4[0].email).toBe(`order_b2_${timestamp}@example.com`)
  expect(r4[1].email).toBe(`order_a1_${timestamp}@example.com`)
  expect(r4[2].email).toBe(`order_b1_${timestamp}@example.com`)
  expect(r4[3].email).toBe(`order_a2_${timestamp}@example.com`)

  // 5. Test unary + prefix ordering with table qualifier and without
  let r5 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: ['+users.name', 'asc'],
  })
  expect(r5.length).toBe(4)
  expect(r5[0].email).toBe(`order_a1_${timestamp}@example.com`)
  expect(r5[1].email).toBe(`order_a2_${timestamp}@example.com`)

  // 6. Test expression with parentheses
  let r6 = await d1.query(User, {
    where: [['email', 'LIKE', `order_%_${timestamp}@example.com`]],
    order: ['(+users.name)', 'asc'],
  })
  expect(r6.length).toBe(4)
  expect(r6[0].email).toBe(`order_a1_${timestamp}@example.com`)
  expect(r6[1].email).toBe(`order_a2_${timestamp}@example.com`)
})

test('test processCol with unary operators', async () => {
  const { D1 } = await import('../d1.js')
  const d1 = new D1({})

  // Qualified table with unary +
  expect(d1.processCol('+threads.showAt', ['threads'], 'threads')).toBe('+threads.showAt')
  // Unqualified column with unary + and prefix
  expect(d1.processCol('+showAt', ['threads'], 'threads')).toBe('+threads.showAt')
  // Qualified table with unary -
  expect(d1.processCol('-threads.showAt', ['threads'], 'threads')).toBe('-threads.showAt')
  // Parenthesized expression
  expect(d1.processCol('(+threads.showAt)', ['threads'], 'threads')).toBe('(+threads.showAt)')
  // JSON subfield with unary +
  expect(d1.processCol('+data.priority', ['users'], 'users')).toBe("+json_extract(users.data, '$.priority')")

  // Reject SQL injection in column names, JSON paths, operators, and directions
  expect(() => d1.processCol("name = 'x' OR 1=1 --", ['users'], 'users')).toThrow(/Invalid column name/)
  expect(() => d1.processCol('(1=1) OR id', ['users'], 'users')).toThrow(/Invalid column name/)
  expect(() => d1.processCol("data.foo') OR 1=1 --", ['users'], 'users')).toThrow(/Invalid column name/)
  expect(() => d1.singleW(['name', '= 1 OR 1=', 'x'], ['users'], 'users')).toThrow(/Invalid SQL operator/)
  expect(() => d1.validateOrderDir('ASC; DROP TABLE users')).toThrow(/Invalid ORDER BY direction/)
  expect(() => d1.prepStmt('users', { order: 'CASE WHEN 1=1 THEN name ELSE email END' })).toThrow(
    /Invalid column name|Invalid ORDER BY/,
  )
  await expect(d1._updatep('users', '1', { 'name = 1, id': '2' })).rejects.toThrow(/Field must be alphanumeric/)
  expect(JSON.stringify({ n: 42n })).toBe('{"n":"42"}')

  // Verify d1.all and d1.query alias
  let preparedSql = null
  const mockD1 = new D1({
    prepare(sql) {
      preparedSql = sql
      return {
        bind() {
          return {
            async all() {
              return { results: [{ id: '1', name: 'Alice' }] }
            },
          }
        },
      }
    },
  })
  const allRows = await mockD1.all('users', { where: { name: 'Alice' } })
  expect(allRows).toEqual([{ id: '1', name: 'Alice' }])
  expect(preparedSql).toBe('SELECT * FROM users WHERE name = ?')
  const queryRows = await mockD1.query('users', { where: { name: 'Alice' } })
  expect(queryRows).toEqual(allRows)
})
