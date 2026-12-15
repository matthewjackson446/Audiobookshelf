import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { registerWebClient } from '../src/webClient.js'

describe('the TaleVault web client on the server port', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talevault-client-'))
  const app = Fastify()
  beforeAll(async () => {
    fs.mkdirSync(path.join(dir, 'assets'))
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>TaleVault</title>')
    fs.writeFileSync(path.join(dir, 'sw.js'), 'self')
    fs.writeFileSync(path.join(dir, 'assets', 'app-1234.js'), 'x')
    fs.writeFileSync(path.join(dir, 'assets', 'worker-1234.mjs'), 'x')
    app.get('/api/thing', async () => ({ ok: true }))
    expect(await registerWebClient(app, dir, '')).toBe(true)
  })
  afterAll(async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('serves the page for the app and its routes, revalidated', async () => {
    for (const url of ['/', '/signin', '/library/abc?x=1']) {
      const res = await app.inject(url)
      expect(res.statusCode, url).toBe(200)
      expect(res.body).toContain('<title>TaleVault</title>')
      expect(res.headers['cache-control']).toBe('no-cache')
    }
  })

  it('caches hashed assets for good and serves module workers as JavaScript', async () => {
    const js = await app.inject('/assets/app-1234.js')
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    const mjs = await app.inject('/assets/worker-1234.mjs')
    expect(mjs.headers['content-type']).toMatch(/^text\/javascript/)
    expect((await app.inject('/sw.js')).headers['cache-control']).toBe('no-cache')
  })

  it('leaves server paths, missing files and other methods to the usual 404', async () => {
    expect((await app.inject('/api/thing')).json()).toEqual({ ok: true })
    for (const [method, url] of [['GET', '/api/nope'], ['GET', '/hls/x'], ['GET', '/missing.png'], ['POST', '/signin']] as const) {
      const res = await app.inject({ method, url })
      expect(res.statusCode, url).toBe(404)
      expect(res.json()).toEqual({ message: `Route ${method}:${url} not found`, error: 'Not Found', statusCode: 404 })
    }
  })

  it('stays off without a built client or under a base path', async () => {
    const other = Fastify()
    expect(await registerWebClient(other, path.join(dir, 'nothing'), '')).toBe(false)
    expect(await registerWebClient(other, dir, '/audiobookshelf')).toBe(false)
    await other.close()
  })
})
