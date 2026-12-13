import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testBatch', async () => {
  const d1 = getD1()
  let user1 = {
    name: 'Batch User 1',
    email: 'batch1@example.com',
  }
  let user2 = {
    name: 'Batch User 2',
    email: 'batch2@example.com',
  }
  await d1.insert(User, user1)
  await d1.insert(User, user2)

  user1.name = 'Rebatch User 1'
  user2.name = 'Rebatch User 2'
  let updates = [await d1.updatep(User, user1.id, user1), await d1.updatep(User, user2.id, user2)]
  await d1.batch(updates)

  let fetched1 = await d1.get(User, user1.id)
  let fetched2 = await d1.get(User, user2.id)
  expect(fetched1.name).toBe('Rebatch User 1')
  expect(fetched2.name).toBe('Rebatch User 2')
})
