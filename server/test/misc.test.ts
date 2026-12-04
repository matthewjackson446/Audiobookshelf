import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { migrate, openDatabase, type Db } from '../src/db/index.js'

describe('status, ping and healthcheck', () => {
  let db: Db
  let app: FastifyInstance

  beforeAll(async () => {
    db = openDatabase(':memory:')
    app = await buildApp(loadConfig([], { CONFIG_PATH: '/cfg', METADATA_PATH: '/meta' }), db, { logger: false })
  })
  afterAll(async () => {
    await app.close()
    db.close()
  })

  it('reports an uninitialised server like the official one', async () => {
    const res = await app.inject('/status')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      app: 'audiobookshelf',
      serverVersion: '2.38.0',
      isInit: false,
      language: 'en-us',
      authMethods: ['local'],
      ConfigPath: expect.stringContaining('cfg'),
      MetadataPath: expect.stringContaining('meta')
    })
  })

  it('answers ping and healthcheck', async () => {
    expect((await app.inject('/ping')).json()).toEqual({ success: true })
    expect((await app.inject('/healthcheck')).statusCode).toBe(200)
  })

  it('does not re-apply migrations', () => {
    expect(migrate(db)).toEqual([])
  })
})

describe('router base path', () => {
  it('serves everything under ROUTER_BASE_PATH', async () => {
    const db = openDatabase(':memory:')
    const app = await buildApp(loadConfig([], { ROUTER_BASE_PATH: 'audiobookshelf' }), db, { logger: false })
    expect((await app.inject('/audiobookshelf/ping')).statusCode).toBe(200)
    expect((await app.inject('/ping')).statusCode).toBe(404)
    await app.close()
    db.close()
  })
})
