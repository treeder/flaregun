import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('test1', async () => {
  const d1 = getD1()
  let user = {
    name: 'John Wick',
    email: 'john@wick.com',
  }
  await d1.insert(User, user)
  expect(user.id).toBeDefined()
  expect(user.name).toBe('John Wick')

  let fetched = await d1.get(User, user.id)
  expect(fetched).toBeDefined()
  expect(fetched.name).toBe(user.name)

  let users = await d1.all(User)
  expect(Array.isArray(users)).toBe(true)
  expect(users.some((u) => u.id === fetched.id)).toBe(true)
})
