import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../src/db/index.js'
import { startTestServer, type TestServer } from './helpers.js'

describe('status, ping and healthcheck', () => {
  let s: TestServer
  beforeAll(async () => {
    s = await startTestServer()
  })
  afterAll(() => s.close())

  it('reports an uninitialised server like the official one', async () => {
    const res = await s.app.inject('/status')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      app: 'audiobookshelf',
      serverVersion: '2.38.0',
      isInit: false,
      language: 'en-us',
      authMethods: ['local'],
      authFormData: { authLoginCustomMessage: '' },
      ConfigPath: expect.stringContaining('config'),
      MetadataPath: expect.stringContaining('metadata')
    })
  })

  it('answers ping and healthcheck', async () => {
    expect((await s.app.inject('/ping')).json()).toEqual({ success: true })
    expect((await s.app.inject('/healthcheck')).statusCode).toBe(200)
  })

  it('does not re-apply migrations', () => {
    expect(migrate(s.db)).toEqual([])
  })
})

describe('router base path', () => {
  it('serves everything under ROUTER_BASE_PATH', async () => {
    const s = await startTestServer({ ROUTER_BASE_PATH: 'audiobookshelf' })
    expect((await s.app.inject('/audiobookshelf/ping')).statusCode).toBe(200)
    expect((await s.app.inject('/ping')).statusCode).toBe(404)
    await s.close()
  })
})
