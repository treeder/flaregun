import { test, expect } from 'vitest'
import { setupTestD1, User, Post } from './helper.js'

const getD1 = setupTestD1()

test('testJoinWhere', async () => {
  const d1 = getD1()
  let user = {
    name: 'Join User 2',
    email: 'join2@example.com',
  }
  await d1.insert(User, user)
  expect(user.id).toBeDefined()
  let userId = user.id

  let post1 = {
    userId,
    title: 'Wanted Post',
    content: 'This is the post we want',
  }
  await d1.insert(Post, post1)

  let post2 = {
    userId,
    title: 'Unwanted Post',
    content: 'This is the post we do not want',
  }
  await d1.insert(Post, post2)

  // Test join with where filtering for 'Wanted Post'
  let posts = await d1.query(Post, {
    where: [['title', '=', 'Wanted Post']],
    join: {
      type: 'INNER',
      table: User,
      on: ['userId', '=', 'id'],
    },
  })
  expect(posts).toBeDefined()

  let found = posts.find((u) => u.user.id === userId && u.post.title === 'Wanted Post')
  expect(found).toBeDefined()

  let notFound = posts.find((u) => u.user.id === userId && u.post.title === 'Unwanted Post')
  expect(notFound).toBeUndefined()
})
