import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword } from '../src/auth/login.js'
import { users } from '../src/models/user.js'
import { LibraryFixture } from './fixtures.js'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
const b64 = (s: string) => encodeURIComponent(Buffer.from(s).toString('base64'))

describe('browse', () => {
  let s: TestServer
  let root: string
  let lib: LibraryFixture
  let dir: string
  const books: Record<string, { bookId: string; itemId: string }> = {}

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-browse-'))
    s = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata') })
    root = (await initAndLogin(s)).user.accessToken
    lib = new LibraryFixture(s.db)
    const jane = lib.author('Jane Writer')
    const emily = lib.author('Emily Brontë')
    const cycle = lib.series('The Lantern Cycle')
    books.first = lib.book({ title: 'The First Lantern', authors: [jane], series: [[cycle, '1']], tags: ['kids'], genres: ['Fantasy'] })
    books.second = lib.book({ title: 'The Second Lantern', authors: [jane], series: [[cycle, '2']], tags: ['kids'] })
    books.heights = lib.book({ title: 'Wuthering Heights', authors: [emily], genres: ['Classic'], narrators: ['Nora Reader'] })
    books.adult = lib.book({ title: 'Grown-up Stuff', authors: [jane], explicit: true, tags: ['adult'] })
  })
  afterEach(async () => {
    await s.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  async function userWith(permissions: Record<string, unknown>) {
    const pash = await hashPassword('pw')
    const u = users.create(s.db, { type: 'user', username: `u${Math.random()}`, pash, token: 'x' })
    const current = JSON.parse(s.db.prepare('SELECT permissions FROM users WHERE id = ?').pluck().get(u.id) as string)
    s.db.prepare('UPDATE users SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...current, ...permissions }), u.id)
    return { id: u.id, token: s.ctx.tokens.generateAccessToken(users.byId(s.db, u.id)!) }
  }

  const titles = (body: any) => body.results.map((r: any) => r.media.metadata.title)
  const get = (url: string, token = root) => s.app.inject({ url, headers: bearer(token) })

  it('lists, filters, sorts and pages items', async () => {
    const all = (await get(`/api/libraries/${lib.libraryId}/items?sort=media.metadata.title`)).json()
    expect(titles(all)).toEqual(['Grown-up Stuff', 'The First Lantern', 'The Second Lantern', 'Wuthering Heights'])
    expect(all.total).toBe(4)

    const page = (await get(`/api/libraries/${lib.libraryId}/items?sort=media.metadata.title&limit=2&page=1`)).json()
    expect(titles(page)).toEqual(['The Second Lantern', 'Wuthering Heights'])
    expect(page).toMatchObject({ total: 4, limit: 2, page: 1, offset: 2 })

    const genre = (await get(`/api/libraries/${lib.libraryId}/items?filter=genres.${b64('Fantasy')}`)).json()
    expect(titles(genre)).toEqual(['The First Lantern'])

    const collapsed = (await get(`/api/libraries/${lib.libraryId}/items?sort=media.metadata.title&collapseseries=1`)).json()
    expect(collapsed.results.map((r: any) => r.collapsedSeries?.name ?? r.media.metadata.title)).toEqual(['Grown-up Stuff', 'The Lantern Cycle', 'Wuthering Heights'])
    expect(collapsed.results[1].collapsedSeries).toMatchObject({ numBooks: 2, sequence: '1' })
  })

  it('rejects bad paging and unknown libraries', async () => {
    expect((await get(`/api/libraries/${lib.libraryId}/items?limit=-1`)).statusCode).toBe(400)
    expect((await get(`/api/libraries/${lib.libraryId}/items?page=1.5`)).body).toBe('Invalid request. page must be a positive integer')
    expect((await get('/api/libraries/00000000-0000-0000-0000-000000000000')).body).toBe('Library not found')
  })

  it('hides explicit books and books outside the tag allow-list', async () => {
    const kids = await userWith({ accessAllTags: false, itemTagsSelected: ['kids'], accessExplicitContent: false })
    const res = (await get(`/api/libraries/${lib.libraryId}/items?sort=media.metadata.title`, kids.token)).json()
    expect(titles(res)).toEqual(['The First Lantern', 'The Second Lantern'])
    expect((await get(`/api/items/${books.heights!.itemId}`, kids.token)).statusCode).toBe(403)
    expect((await get(`/api/items/${books.first!.itemId}`, kids.token)).statusCode).toBe(200)

    const noExplicit = await userWith({ accessExplicitContent: false })
    expect(titles((await get(`/api/libraries/${lib.libraryId}/items`, noExplicit.token)).json())).not.toContain('Grown-up Stuff')

    const blocked = await userWith({ accessAllTags: false, itemTagsSelected: ['kids'], selectedTagsNotAccessible: true, accessExplicitContent: true })
    expect(titles((await get(`/api/libraries/${lib.libraryId}/items?sort=media.metadata.title`, blocked.token)).json())).toEqual(['Grown-up Stuff', 'Wuthering Heights'])
  })

  it('refuses libraries the user may not open', async () => {
    const other = await userWith({ accessAllLibraries: false, librariesAccessible: [] })
    expect((await get(`/api/libraries/${lib.libraryId}/items`, other.token)).statusCode).toBe(403)
    expect((await get('/api/libraries', other.token)).json().libraries).toEqual([])
  })

  it('searches without caring about accents or case', async () => {
    const res = (await get(`/api/libraries/${lib.libraryId}/search?q=bronte`)).json()
    expect(res.authors.map((a: any) => a.name)).toEqual(['Emily Brontë'])
    expect((await get(`/api/libraries/${lib.libraryId}/search?q=LANTERN`)).json().series[0].series.name).toBe('The Lantern Cycle')
    expect((await get(`/api/libraries/${lib.libraryId}/search?q=nora`)).json().narrators).toEqual([{ name: 'Nora Reader', numBooks: 1 }])
    expect((await get(`/api/libraries/${lib.libraryId}/search`)).statusCode).toBe(400)
  })

  it('builds the home shelves from progress', async () => {
    const me = (await get('/api/me')).json()
    lib.progress(me.id, books.first!, { isFinished: true })
    lib.progress(me.id, books.heights!, { currentTime: 30 })
    const shelves = (await get(`/api/libraries/${lib.libraryId}/personalized`)).json()
    const byId = Object.fromEntries(shelves.map((sh: any) => [sh.id, sh]))
    expect(byId['continue-listening'].entities.map((e: any) => e.media.metadata.title)).toEqual(['Wuthering Heights'])
    expect(byId['listen-again'].entities.map((e: any) => e.media.metadata.title)).toEqual(['The First Lantern'])
    // The series has a finished book and nothing in progress, so its next unfinished book shows.
    expect(byId['continue-series'].entities.map((e: any) => e.media.metadata.title)).toEqual(['The Second Lantern'])
  })

  it('continues a series from the book after the one finished last, even when listening again', async () => {
    const me = (await get('/api/me')).json()
    const cycleId = s.db.prepare("SELECT id FROM series WHERE name = 'The Lantern Cycle'").pluck().get() as string
    const third = lib.book({ title: 'The Third Lantern', series: [[cycleId, '3']] })
    const shelf = async () =>
      ((await get(`/api/libraries/${lib.libraryId}/personalized`)).json() as any[]).find((sh) => sh.id === 'continue-series')?.entities.map((e: any) => e.media.metadata.title)
    // The whole series was finished before; now book 1 is finished again. Upstream shows nothing (or the last book).
    lib.progress(me.id, books.second!, { isFinished: true })
    lib.progress(me.id, third, { isFinished: true })
    lib.progress(me.id, books.first!, { isFinished: true })
    expect(await shelf()).toEqual(['The Second Lantern'])
  })

  it('continues a series with a skipped book once its last book is finished', async () => {
    const me = (await get('/api/me')).json()
    const cycleId = s.db.prepare("SELECT id FROM series WHERE name = 'The Lantern Cycle'").pluck().get() as string
    const third = lib.book({ title: 'The Third Lantern', series: [[cycleId, '3']] })
    lib.progress(me.id, books.first!, { isFinished: true })
    lib.progress(me.id, third, { isFinished: true })
    const shelves = (await get(`/api/libraries/${lib.libraryId}/personalized`)).json() as any[]
    expect(shelves.find((sh) => sh.id === 'continue-series').entities.map((e: any) => e.media.metadata.title)).toEqual(['The Second Lantern'])
  })

  it('resizes covers with sharp and serves them from the cache', async () => {
    const cover = path.join(dir, 'cover.png')
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#336699' } }).png().toFile(cover)
    s.db.prepare('UPDATE books SET coverPath = ? WHERE id = ?').run(cover, books.first!.bookId)
    const url = `/api/items/${books.first!.itemId}/cover?width=200&format=jpeg`
    const res = await s.app.inject(url)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('image/jpeg')
    expect(await sharp(res.rawPayload).metadata()).toMatchObject({ format: 'jpeg', width: 200, height: 150 })
    expect(fs.existsSync(path.join(dir, 'metadata', 'cache', 'covers', `${books.first!.itemId}_200.jpeg`))).toBe(true)
    fs.rmSync(cover)
    expect((await s.app.inject(url)).statusCode).toBe(200) // from the cache
    expect((await s.app.inject(`/api/items/${books.first!.itemId}/cover?format=gif`)).statusCode).toBe(400)
    expect((await s.app.inject(`/api/items/${books.second!.itemId}/cover`)).statusCode).toBe(404)
  })
})
