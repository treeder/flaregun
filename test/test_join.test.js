import { test, expect } from 'vitest'
import { setupTestD1, User, Post } from './helper.js'

const getD1 = setupTestD1()

test('testJoin', async () => {
  const d1 = getD1()
  let user = {
    name: 'Join User',
    email: 'join@example.com',
  }
  await d1.insert(User, user)
  expect(user.id).toBeDefined()

  let post = {
    userId: user.id,
    title: 'Join Post',
    content: 'This is a post for testing joins',
  }
  await d1.insert(Post, post)
  expect(post.id).toBeDefined()

  let joined = await d1.query(Post, {
    join: {
      type: 'INNER',
      table: User,
      on: ['userId', '=', 'id'],
    },
  })
  expect(joined).toBeDefined()

  let joinedUser = joined.find((u) => u.user.id === user.id)
  expect(joinedUser).toBeDefined()
  expect(joinedUser.user.name).toBe('Join User')
  expect(joinedUser.post.title).toBe('Join Post')
})
