import { test, expect } from 'vitest'
import { setupTestD1, User, Post } from './helper.js'

const getD1 = setupTestD1()

test('testJoinJson', async () => {
  const d1 = getD1()
  let user = {
    name: 'Join JSON User',
    email: 'joinjson@example.com',
  }
  await d1.insert(User, user)
  expect(user.id).toBeDefined()
  let userId = user.id

  let post1 = {
    userId,
    title: 'Rated Post',
    content: 'This post has a rating',
    data: {
      rating: 5,
      tags: ['a', 'b'],
    },
  }
  await d1.insert(Post, post1)

  let post2 = {
    userId,
    title: 'Unrated Post',
    content: 'This post has a different rating',
    data: {
      rating: 1,
    },
  }
  await d1.insert(Post, post2)

  // Test join with where on JSON field INSIDE JOIN with implicit prefix
  let users = await d1.query(User, {
    join: {
      table: 'posts',
      on: ['users.id', '=', 'posts.userId'],
      where: {
        'data.rating': 5,
      },
    },
  })

  expect(users).toBeDefined()
  let found = users.find((u) => (u.user ? u.user.id : u.id) === userId)
  expect(found).toBeDefined()

  // Negative case
  let users2 = await d1.query(User, {
    join: {
      table: 'posts',
      on: ['users.id', '=', 'posts.userId'],
      where: {
        'data.rating': 999,
      },
    },
  })
  expect(users2).toBeDefined()
  let found2 = users2.find((u) => (u.user ? u.user.id : u.id) === userId)
  expect(found2).toBeUndefined()
})
