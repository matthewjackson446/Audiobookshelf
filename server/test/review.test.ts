import fs from 'node:fs'
import type http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { normalise } from '../src/review/review.js'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const tools = path.join(here, 'tools')
const { createProviderServer } = createRequire(import.meta.url)('./contract/providerServer.cjs') as {
  createProviderServer(folder: string, imageBase: string): http.Server
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])

// The review queues (a TaleVault addition): duplicates and mis-grouped books, and matches held for approval.
describe('review queues', () => {
  let s: TestServer
  let dir: string
  let root: string
  let token = ''
  let libraryId = ''
  let providers: http.Server
  const savedEnv = { ...process.env }

  const api = async (method: string, url: string, body?: unknown, auth = token) => {
    const r = await s.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${auth}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    return { status: r.statusCode, body: String(r.headers['content-type'] ?? '').includes('json') ? r.json() : r.body }
  }
  async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 15_000): Promise<T> {
    const end = Date.now() + ms
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  const book = (relPath: string, files = ['01.mp3']) => {
    fs.mkdirSync(path.join(root, relPath), { recursive: true })
    for (const f of files) fs.writeFileSync(path.join(root, relPath, f), 'audio')
  }
  const items = async () => (await api('GET', `/api/libraries/${libraryId}/items?sort=media.metadata.title`)).body.results as any[]

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-review-'))
    const img = path.join(dir, 'img')
    fs.mkdirSync(img)
    for (const f of ['cover.jpg', 'small.jpg']) fs.writeFileSync(path.join(img, f), JPEG)
    providers = createProviderServer(img, 'http://placeholder')
    await new Promise<void>((r) => providers.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(providers.address() as AddressInfo).port}`
    providers.close()
    providers = createProviderServer(img, base)
    await new Promise<void>((r) => providers.listen(Number(new URL(base).port), '127.0.0.1', r))
    process.env.HTTPS_PROXY = base
    process.env.SSRF_REQUEST_FILTER_WHITELIST = '127.0.0.1'

    root = path.join(dir, 'books').replace(/\\/g, '/')
    book('Sam Author/Quiet Rivers')
    book('Sam Author/Quiet Rivers (Unabridged)')
    book('Jane Writer/The First Lantern')
    book('Jane Writer/Two In One', ['Book One__01.mp3', 'Book Two__02.mp3'])
    s = await startTestServer({
      METADATA_PATH: path.join(dir, 'metadata'),
      CONFIG_PATH: dir,
      FFMPEG_PATH: path.join(tools, 'fakeFfmpeg.mjs'),
      FFPROBE_PATH: path.join(tools, 'fakeFfprobeAlbums.mjs')
    })
    token = (await initAndLogin(s)).user.accessToken
    libraryId = (await api('POST', '/api/libraries', { name: 'Books', folders: [{ fullPath: root }], mediaType: 'book' })).body.id
    const since = Date.now() - 1000
    await api('POST', `/api/libraries/${libraryId}/scan`)
    await until(async () => {
      const lib = (await api('GET', `/api/libraries/${libraryId}`)).body
      const tasks = (await api('GET', '/api/tasks')).body.tasks as any[]
      return lib.lastScan >= since && !tasks.some((t) => !t.isFinished)
    }, 'scan')
  }, 60_000)

  afterAll(async () => {
    await s.close()
    await new Promise((r) => providers.close(r))
    process.env = savedEnv
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('normalises titles for comparing', () => {
    expect(normalise('The Quiet Rivers (Unabridged)')).toBe('quiet rivers')
    expect(normalise('Quiet Rivers [Dramatized Adaptation]')).toBe('quiet rivers')
    expect(normalise('Dune: Messiah')).toBe('dune messiah')
  })

  it('is for admins only', async () => {
    await api('POST', '/api/users', { username: 'plain', password: 'pw', type: 'user', isActive: true })
    const login = await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'plain', password: 'pw' }, headers: { 'x-return-tokens': 'true' } })
    const userToken = login.json().user.accessToken as string
    expect((await api('GET', `/api/shelf/review/duplicates?libraryId=${libraryId}`, undefined, userToken)).status).toBe(403)
    expect((await api('GET', `/api/shelf/review/matches?libraryId=${libraryId}`, undefined, userToken)).status).toBe(403)
    expect((await api('GET', '/api/shelf/review/duplicates?libraryId=nope')).status).toBe(400)
  })

  it('finds duplicates and mis-grouped books, and forgets dismissed ones', async () => {
    const { groups } = (await api('GET', `/api/shelf/review/duplicates?libraryId=${libraryId}`)).body
    const dup = groups.find((g: any) => g.kind === 'duplicate')
    expect(dup.reasons).toEqual(['Same title and author'])
    expect(dup.items.map((i: any) => i.relPath).sort()).toEqual(['Sam Author/Quiet Rivers', 'Sam Author/Quiet Rivers (Unabridged)'])
    expect(dup.items[0]).toMatchObject({ author: 'Sam Author', numAudioFiles: 1, hasEbook: false })
    const mis = groups.find((g: any) => g.kind === 'misgrouped')
    expect(mis.reasons.sort()).toEqual(['Book One', 'Book Two'])
    expect(mis.items[0].relPath).toBe('Jane Writer/Two In One')
    expect(groups).toHaveLength(2)

    expect((await api('POST', '/api/shelf/review/duplicates/dismiss', { key: 'bogus' })).status).toBe(400)
    expect((await api('POST', '/api/shelf/review/duplicates/dismiss', { key: dup.key })).status).toBe(200)
    const after = (await api('GET', `/api/shelf/review/duplicates?libraryId=${libraryId}`)).body.groups
    expect(after.map((g: any) => g.kind)).toEqual(['misgrouped'])
    // Kept in a file of its own, not the database.
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'metadata', 'shelf', 'review.json'), 'utf8'))
    expect(file.dismissed).toEqual([dup.key])
  })

  it('finds matches to review without changing any book', async () => {
    const before = await items()
    const started = await api('POST', '/api/shelf/review/matches/find', { libraryId, provider: 'google' })
    expect(started.body.progress).toMatchObject({ libraryId, provider: 'google', total: 4, finished: false })
    const done = await until(async () => {
      const r = (await api('GET', `/api/shelf/review/matches?libraryId=${libraryId}`)).body
      return r.progress?.finished && r
    }, 'matching')
    expect(done.progress).toMatchObject({ done: 4, total: 4, error: null })
    expect(await items()).toEqual(before)

    const rivers = done.matches.filter((m: any) => m.title === 'Quiet Rivers')
    expect(rivers).toHaveLength(1)
    const fields = Object.fromEntries(rivers[0].fields.map((f: any) => [f.key, f]))
    expect(fields.subtitle).toEqual({ key: 'subtitle', current: null, proposed: 'A Novel' })
    expect(fields.publisher.proposed).toBe('River Press')
    expect(fields.genres.proposed).toEqual(['Fiction', 'Nature'])
    expect(fields.title).toBeUndefined()
    expect(fields.authors).toBeUndefined()
    const lantern = done.matches.find((m: any) => m.title === 'The First Lantern')
    expect(lantern).toMatchObject({ hasCover: false, provider: 'google' })
    expect(lantern.cover).toContain('/img/cover.jpg')
    expect(done.matches.find((m: any) => m.title === 'Two In One')).toBeUndefined()

    expect((await api('POST', `/api/shelf/review/matches/${rivers[0].itemId}/resolve`)).status).toBe(200)
    expect((await api('POST', `/api/shelf/review/matches/${rivers[0].itemId}/resolve`)).status).toBe(404)
    const left = (await api('GET', `/api/shelf/review/matches?libraryId=${libraryId}`)).body.matches
    expect(left.some((m: any) => m.itemId === rivers[0].itemId)).toBe(false)
  })
})
