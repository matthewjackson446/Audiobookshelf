import fs from 'node:fs'
import type http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const tools = path.join(here, 'tools')
const { createProviderServer } = createRequire(import.meta.url)('./contract/providerServer.cjs') as {
  createProviderServer(folder: string, imageBase: string): http.Server
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])

// Metadata providers, matching and cover search, against the canned providers the contract test uses: provider
// lookups go to it as an HTTPS proxy (as axios does), the custom provider and images directly.
describe('metadata providers and matching', () => {
  let s: TestServer
  let dir: string
  let root: string
  let token = ''
  let base = ''
  let libraryId = ''
  let podcastLibraryId = ''
  let providers: http.Server
  const events: { evt: string; data: any }[] = []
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
  const book = (relPath: string) => {
    fs.mkdirSync(path.join(root, relPath), { recursive: true })
    fs.writeFileSync(path.join(root, relPath, '01.mp3'), 'audio')
  }
  async function scan(id: string) {
    const since = Date.now() - 1000
    expect((await api('POST', `/api/libraries/${id}/scan`)).status).toBe(200)
    await until(async () => {
      const lib = (await api('GET', `/api/libraries/${id}`)).body
      const tasks = (await api('GET', '/api/tasks')).body.tasks as any[]
      return lib.lastScan >= since && !tasks.some((t) => !t.isFinished)
    }, 'scan')
  }
  const items = async (id = libraryId) => (await api('GET', `/api/libraries/${id}/items?sort=media.metadata.title`)).body.results as any[]
  const itemByTitle = async (title: string, id = libraryId) => (await items(id)).find((i) => i.media.metadata.title === title)
  const expanded = async (id: string) => (await api('GET', `/api/items/${id}?expanded=1`)).body

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-metadata-'))
    const img = path.join(dir, 'img')
    fs.mkdirSync(img)
    for (const f of ['cover.jpg', 'author.jpg', 'small.jpg', '100x100bb.jpg']) fs.writeFileSync(path.join(img, f), JPEG)
    for (const f of ['alt.png', 'author.png']) fs.writeFileSync(path.join(img, f), PNG)
    providers = createProviderServer(img, 'http://placeholder')
    await new Promise<void>((r) => providers.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(providers.address() as AddressInfo).port}`
    providers.close()
    providers = createProviderServer(img, base)
    await new Promise<void>((r) => providers.listen(Number(new URL(base).port), '127.0.0.1', r))
    process.env.HTTPS_PROXY = base
    process.env.SSRF_REQUEST_FILTER_WHITELIST = '127.0.0.1'

    root = path.join(dir, 'books').replace(/\\/g, '/')
    book('Jane Writer/The First Lantern')
    book('Jane Writer/The Second Lantern')
    book('Sam Author/Quiet Rivers')
    book('Nobody/Mystery Book')
    fs.mkdirSync(path.join(dir, 'podcasts', 'Some Show'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'podcasts', 'Some Show', 'ep1.mp3'), 'audio')
    s = await startTestServer({
      METADATA_PATH: path.join(dir, 'metadata'),
      CONFIG_PATH: dir,
      FFMPEG_PATH: path.join(tools, 'fakeFfmpeg.mjs'),
      FFPROBE_PATH: path.join(tools, 'fakeFfprobe.mjs')
    })
    const emit = s.ctx.sockets.emitter.bind(s.ctx.sockets)
    s.ctx.sockets.emitter = (evt, data, filter) => {
      events.push({ evt, data })
      emit(evt, data, filter)
    }
    const clientEmit = s.ctx.sockets.clientEmitter.bind(s.ctx.sockets)
    s.ctx.sockets.clientEmitter = (userId, evt, data) => {
      events.push({ evt, data })
      clientEmit(userId, evt, data)
    }
    token = (await initAndLogin(s)).user.accessToken
    const lib = await api('POST', '/api/libraries', { name: 'Books', folders: [{ fullPath: root }], mediaType: 'book' })
    libraryId = lib.body.id
    const pod = await api('POST', '/api/libraries', { name: 'Pods', folders: [{ fullPath: path.join(dir, 'podcasts').replace(/\\/g, '/') }], mediaType: 'podcast' })
    podcastLibraryId = pod.body.id
    await scan(libraryId)
    await scan(podcastLibraryId)
  }, 60_000)

  afterAll(async () => {
    await s.close()
    await new Promise((r) => providers.close(r))
    process.env = savedEnv
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('lists, adds and removes custom providers', async () => {
    const user = await api('POST', '/api/users', { username: 'plain', password: 'pw', type: 'user', isActive: true })
    const login = await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'plain', password: 'pw' }, headers: { 'x-return-tokens': 'true' } })
    const userToken = login.json().user.accessToken as string
    expect(user.status).toBe(200)
    expect((await api('GET', '/api/custom-metadata-providers', undefined, userToken)).status).toBe(403)
    expect((await api('POST', '/api/custom-metadata-providers', { name: 'x', url: 'http://x' })).body).toBe('Invalid request body')
    expect((await api('POST', '/api/custom-metadata-providers', { name: 'x', url: 'not a url', mediaType: 'book' })).body).toBe('Invalid url')
    const created = await api('POST', '/api/custom-metadata-providers', { name: 'Local', url: `${base}/custom`, mediaType: 'book', authHeaderValue: 'Bearer shelf-test' })
    expect(created.status).toBe(200)
    expect(created.body.provider).toMatchObject({ name: 'Local', mediaType: 'book', url: `${base}/custom`, authHeaderValue: 'Bearer shelf-test' })
    expect(created.body.provider).not.toHaveProperty('extraData')
    const id = created.body.provider.id
    expect(events.find((e) => e.evt === 'custom_metadata_provider_added')?.data).toEqual({ id, name: 'Local', mediaType: 'book', slug: `custom-${id}` })
    const list = await api('GET', '/api/custom-metadata-providers')
    expect(list.body.providers).toHaveLength(1)
    expect(list.body.providers[0]).toMatchObject({ id, extraData: null })

    const providersList = (await api('GET', '/api/search/providers')).body.providers
    expect(providersList.books.at(-1)).toEqual({ value: `custom-${id}`, text: 'Local' })
    expect(providersList.books.map((p: any) => p.value)).not.toContain('audiobookcovers')
    expect(providersList.booksCovers[0]).toEqual({ value: 'best', text: 'Best' })
    expect(providersList.booksCovers.at(-1)).toEqual({ value: 'all', text: 'All' })
    expect(providersList.podcasts).toEqual([{ value: 'itunes', text: 'iTunes' }])

    // A library using a removed provider goes back to Google.
    expect((await api('PATCH', `/api/libraries/${libraryId}`, { provider: `custom-${id}` })).status).toBe(200)
    const removable = await api('POST', '/api/custom-metadata-providers', { name: 'Gone', url: `${base}/custom`, mediaType: 'book' })
    expect((await api('PATCH', `/api/libraries/${libraryId}`, { provider: `custom-${removable.body.provider.id}` })).status).toBe(200)
    expect((await api('DELETE', `/api/custom-metadata-providers/${removable.body.provider.id}`)).status).toBe(200)
    expect((await api('DELETE', `/api/custom-metadata-providers/${removable.body.provider.id}`)).status).toBe(404)
    expect((await api('GET', `/api/libraries/${libraryId}`)).body.provider).toBe('google')
  })

  it('searches the book providers', async () => {
    const audible = (await api('GET', '/api/search/books?provider=audible&title=The%20Second%20Lantern&author=Jane%20Writer')).body
    expect(audible.map((b: any) => b.asin)).toEqual(['B0LANTERN2', 'B0LANTERN3'])
    expect(audible[0]).toMatchObject({
      series: [
        { series: 'The Lantern Cycle', sequence: '2' },
        { series: 'Lamp Tales', sequence: '.5' }
      ],
      abridged: true,
      explicit: true,
      language: 'English',
      genres: ['Fantasy'],
      tags: null,
      duration: 14,
      descriptionPlain: 'The second lantern.'
    })
    // Audible results get a match confidence, and are sorted by closeness to the item's duration.
    const item = await itemByTitle('The Second Lantern')
    const withItem = (await api('GET', `/api/search/books?provider=audible&title=The%20Second%20Lantern&author=Jane%20Writer&id=${item.id}`)).body
    expect(withItem.map((b: any) => b.asin)).toEqual(['B0LANTERN3', 'B0LANTERN2'])
    expect(withItem[0].matchConfidence).toBeGreaterThan(withItem[1].matchConfidence)
    expect((await api('GET', '/api/search/books?provider=audible&title=x&id=nope')).body).toEqual({ error: 'library item "nope" not found' })
    expect((await api('GET', '/api/search/books?title=a&title=b')).status).toBe(400)

    const google = (await api('GET', '/api/search/books?title=Quiet%20Rivers&author=Sam%20Author')).body
    expect(google[0]).toMatchObject({ id: 'gb-rivers', author: 'Sam Author', isbn: '9781234567897', genres: ['Fiction', 'Nature'], publishedYear: null })
    const openLibrary = (await api('GET', '/api/search/books?provider=openlibrary&title=Quiet%20Rivers&author=Sam%20Author')).body
    expect(openLibrary.map((b: any) => b.title)).toEqual(['Quiet Rivers', 'Quiet Rivers Revisited'])
    expect(openLibrary[0]).toMatchObject({ covers: ['https://covers.openlibrary.org/b/id/101-L.jpg'], description: 'Open river.', publishedYear: '2015' })
    const itunes = (await api('GET', '/api/search/books?provider=itunes&title=Lantern')).body
    expect(itunes[0]).toMatchObject({ author: 'Jane Writer PhD, Ned Voice', publishedYear: '2019', cover: `${base}/img/100x100bb.jpg`.replace('100x100bb', '600x600bb') })

    const custom = (await api('GET', '/api/custom-metadata-providers')).body.providers[0]
    const results = (await api('GET', `/api/search/books?provider=custom-${custom.id}&title=Quiet%20Rivers&author=Sam`)).body
    expect(results).toEqual([
      {
        title: 'Quiet Rivers',
        subtitle: 'Custom Edition',
        author: 'Sam Author,River Guide',
        narrator: 'Custom Voice',
        publisher: '7',
        publishedYear: '2018',
        description: '<p>Custom <em>rivers</em></p>',
        cover: `${base}/img/alt.png`,
        isbn: '9780000000001',
        asin: 'B0CUSTOM01',
        genres: ['Nature', 'Fiction'],
        tags: ['calm', 'water'],
        series: [{ series: 'River Books', sequence: '3' }, { series: 'Bad' }],
        language: 'en',
        duration: 62
      }
    ])
    expect((await api('GET', `/api/search/books?provider=custom-${custom.id}&title=malformed`)).body).toEqual([])
  })

  it('finds covers, chapters and authors', async () => {
    const best = (await api('GET', '/api/search/covers?title=The%20First%20Lantern&author=Jane%20Writer&provider=best')).body
    // Google first (its http image links become https), then FantLab (nothing), then Audible.
    expect(best.results).toEqual([`${base.replace('http:', 'https:')}/img/cover.jpg`, `${base}/img/cover.jpg`])
    const covers = (await api('GET', '/api/search/covers?title=Quiet%20Rivers&provider=audiobookcovers')).body
    expect(covers).toEqual({ results: [`${base}/img/alt.png`] })
    expect((await api('GET', '/api/search/covers?title=Matched&podcast=1')).body).toEqual({ results: [`${base}/img/cover.jpg`] })
    expect((await api('GET', '/api/search/covers')).status).toBe(400)

    expect((await api('GET', '/api/search/chapters?asin=B0LANTERN1')).body.chapters).toHaveLength(2)
    expect((await api('GET', '/api/search/chapters?asin=B0LANTERN9')).body).toEqual({ error: 'Chapters not found', stringKey: 'MessageChaptersNotFound' })
    expect((await api('GET', '/api/search/chapters?asin=short')).body).toEqual({ error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' })
    expect((await api('GET', '/api/search/chapters')).body).toEqual({ error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' })

    expect((await api('GET', '/api/search/authors?q=Jane%20Writer')).body).toEqual({
      asin: 'B0AUTHJANE',
      description: 'Jane writes about lanterns.',
      image: `${base}/img/author.jpg`,
      name: 'Jane Writer'
    })
    expect((await api('GET', '/api/search/authors?q=Zed')).body).toBeNull()
  })

  it('quick matches a book', async () => {
    const item = await itemByTitle('The First Lantern')
    const r = await api('POST', `/api/items/${item.id}/match`, { provider: 'audible' })
    expect(r.body.updated).toBe(true)
    const md = r.body.libraryItem.media.metadata
    expect(md).toMatchObject({
      title: 'The First Lantern',
      subtitle: 'A Lantern Cycle Novel',
      narrators: ['Nora Reader', 'Ned Voice'],
      publisher: 'Lamp House',
      publishedYear: '2019',
      genres: ['Fantasy'],
      language: 'English',
      asin: 'B0LANTERN1',
      isbn: '9781111111111',
      explicit: false,
      abridged: false
    })
    expect(r.body.libraryItem.media.tags).toEqual(['Epic'])
    expect(md.series).toEqual([expect.objectContaining({ name: 'The Lantern Cycle', sequence: '1' })])
    expect(r.body.libraryItem.media.coverPath).toMatch(/metadata[/\\]items[/\\].+[/\\]cover\.jpg$/)
    expect(fs.existsSync(r.body.libraryItem.media.coverPath)).toBe(true)
    expect(events.some((e) => e.evt === 'series_added' && e.data.name === 'The Lantern Cycle')).toBe(true)
    expect(events.some((e) => e.evt === 'item_updated' && e.data.id === item.id)).toBe(true)
    // metadata.json follows
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'metadata', 'items', item.id, 'metadata.json'), 'utf8')).asin).toBe('B0LANTERN1')

    // Matching again changes nothing: the details are set and the cover is there.
    const again = await api('POST', `/api/items/${item.id}/match`, { provider: 'audible' })
    expect(again.body.updated).toBe(false)

    const none = await api('POST', `/api/items/${(await itemByTitle('Mystery Book')).id}/match`, { provider: 'audible' })
    expect(none.body).toEqual({ warning: 'No audible match found' })
  })

  it('overrides details from a custom provider, replacing authors and series', async () => {
    const custom = (await api('GET', '/api/custom-metadata-providers')).body.providers[0]
    const item = await itemByTitle('Quiet Rivers')
    const first = await api('POST', `/api/items/${item.id}/match`, { provider: `custom-${custom.id}`, overrideDetails: true })
    expect(first.body.updated).toBe(true)
    const md = first.body.libraryItem.media.metadata
    expect(md.authors.map((a: any) => a.name)).toEqual(['Sam Author', 'River Guide'])
    expect(md.series.map((s: any) => [s.name, s.sequence])).toEqual([
      ['River Books', '3'],
      ['Bad', undefined] // upstream leaves sequence out of the match response
    ])
    expect(md).toMatchObject({ subtitle: 'Custom Edition', publisher: '7', narrators: ['Custom Voice'], genres: ['Nature', 'Fiction'], asin: 'B0CUSTOM01' })
    expect(events.some((e) => e.evt === 'author_added' && e.data.name === 'River Guide')).toBe(true)

    // Overriding from Google replaces the series list only when a series comes back: Google gives none.
    const google = await api('POST', `/api/items/${item.id}/match`, { provider: 'google', overrideDetails: true, author: 'Sam Author' })
    expect(google.body.libraryItem.media.metadata.authors.map((a: any) => a.name)).toEqual(['Sam Author'])
    expect(google.body.libraryItem.media.metadata.subtitle).toBe('A Novel')
    // "River Guide" had no other book: removed.
    expect(events.some((e) => e.evt === 'author_removed')).toBe(true)
  })

  it('quick matches a podcast from iTunes', async () => {
    const pod = (await items(podcastLibraryId))[0]
    const r = await api('POST', `/api/items/${pod.id}/match`, { title: 'Matched Show' })
    expect(r.body.updated).toBe(true)
    const md = r.body.libraryItem.media.metadata
    // The iTunes ids are numbers here, as upstream answers; the page and feed URLs are not columns it can set.
    // A title is only replaced with overrideDetails.
    expect(md).toMatchObject({ title: 'Some Show', author: 'Show Host', genres: ['Technology', 'Podcasts'], itunesId: 1234567, itunesArtistId: 99, releaseDate: '2021-02-03T08:00:00Z', description: 'A matched show.', itunesPageUrl: null, feedUrl: null })
    const after = await expanded(pod.id)
    expect(after.media.metadata.itunesId).toBe('1234567')
  })

  it('batch quick matches and matches a whole library', async () => {
    const second = await itemByTitle('The Second Lantern')
    expect((await api('POST', '/api/items/batch/quickmatch', { libraryItemIds: [] })).status).toBe(400)
    expect((await api('POST', '/api/items/batch/quickmatch', { libraryItemIds: [second.id, 'nope'], options: { provider: 'audible' } })).status).toBe(200)
    const done = await until(() => events.find((e) => e.evt === 'batch_quickmatch_complete'), 'batch quick match')
    expect(done.data).toEqual({ success: true, updates: 1, unmatched: 0 })
    // The closest in duration wins: the 1-minute edition, not the 14-minute one.
    expect((await expanded(second.id)).media.metadata.asin).toBe('B0LANTERN3')

    await api('PATCH', `/api/libraries/${libraryId}`, { provider: 'audible', settings: { skipMatchingMediaWithAsin: true } })
    expect((await api('GET', `/api/libraries/${libraryId}/matchall`)).status).toBe(200)
    const finished = await until(() => events.find((e) => e.evt === 'task_finished' && e.data.action === 'library-match-all'), 'match all')
    // Every book but the mystery one has an ASIN by now, so only that one is tried, without a match.
    expect(finished.data).toMatchObject({ isFailed: false, title: 'Matching books in "Books"', data: { libraryId, scanResults: { updated: 0 } } })
  })

  it('matches an author', async () => {
    const authors = (await api('GET', `/api/libraries/${libraryId}/authors`)).body.authors as any[]
    const jane = authors.find((a) => a.name === 'Jane Writer')
    expect((await api('POST', `/api/authors/${jane.id}/match`, { q: 'Nobody At All' })).body).toBe('Author not found')
    const r = await api('POST', `/api/authors/${jane.id}/match`, { q: 'Jane Writer' })
    expect(r.body.updated).toBe(true)
    expect(r.body.author).toMatchObject({ asin: 'B0AUTHJANE', description: 'Jane writes about lanterns.' })
    expect(r.body.author.imagePath).toMatch(/authors[/\\]+.+\.jpg$/)
    expect(fs.existsSync(r.body.author.imagePath)).toBe(true)
    expect((await api('POST', `/api/authors/${jane.id}/match`, { asin: 'B0AUTHJANE' })).body.updated).toBe(false)
  })

  it('looks for a cover online while scanning, when the setting is on', async () => {
    await api('PATCH', '/api/settings', { scannerFindCovers: true, scannerCoverProvider: 'audiobookcovers' })
    book('Jane Writer/Lantern Extras')
    await scan(libraryId)
    const extras = await itemByTitle('Lantern Extras')
    expect(extras.media.coverPath).toMatch(/cover\.png$/)
    await api('PATCH', '/api/settings', { scannerFindCovers: false })
  })
})
