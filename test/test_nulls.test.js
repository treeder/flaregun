import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testNulls', async () => {
  const d1 = getD1()
  // Create a user with age = null (default)
  let user1 = {
    name: 'Null Age User',
    email: 'nullage@example.com',
    age: null,
  }
  await d1.insert(User, user1)
  expect(user1.id).toBeDefined()

  // Create a user with age = 25
  let user2 = {
    name: 'Age 25 User',
    email: 'age25@example.com',
    age: 25,
  }
  await d1.insert(User, user2)
  expect(user2.id).toBeDefined()

  // Test IS NULL
  let res1 = await d1.query(User, {
    where: [['age', 'is null']],
  })
  expect(res1.find((u) => u.id === user1.id)).toBeDefined()
  expect(res1.find((u) => u.id === user2.id)).toBeUndefined()

  // Test IS NOT NULL
  let res2 = await d1.query(User, {
    where: [['age', 'is not null']],
  })
  expect(res2.find((u) => u.id === user1.id)).toBeUndefined()
  expect(res2.find((u) => u.id === user2.id)).toBeDefined()

  // Test ['age', '=', null]
  let res3 = await d1.query(User, {
    where: [['age', '=', null]],
  })
  expect(res3.find((u) => u.id === user1.id)).toBeDefined()
  expect(res3.find((u) => u.id === user2.id)).toBeUndefined()

  // Test ['age', '!=', null]
  let res4 = await d1.query(User, {
    where: [['age', '!=', null]],
  })
  expect(res4.find((u) => u.id === user1.id)).toBeUndefined()
  expect(res4.find((u) => u.id === user2.id)).toBeDefined()

  // Test ['age', 'is', null]
  let res5 = await d1.query(User, {
    where: [['age', 'is', null]],
  })
  expect(res5.find((u) => u.id === user1.id)).toBeDefined()
  expect(res5.find((u) => u.id === user2.id)).toBeUndefined()

  // Test in OR condition: [['age', '=', null], 'or', ['age', '=', 25]]
  let res6 = await d1.query(User, {
    where: [[['age', '=', null], 'or', ['age', '=', 25]]],
  })
  expect(res6.find((u) => u.id === user1.id)).toBeDefined()
  expect(res6.find((u) => u.id === user2.id)).toBeDefined()
})
