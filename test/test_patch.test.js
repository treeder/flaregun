import { test, expect } from 'vitest'
import { nanoid } from 'nanoid'
import { setupTestD1, User } from './helper.js'

const getD1 = setupTestD1()

test('testPatch', async () => {
  const d1 = getD1()
  let user = {
    name: 'Patch User ' + nanoid(),
    email: 'patch@user.com' + nanoid(),
    data: {
      foo: 'bar',
      nested: {
        a: 1,
        b: 2,
      },
    },
  }

  // Create user
  await d1.insert(User, user)
  expect(user.id).toBeDefined()
  let userId = user.id

  // Patch user with partial data
  await d1.update(User, userId, {
    data: {
      foo: 'updated',
      baz: 'qux',
      nested: {
        a: 3,
      },
    },
  })

  let updatedUser = await d1.get(User, userId)
  expect(updatedUser.data.foo).toBe('updated')
  expect(updatedUser.data.baz).toBe('qux')
  expect(updatedUser.data.nested.a).toBe(3)
  expect(updatedUser.data.nested.b).toBe(2)

  // Delete a nested key via RFC 7396 null merge patch
  await d1.update(User, userId, {
    data: {
      baz: null,
    },
  })
  updatedUser = await d1.get(User, userId)
  expect(updatedUser.data.baz).toBeUndefined()

  // Updating a top-level column preserves existing data JSON
  let user2 = {
    name: 'Patch User ' + nanoid(),
    email: 'patch@user.com' + nanoid(),
    data: {
      foo: 'bar',
    },
  }
  await d1.insert(User, user2)
  expect(user2.id).toBeDefined()

  const newName = 'Patch User Patched ' + nanoid()
  await d1.update(User, user2.id, { name: newName })

  updatedUser = await d1.get(User, user2.id)
  expect(updatedUser.name).toBe(newName)
  expect(updatedUser.data.foo).toBe('bar')
})
