import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testOr', async () => {
  const d1 = getD1()
  const usersToCreate = [
    { name: 'Or User 1', email: 'or1@example.com' },
    { name: 'Or User 2', email: 'or2@example.com' },
    { name: 'Or User 3', email: 'or3@example.com' },
  ]

  const userIds = await Promise.all(
    usersToCreate.map(async (user) => {
      await d1.insert(User, user)
      expect(user.id).toBeDefined()
      return user.id
    }),
  )
  const [id1, id2, id3] = userIds

  let users = await d1.query(User, {
    where: [[['name', '=', 'Or User 1'], 'OR', ['name', '=', 'Or User 2']]],
  })

  expect(users.find((u) => u.id === id1)).toBeDefined()
  expect(users.find((u) => u.id === id2)).toBeDefined()
  expect(users.find((u) => u.id === id3)).toBeUndefined()
})
