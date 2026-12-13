import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testObjectQuery', async () => {
  const d1 = getD1()
  let user1 = {
    name: 'Object Query User 1',
    email: 'objquery1@example.com',
    data: {
      migratedToUserId: null,
      someValue: 'abc',
    },
  }
  await d1.insert(User, user1)
  expect(user1.id).toBeDefined()

  let user2 = {
    name: 'Object Query User 2',
    email: 'objquery2@example.com',
    data: {
      migratedToUserId: 'user123',
      someValue: 'def',
    },
  }
  await d1.insert(User, user2)
  expect(user2.id).toBeDefined()

  // Test object query with dot notation and null
  let res1 = await d1.query(User, {
    where: { 'data.migratedToUserId': null },
  })
  expect(res1.find((u) => u.id === user1.id)).toBeDefined()
  expect(res1.find((u) => u.id === user2.id)).toBeUndefined()

  // Test object query with dot notation and value
  let res2 = await d1.query(User, {
    where: { 'data.someValue': 'abc' },
  })
  expect(res2.find((u) => u.id === user1.id)).toBeDefined()
  expect(res2.find((u) => u.id === user2.id)).toBeUndefined()

  // Test object query with Date object
  let res3 = await d1.query(User, {
    where: { createdAt: new Date(user1.createdAt) },
  })
  expect(res3.find((u) => u.id === user1.id)).toBeDefined()
})
