import { beforeAll, afterAll } from 'vitest'
import { Miniflare } from 'miniflare'
import { Migrations } from 'migrations'
import { D1 } from '../d1.js'

export class User {
  static table = 'users'
  static properties = {
    id: {
      type: String,
      primaryKey: true,
    },
    createdAt: {
      type: Date,
    },
    updatedAt: {
      type: Date,
    },
    name: {
      type: String,
    },
    email: {
      type: String,
    },
    age: {
      type: Number,
    },
    data: {
      type: Object,
      migratedToUserId: {
        type: String,
        index: true,
      },
      someValue: {
        type: String,
        index: true,
      },
    },
  }
}

export class Post {
  static table = 'posts'
  static properties = {
    id: {
      type: String,
      primaryKey: true,
    },
    createdAt: {
      type: Date,
    },
    updatedAt: {
      type: Date,
    },
    userId: {
      type: String,
    },
    title: {
      type: String,
    },
    content: {
      type: String,
    },
    data: {
      type: Object,
    },
  }
}

export function setupTestD1(models = [User, Post]) {
  let mf
  let d1

  beforeAll(async () => {
    mf = new Miniflare({
      workers: [
        {
          config: {
            name: 'flaregun-test',
            compatibilityDate: '2026-09-22',
            manifest: {
              mainModule: 'index.js',
              modules: {
                'index.js': {
                  type: 'esm',
                  contents: 'export default { fetch() { return new Response("ok") } }',
                },
              },
            },
            env: {
              D1: { type: 'd1', name: 'flaregun-test' },
            },
          },
        },
      ],
    })
    const db = await mf.getD1Database('D1')
    d1 = new D1(db)
    const migrations = new Migrations(d1, models)
    await migrations.run()
  })

  afterAll(async () => {
    if (mf) {
      await mf.dispose()
    }
  })

  return () => d1
}
