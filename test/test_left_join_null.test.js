import { test, expect } from 'vitest'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testLeftJoinNull', async () => {
  const d1 = getD1()
  let user = {
    name: 'Left Join User ' + Date.now(),
    email: 'leftjoin' + Date.now() + '@example.com',
  }
  await d1.insert(User, user)
  expect(user.id).toBeDefined()

  let queryPayload = {
    where: { id: user.id },
    join: {
      type: 'LEFT',
      table: {
        name: 'post', // will become 'posts'
        properties: {
          id: {},
          userId: {},
          title: {},
          content: {},
          createdAt: {},
          updatedAt: {},
        },
      },
      on: ['users.id', '=', 'posts.userId'],
    },
  }

  let users = await d1.query(User, queryPayload)
  expect(users).toBeDefined()
  expect(users.length).toBe(1)

  let resultUser = users[0]
  expect(resultUser.post).toBeNull()
})
