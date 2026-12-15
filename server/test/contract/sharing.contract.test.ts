import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { io } from 'socket.io-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'
import { absDb, absDetails } from './dual.js'

/**
 * RSS feeds and media item shares against the official server. Both servers get the same books (a two-track book with a cover, in a
 * series and a collection, and a one-track book in the same series and collection) and a podcast, open feeds for an
 * item, the podcast, the collection and the series, and compare the API's JSON, the feed XML, covers and audio, the
 * rssFeed includes on items, series, lists, shelves and collections, feeds rebuilt after an edit, and closing.
 * Then shares the books: creating them, the share includes, the public share page with its playback session cookie,
 * tracks, cover, download and progress, and deleting them.
 */
const run = process.env.CONTRACT_SHARING === '1' && !!absDb
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const docker = (...args: string[]) => execFileSync('docker', args, { env: dockerEnv, encoding: 'utf8' })
const SERVER_ADDRESS = 'http://feeds.example'
type Side = 'theirs' | 'mine'
/** A feed without an author: upstream names its own developer, we use the feed's title (docs/api-parity.md). */
const titleAsAuthor = (xml: string) => {
  const title = /<channel><title><!\[CDATA\[(.*?)\]\]><\/title>/.exec(xml)?.[1] ?? ''
  return xml.replace(/<((?:itunes:)?author)>advplyr</g, (_, tag) => `<${tag}>${title}<`)
}

describe.skipIf(!run)('sharing contract', () => {
  let details: ReturnType<typeof absDetails>
  let ours: TestServer
  let dir: string
  let mediaRoot: string
  let metadataRoot: string
  let token = ''
  let host = ''
  const libs = {
    theirs: { book: '', podcast: '' },
    mine: { book: '', podcast: '' }
  }
  const ids = {
    two: { theirs: '', mine: '' },
    one: { theirs: '', mine: '' },
    show: { theirs: '', mine: '' },
    series: { theirs: '', mine: '' },
    collection: { theirs: '', mine: '' }
  }
  const aliases = new Map<string, string>()
  const shareIds: string[] = []

  async function theirs(method: string, url: string, body?: unknown) {
    const r = await fetch(`${details.url}${url}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const buf = Buffer.from(await r.arrayBuffer())
    const type = r.headers.get('content-type') ?? ''
    const text = buf.toString('utf8')
    return {
      status: r.status,
      type,
      length: buf.length,
      body: text && type.includes('json') ? JSON.parse(text) : text
    }
  }
  async function mine(method: string, url: string, body?: unknown) {
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: {
        host,
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    const type = String(r.headers['content-type'] ?? '')
    return {
      status: r.statusCode,
      type,
      length: r.rawPayload.length,
      body: r.body && type.includes('json') ? r.json() : r.body
    }
  }
  async function both(method: string, url: (side: Side) => string, body?: (side: Side) => unknown) {
    const [t, m] = await Promise.all([theirs(method, url('theirs'), body?.('theirs')), mine(method, url('mine'), body?.('mine'))])
    return { t, m }
  }

  const TIME_KEYS = new Set([
    'addedAt',
    'updatedAt',
    'createdAt',
    'lastScan',
    'mtimeMs',
    'ctimeMs',
    'birthtimeMs',
    'lastUpdate',
    'entityUpdatedAt',
    'expiresAt',
    'startedAt'
  ])
  function normaliseText(v: string): string {
    if (aliases.has(v)) return aliases.get(v)!
    let s = v
    if (s.startsWith(mediaRoot)) s = s.slice(mediaRoot.length)
    if (s.startsWith(metadataRoot)) s = '/metadata' + s.slice(metadataRoot.length)
    s = s.split(mediaRoot).join('').split(metadataRoot).join('/metadata')
    // Cache busters and dates come from each server's own timestamps.
    s = s.replace(/\?ts=\d+/g, '?ts=TS')
    // The official server's base path defaults to /audiobookshelf (index.js); ours to none.
    s = s.replace(/^\/audiobookshelf\/public\//, '/public/')
    s = s.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/g, '<lastBuildDate/>')
    s = s.replace(/<pubDate>[^<]*<\/pubDate>/g, '<pubDate/>')
    s = s.replace(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/, 'PUBDATE')
    for (const [k, name] of aliases) if (k.length >= 8 && s.includes(k)) s = s.split(k).join(name)
    // Episodes come in id order (random UUIDs) on both servers, so compare them as a set.
    const items = s.match(/<item>[\s\S]*?<\/item>/g)
    if (items) {
      const first = s.indexOf(items[0]!)
      const last = s.lastIndexOf(items[items.length - 1]!) + items[items.length - 1]!.length
      s = s.slice(0, first) + [...items].sort().join('') + s.slice(last)
    }
    return s
  }
  function normalise(v: any, key = ''): any {
    if (key === 'ino') return 'ino'
    if (typeof v === 'string') {
      if (TIME_KEYS.has(key) && /^\d{4}-\d\d-\d\dT/.test(v)) return 'time'
      const s = normaliseText(v)
      return key === 'contentUrl' ? s.replace(/\/file\/[^/]+$/, '/file/ino') : s
    }
    if (typeof v === 'number' && TIME_KEYS.has(key)) return 'time'
    if (Array.isArray(v)) {
      const list = v.map((x) => normalise(x, key))
      return key === 'episodes' && list.every((e) => e?.fullPath) ? list.sort((a, b) => (a.fullPath < b.fullPath ? -1 : 1)) : list
    }
    if (v && typeof v === 'object') {
      const out: any = {}
      for (const [k, x] of Object.entries(v)) out[k] = normalise(x, k)
      return out
    }
    return v
  }
  const same = (m: unknown, t: unknown, label: string) => expect(normalise(m), label).toEqual(normalise(t))
  const sameResponse = (r: { t: any; m: any }, label: string) => {
    expect(r.m.status, `${label} status`).toBe(r.t.status)
    same(r.m.body, r.t.body, label)
  }

  /** Names each side's authors and series (by name) wherever they appear in a response. */
  function learnEntities(...values: any[]) {
    const walk = (v: any) => {
      if (Array.isArray(v)) return v.forEach(walk)
      if (!v || typeof v !== 'object') return
      for (const a of v.authors ?? []) if (a?.id && a.name) aliases.set(a.id, `author:${a.name}`)
      for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x)
    }
    values.forEach(walk)
  }

  /** Names each side's feeds (by slug) and feed episodes (by file) from GET /api/feeds. */
  async function learnFeeds() {
    const r = await both('GET', () => '/api/feeds')
    for (const side of [r.t.body, r.m.body]) {
      for (const f of side.feeds) {
        aliases.set(f.id, `feed:${f.slug}`)
        for (const e of f.episodes) aliases.set(e.id, `episode:${normaliseText(e.fullPath)}`)
      }
    }
    return r
  }

  async function waitForScan(get: typeof theirs, libraryId: string, since: number) {
    for (let i = 0; i < 240; i++) {
      const r = await get('GET', `/api/libraries/${libraryId}`)
      if (r.body?.lastScan && r.body.lastScan >= since) {
        const tasks = await get('GET', '/api/tasks')
        if (!tasks.body.tasks.some((t: any) => t.data?.libraryId === libraryId && !t.isFinished)) return
      }
      await sleep(500)
    }
    throw new Error(`Scan of ${libraryId} did not finish`)
  }
  async function itemId(kind: 'book' | 'podcast', relPath: string) {
    const url = (id: string) => `/api/libraries/${id}/items?minified=0`
    const t = (await theirs('GET', url(libs.theirs[kind]))).body.results as any[]
    const m = (await mine('GET', url(libs.mine[kind]))).body.results as any[]
    const ti = t.find((i) => i.relPath === relPath)
    const mi = m.find((i) => i.relPath === relPath)
    aliases.set(ti.id, `item:${relPath}`).set(mi.id, `item:${relPath}`)
    aliases.set(ti.media.id, `media:${relPath}`).set(mi.media.id, `media:${relPath}`)
    // List items carry no episodes; the expanded item does.
    for (const [get, id] of [
      [theirs, ti.id],
      [mine, mi.id]
    ] as const) {
      const full = (await get('GET', `/api/items/${id}?expanded=1`)).body
      for (const ep of full.media.episodes ?? []) aliases.set(ep.id, `episode:${ep.audioFile.metadata.filename}`)
    }
    return { theirs: ti.id as string, mine: mi.id as string }
  }
  const feedXml = (s: Side, slug: string) => (s === 'theirs' ? theirs('GET', `/feed/${slug}`) : mine('GET', `/feed/${slug}`))

  beforeAll(async () => {
    details = absDetails()
    host = new URL(details.url).host
    const login = await (
      await fetch(`${details.url}/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-return-tokens': 'true'
        },
        body: JSON.stringify({
          username: details.username,
          password: details.password
        })
      })
    ).json()
    token = login.user.accessToken

    docker(
      'exec',
      container,
      'sh',
      '-c',
      `set -e; rm -rf /feedfix; mkdir -p "/feedfix/books/Jane Writer/Two Tracks" "/feedfix/books/Jane Writer/One Track" "/feedfix/podcasts/Feed Show" /feedfix/img
       src="/audiobooks/Jane Writer/A Standalone Tale/01.mp3"
       cp "$src" "/feedfix/books/Jane Writer/Two Tracks/01 Opening.mp3"; cp "$src" "/feedfix/books/Jane Writer/Two Tracks/02 Closing.mp3"
       cp "$src" "/feedfix/books/Jane Writer/One Track/01.mp3"
       cp "/podcasts/The Test Show/Episode 1.mp3" "/feedfix/podcasts/Feed Show/ep1.mp3"
       ffmpeg -loglevel error -f lavfi -i color=c=navy:s=48x48 -frames:v 1 "/feedfix/books/Jane Writer/Two Tracks/cover.jpg"`
    )
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-feeds-'))
    mediaRoot = path.join(dir, 'media').replace(/\\/g, '/')
    metadataRoot = path.join(dir, 'metadata').replace(/\\/g, '/')
    fs.mkdirSync(mediaRoot, { recursive: true })
    docker('cp', `${container}:/feedfix`, `${mediaRoot}/feedfix`)

    const tools = path.resolve('test/contract/tools')
    process.env.SHIM_CONTAINER = container
    process.env.SHIM_LOCAL_ROOT = mediaRoot
    process.env.SHIM_REMOTE_ROOT = ''
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    ours = await startTestServer(
      {
        METADATA_PATH: metadataRoot,
        CONFIG_PATH: dir,
        FFPROBE_PATH: path.join(tools, 'ffprobe.mjs'),
        FFMPEG_PATH: path.join(tools, 'ffmpeg.mjs')
      },
      db
    )

    for (const kind of ['book', 'podcast'] as const) {
      const sub = kind === 'book' ? 'books' : 'podcasts'
      const body = (root: string) => ({
        name: `Feed ${sub}`,
        folders: [{ fullPath: `${root}/feedfix/${sub}` }],
        mediaType: kind
      })
      const t = await theirs('POST', '/api/libraries', body(''))
      const m = await mine('POST', '/api/libraries', body(mediaRoot))
      libs.theirs[kind] = t.body.id
      libs.mine[kind] = m.body.id
      aliases.set(t.body.id, `library:${kind}`).set(m.body.id, `library:${kind}`)
      aliases.set(t.body.folders[0].id, `folder:${kind}`).set(m.body.folders[0].id, `folder:${kind}`)
      const since = Date.now() - 1000
      expect((await theirs('POST', `/api/libraries/${t.body.id}/scan`)).status).toBe(200)
      expect((await mine('POST', `/api/libraries/${m.body.id}/scan`)).status).toBe(200)
      await Promise.all([waitForScan(theirs, t.body.id, since), waitForScan(mine, m.body.id, since)])
    }
    ids.two = await itemId('book', 'Jane Writer/Two Tracks')
    ids.one = await itemId('book', 'Jane Writer/One Track')
    ids.show = await itemId('podcast', 'Feed Show')

    // Chapters that match the tracks (so episodes take chapter titles), a series and a collection. The two-track
    // book's cover came from its folder.
    const two = await both('GET', (s) => `/api/items/${ids.two[s]}?expanded=1`)
    expect(two.t.body.media.coverPath).toBeTruthy()
    const chapters = (two.t.body.media.tracks as any[]).map((t, i) => ({
      id: i,
      start: t.startOffset,
      end: t.startOffset + t.duration,
      title: `Chapter ${i + 1}`
    }))
    const chaptersSet = await both(
      'POST',
      (s) => `/api/items/${ids.two[s]}/chapters`,
      () => ({ chapters })
    )
    expect([chaptersSet.t.status, chaptersSet.m.status]).toEqual([200, 200])
    for (const [id, seq] of [
      [ids.two, '1'],
      [ids.one, '2']
    ] as const) {
      const r = await both(
        'PATCH',
        (s) => `/api/items/${id[s]}/media`,
        () => ({ metadata: { series: [{ name: 'Feed Saga', sequence: seq }], description: `Book ${seq}.`, explicit: seq === '2' } })
      )
      expect([r.t.status, r.m.status]).toEqual([200, 200])
    }
    const series = await both('GET', (s) => `/api/items/${ids.two[s]}?expanded=1`)
    learnEntities(series.t.body, series.m.body)
    ids.series = {
      theirs: series.t.body.media.metadata.series[0].id,
      mine: series.m.body.media.metadata.series[0].id
    }
    aliases.set(ids.series.theirs, 'series').set(ids.series.mine, 'series')
    const collection = await both(
      'POST',
      () => '/api/collections',
      (s) => ({
        libraryId: libs[s].book,
        name: 'Feed Collection',
        description: 'Two books.',
        books: [ids.one[s], ids.two[s]]
      })
    )
    ids.collection = {
      theirs: collection.t.body.id,
      mine: collection.m.body.id
    }
    aliases.set(ids.collection.theirs, 'collection').set(ids.collection.mine, 'collection')
  }, 600_000)

  afterAll(async () => {
    if (details) {
      const feeds = await theirs('GET', '/api/feeds')
      for (const f of feeds.body?.feeds ?? []) if (String(f.slug).startsWith('contract-')) await theirs('POST', `/api/feeds/${f.id}/close`)
      for (const id of shareIds) await theirs('DELETE', `/api/share/mediaitem/${id}`)
      if (ids.collection.theirs) await theirs('DELETE', `/api/collections/${ids.collection.theirs}`)
      for (const id of Object.values(libs.theirs)) if (id) await theirs('DELETE', `/api/libraries/${id}`)
    }
    await ours?.close()
    spawnSync('docker', ['exec', container, 'rm', '-rf', '/feedfix'], {
      env: dockerEnv
    })
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }, 120_000)

  it('refuses bad open requests', async () => {
    const body = { serverAddress: SERVER_ADDRESS, slug: 'contract-bad' }
    sameResponse(
      await both(
        'POST',
        () => '/api/feeds/item/nope/open',
        () => body
      ),
      'unknown item'
    )
    sameResponse(
      await both(
        'POST',
        () => '/api/feeds/collection/nope/open',
        () => body
      ),
      'unknown collection'
    )
    sameResponse(
      await both(
        'POST',
        () => '/api/feeds/series/nope/open',
        () => body
      ),
      'unknown series'
    )
    for (const bad of [{}, { slug: 'x' }, { serverAddress: 'x', slug: 3 }]) {
      sameResponse(
        await both(
          'POST',
          (s) => `/api/feeds/item/${ids.two[s]}/open`,
          () => bad
        ),
        `item ${JSON.stringify(bad)}`
      )
      sameResponse(
        await both(
          'POST',
          (s) => `/api/feeds/collection/${ids.collection[s]}/open`,
          () => bad
        ),
        `collection ${JSON.stringify(bad)}`
      )
    }
    sameResponse(await both('POST', () => '/api/feeds/nope/close'), 'close unknown')
    sameResponse(await both('GET', () => '/feed/contract-nope'), 'unknown feed xml')
  })

  it('opens feeds and lists them', async () => {
    // Socket clients see each feed open.
    const events: Record<Side, string[]> = { theirs: [], mine: [] }
    await ours.app.listen({ port: 0, host: '127.0.0.1' })
    const myUrl = `http://127.0.0.1:${(ours.app.server.address() as AddressInfo).port}`
    const clients = await Promise.all(
      (
        [
          ['theirs', details.url],
          ['mine', myUrl]
        ] as const
      ).map(async ([side, url]) => {
        const client = io(url, { transports: ['websocket'], forceNew: true })
        client.on('rss_feed_open', (d: unknown) => events[side].push(JSON.stringify(['open', d])))
        client.on('rss_feed_closed', (d: unknown) => events[side].push(JSON.stringify(['closed', d])))
        await new Promise<void>((resolve) => client.on('init', () => resolve()).emit('auth', token))
        return client
      })
    )

    const opens: [string, (s: Side) => string, Record<string, unknown>][] = [
      [
        'item',
        (s) => `/api/feeds/item/${ids.two[s]}/open`,
        {
          slug: 'contract-item',
          metadataDetails: {
            preventIndexing: false,
            ownerName: 'Owner',
            ownerEmail: 'o@example.com'
          }
        }
      ],
      ['podcast', (s) => `/api/feeds/item/${ids.show[s]}/open`, { slug: 'contract-show', metadataDetails: { ownerName: 7 } }],
      ['collection', (s) => `/api/feeds/collection/${ids.collection[s]}/open`, { slug: 'contract-collection' }],
      ['series', (s) => `/api/feeds/series/${ids.series[s]}/open`, { slug: 'contract-series' }]
    ]
    try {
      for (const [label, url, extra] of opens) {
        const r = await both('POST', url, () => ({
          serverAddress: SERVER_ADDRESS,
          ...extra
        }))
        for (const side of [r.t.body, r.m.body]) if (side?.feed?.id) aliases.set(side.feed.id, `feed:${extra.slug}`)
        sameResponse(r, `open ${label}`)
        expect(r.t.status, label).toBe(200)
      }
      sameResponse(
        await both(
          'POST',
          (s) => `/api/feeds/item/${ids.one[s]}/open`,
          () => ({ serverAddress: SERVER_ADDRESS, slug: 'contract-item' })
        ),
        'slug in use'
      )
      sameResponse(await learnFeeds(), 'feeds')

      await sleep(500)
    } finally {
      for (const c of clients) c.close()
    }
    expect(events.mine.map(normaliseText)).toEqual(events.theirs.map(normaliseText))
    expect(events.theirs.length).toBe(4)
  }, 60_000)

  it('serves the feed XML, cover and audio', async () => {
    for (const slug of ['contract-item', 'contract-show', 'contract-collection', 'contract-series']) {
      const r = {
        t: await feedXml('theirs', slug),
        m: await feedXml('mine', slug)
      }
      expect(r.m.status, slug).toBe(r.t.status)
      expect(r.m.type, slug).toBe(r.t.type)
      expect(normaliseText(r.m.body), slug).toBe(normaliseText(titleAsAuthor(r.t.body)))
      expect(r.t.body).toContain('<enclosure')
      if (slug === 'contract-item') expect(r.t.body).toContain('Chapter 2')
    }
    const feeds = await both('GET', () => '/api/feeds')
    const item = (body: any) => body.feeds.find((f: any) => f.slug === 'contract-item')
    const t = item(feeds.t.body)
    const m = item(feeds.m.body)
    const cover = {
      t: await theirs('GET', t.meta.imageUrl),
      m: await mine('GET', m.meta.imageUrl)
    }
    expect([cover.m.status, cover.m.type, cover.m.length]).toEqual([cover.t.status, cover.t.type, cover.t.length])
    expect(cover.t.status).toBe(200)
    const audio = {
      t: await theirs('GET', t.episodes[0].enclosure.url),
      m: await mine('GET', m.episodes[0].enclosure.url)
    }
    expect([audio.m.status, audio.m.type, audio.m.length]).toEqual([audio.t.status, audio.t.type, audio.t.length])
    expect(audio.t.status).toBe(200)
    for (const url of ['/feed/contract-item/item/nope/media.mp3', '/feed/contract-show/cover.jpg', '/feed/contract-nope/cover.jpg']) {
      const r = { t: await theirs('GET', url), m: await mine('GET', url) }
      expect(r.m.status, url).toBe(r.t.status)
    }
  })

  it('adds open feeds to items, series, lists, shelves and collections', async () => {
    const withFeed = await both('GET', (s) => `/api/items/${ids.two[s]}?expanded=1&include=rssfeed`)
    sameResponse(withFeed, 'item with feed')
    expect(withFeed.t.body.rssFeed?.feedUrl).toBe('/feed/contract-item')
    sameResponse(await both('GET', (s) => `/api/items/${ids.one[s]}?expanded=1&include=rssfeed`), 'item without feed')
    sameResponse(await both('GET', (s) => `/api/series/${ids.series[s]}?include=rssfeed`), 'series')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/series/${ids.series[s]}?include=rssfeed`), 'library series')
    for (const q of ['include=rssfeed', 'filter=feed-open', 'include=rssfeed&collapseseries=1']) {
      sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/items?${q}&sort=media.metadata.title`), `items ${q}`)
    }
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].podcast}/items?include=rssfeed`), 'podcasts')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/series?include=rssfeed&limit=10`), 'series list')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/personalized?include=rssfeed`), 'shelves')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].podcast}/personalized?include=rssfeed`), 'podcast shelves')
    sameResponse(await both('GET', (s) => `/api/collections/${ids.collection[s]}?include=rssfeed`), 'collection')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/collections?include=rssfeed`), 'library collections')
  })

  it('rebuilds feeds when their entity changes', async () => {
    const before = await theirs('GET', '/feed/contract-item')
    expect(before.body).not.toContain('Two Tracks Renamed')
    await both(
      'PATCH',
      (s) => `/api/items/${ids.two[s]}/media`,
      () => ({ metadata: { title: 'Two Tracks Renamed' } })
    )
    for (const slug of ['contract-item', 'contract-collection', 'contract-series']) {
      const r = {
        t: await feedXml('theirs', slug),
        m: await feedXml('mine', slug)
      }
      expect(normaliseText(r.m.body), slug).toBe(normaliseText(titleAsAuthor(r.t.body)))
      if (slug === 'contract-item') expect(r.t.body).toContain('Two Tracks Renamed')
    }
    // A book leaving the collection drops its episodes.
    await both('DELETE', (s) => `/api/collections/${ids.collection[s]}/book/${ids.one[s]}`)
    const r = {
      t: await feedXml('theirs', 'contract-collection'),
      m: await feedXml('mine', 'contract-collection')
    }
    expect(normaliseText(r.m.body)).toBe(normaliseText(titleAsAuthor(r.t.body)))
    const feeds = await learnFeeds()
    sameResponse(feeds, 'feeds after rebuilding')
    const collectionFeed = feeds.t.body.feeds.find((f: any) => f.slug === 'contract-collection')
    expect(collectionFeed.episodes.length).toBe(2)
    expect(collectionFeed.meta.title).toBe('Feed Collection')
  })

  it('closes feeds', async () => {
    const feeds = await both('GET', () => '/api/feeds')
    const byslug = (body: any, slug: string) => body.feeds.find((f: any) => f.slug === slug).id
    sameResponse(await both('POST', (s) => `/api/feeds/${byslug(s === 'theirs' ? feeds.t.body : feeds.m.body, 'contract-item')}/close`), 'close item feed')
    // Deleting the collection closes its feed.
    sameResponse(await both('DELETE', (s) => `/api/collections/${ids.collection[s]}`), 'delete collection')
    ids.collection = { theirs: '', mine: '' }
    sameResponse(await both('GET', () => '/api/feeds'), 'feeds after closing')
    sameResponse(await both('GET', () => '/feed/contract-item'), 'closed feed xml')
  })

  // ---------- Shares ----------

  const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0'
  /** A public request with the share cookie (if any): status, type, body, cookie set and length. */
  async function pub(side: Side, method: string, url: string, o: { cookie?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = { 'user-agent': UA, ...(o.cookie ? { cookie: `share_session_id=${o.cookie}` } : {}) }
    if (o.body !== undefined) headers['content-type'] = 'application/json'
    if (side === 'theirs') {
      const r = await fetch(`${details.url}${url}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined })
      const buf = Buffer.from(await r.arrayBuffer())
      const type = r.headers.get('content-type') ?? ''
      const text = buf.toString('utf8')
      return {
        status: r.status,
        type,
        length: buf.length,
        setCookie: r.headers.get('set-cookie') ?? '',
        disposition: r.headers.get('content-disposition') ?? '',
        body: text && type.includes('json') ? JSON.parse(text) : text
      }
    }
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: { host, ...headers },
      ...(o.body !== undefined ? { payload: JSON.stringify(o.body) } : {})
    })
    const type = String(r.headers['content-type'] ?? '')
    const setCookie = r.headers['set-cookie']
    return {
      status: r.statusCode,
      type,
      length: r.rawPayload.length,
      setCookie: Array.isArray(setCookie) ? setCookie.join(', ') : (setCookie ?? ''),
      disposition: String(r.headers['content-disposition'] ?? ''),
      body: r.body && type.includes('json') ? r.json() : r.body
    }
  }
  const cookieOf = (setCookie: string) => /share_session_id=([^;]*)/.exec(setCookie)?.[1] ?? ''
  /** A share page's JSON, without what only the request decides (the device's address and ids). */
  function sharePage(body: any) {
    if (!body?.playbackSession) return body
    const { id: _id, deviceInfo, ...session } = body.playbackSession
    const { id: _did, deviceId: _dev, ipAddress: _ip, ...device } = deviceInfo ?? {}
    return { ...body, playbackSession: { ...session, deviceInfo: device } }
  }
  const bookShare = (s: Side, slug: string, extra: Record<string, unknown> = {}) => ({
    slug,
    mediaItemType: 'book',
    mediaItemId: aliasMedia(s, ids.two),
    expiresAt: 0,
    ...extra
  })
  const mediaIds = { two: { theirs: '', mine: '' }, one: { theirs: '', mine: '' }, episode: { theirs: '', mine: '' } }
  const aliasMedia = (s: Side, item: Record<Side, string>) => (item === ids.two ? mediaIds.two[s] : mediaIds.one[s])

  it('creates shares', async () => {
    for (const key of ['two', 'one'] as const) {
      const r = await both('GET', (s) => `/api/items/${ids[key][s]}`)
      mediaIds[key] = { theirs: r.t.body.media.id, mine: r.m.body.media.id }
    }
    const show = await both('GET', (s) => `/api/items/${ids.show[s]}?expanded=1`)
    mediaIds.episode = { theirs: show.t.body.media.episodes[0].id, mine: show.m.body.media.episodes[0].id }

    const events: Record<Side, string[]> = { theirs: [], mine: [] }
    if (!ours.app.server.listening) await ours.app.listen({ port: 0, host: '127.0.0.1' })
    const myUrl = `http://127.0.0.1:${(ours.app.server.address() as AddressInfo).port}`
    const clients = await Promise.all(
      (
        [
          ['theirs', details.url],
          ['mine', myUrl]
        ] as const
      ).map(async ([side, url]) => {
        const client = io(url, { transports: ['websocket'], forceNew: true })
        for (const e of ['share_open', 'share_closed']) client.on(e, (d: unknown) => events[side].push(JSON.stringify([e, d])))
        await new Promise<void>((resolve) => client.on('init', () => resolve()).emit('auth', token))
        return client
      })
    )
    try {
      const bad: [string, (s: Side) => unknown][] = [
        ['no slug', (s) => bookShare(s, ' ')],
        ['no type', (s) => ({ ...bookShare(s, 'contract-x'), mediaItemType: undefined })],
        ['no expiry', (s) => ({ ...bookShare(s, 'contract-x'), expiresAt: undefined })],
        ['negative expiry', (s) => bookShare(s, 'contract-x', { expiresAt: -5 })],
        ['bad type', (s) => bookShare(s, 'contract-x', { mediaItemType: 'podcast' })],
        ['unknown book', () => ({ slug: 'contract-x', mediaItemType: 'book', mediaItemId: 'nope', expiresAt: 0 })]
      ]
      for (const [label, body] of bad) sameResponse(await both('POST', () => '/api/share/mediaitem', body), `create ${label}`)
      const creates: [string, (s: Side) => unknown][] = [
        ['contract-share-two', (s) => bookShare(s, 'contract-share-two', { isDownloadable: true })],
        [
          'contract-share-one',
          (s) => ({ slug: 'contract-share-one', mediaItemType: 'book', mediaItemId: mediaIds.one[s], expiresAt: Date.now() + 3600_000, isDownloadable: false })
        ],
        [
          'contract-share-episode',
          (s) => ({ slug: 'contract-share-episode', mediaItemType: 'podcastEpisode', mediaItemId: mediaIds.episode[s], expiresAt: '' })
        ]
      ]
      for (const [slug, body] of creates) {
        const r = await both('POST', () => '/api/share/mediaitem', body)
        expect(r.t.status, slug).toBe(201)
        aliases.set(r.t.body.id, `share:${slug}`).set(r.m.body.id, `share:${slug}`)
        shareIds.push(r.t.body.id)
        sameResponse(r, `create ${slug}`)
      }
      sameResponse(
        await both(
          'POST',
          () => '/api/share/mediaitem',
          (s) => bookShare(s, 'contract-share-again')
        ),
        'already shared'
      )
      sameResponse(
        await both(
          'POST',
          () => '/api/share/mediaitem',
          (s) => ({ ...bookShare(s, 'contract-share-two'), mediaItemId: mediaIds.episode[s], mediaItemType: 'podcastEpisode' })
        ),
        'slug in use'
      )
      await sleep(500)
    } finally {
      for (const c of clients) c.close()
    }
    expect(events.mine.map((e) => normaliseText(JSON.stringify(normalise(JSON.parse(e)))))).toEqual(
      events.theirs.map((e) => normaliseText(JSON.stringify(normalise(JSON.parse(e)))))
    )
    expect(events.theirs.length).toBe(3)
  }, 60_000)

  it('adds open shares to items, lists and shelves', async () => {
    const r = await both('GET', (s) => `/api/items/${ids.two[s]}?expanded=1&include=share`)
    sameResponse(r, 'item with share')
    expect(r.t.body.mediaItemShare?.slug).toBe('contract-share-two')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/items?include=share&sort=media.metadata.title`), 'items with shares')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/items?filter=share-open&sort=media.metadata.title`), 'share-open filter')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/personalized?include=share`), 'shelves with shares')
  })

  it('serves the public share page, tracks, cover, download and progress', async () => {
    const page = {
      t: await pub('theirs', 'GET', '/public/share/contract-share-two?t=10'),
      m: await pub('mine', 'GET', '/public/share/contract-share-two?t=10')
    }
    expect(page.m.status).toBe(page.t.status)
    expect(page.t.status).toBe(200)
    same(sharePage(page.m.body), sharePage(page.t.body), 'share page')
    expect(page.t.body.playbackSession.currentTime).toBe(10)
    const cookie = { theirs: cookieOf(page.t.setCookie), mine: cookieOf(page.m.setCookie) }
    expect(cookie.mine).toMatch(/^[0-9a-f-]{36}$/)
    expect(page.m.setCookie.replace(cookie.mine, 'ID').replace(/Expires=[^;]*/, 'Expires=X')).toBe(
      page.t.setCookie.replace(cookie.theirs, 'ID').replace(/Expires=[^;]*/, 'Expires=X')
    )

    const both2 = async (method: string, url: string, o: { cookie?: Record<Side, string>; body?: unknown } = {}) => ({
      t: await pub('theirs', method, url, { cookie: o.cookie?.theirs, body: o.body }),
      m: await pub('mine', method, url, { cookie: o.cookie?.mine, body: o.body })
    })
    const again = await both2('GET', '/public/share/contract-share-two', { cookie })
    same(sharePage(again.m.body), sharePage(again.t.body), 'same session again')
    expect(again.t.body.playbackSession.id).toBe(page.t.body.playbackSession.id)
    for (const [label, url, o] of [
      ['track', '/public/share/contract-share-two/track/1', { cookie }],
      ['track 2', '/public/share/contract-share-two/track/2', { cookie }],
      ['missing track', '/public/share/contract-share-two/track/9', { cookie }],
      ['cover', '/public/share/contract-share-two/cover', { cookie }],
      ['no cookie', '/public/share/contract-share-two/cover', {}],
      [
        'unknown session',
        '/public/share/contract-share-two/track/1',
        { cookie: { theirs: '4a4c8e3c-6a1f-4c1e-9a55-2b5d7e9f0a11', mine: '4a4c8e3c-6a1f-4c1e-9a55-2b5d7e9f0a11' } }
      ],
      ['unknown share', '/public/share/contract-nope/track/1', { cookie }],
      ['other share', '/public/share/contract-share-one/download', { cookie }]
    ] as const) {
      const r = await both2('GET', url, o as { cookie?: Record<Side, string> })
      expect([r.m.status, r.m.type, r.m.length, r.m.body.length > 200 ? 'binary' : r.m.body], label).toEqual([
        r.t.status,
        r.t.type,
        r.t.length,
        r.t.body.length > 200 ? 'binary' : r.t.body
      ])
    }
    const zip = await both2('GET', '/public/share/contract-share-two/download', { cookie })
    expect([zip.m.status, zip.m.type, zip.m.disposition]).toEqual([zip.t.status, zip.t.type, zip.t.disposition])
    expect(zip.t.status).toBe(200)

    for (const body of [{}, { currentTime: -1 }, { currentTime: 'x' }, { currentTime: 25 }, { currentTime: 9999 }]) {
      const r = await both2('PATCH', '/public/share/contract-share-two/progress', { cookie, body })
      expect([r.m.status, r.m.body], JSON.stringify(body)).toEqual([r.t.status, r.t.body])
    }
    const after = await both2('GET', '/public/share/contract-share-two', { cookie })
    same(sharePage(after.m.body), sharePage(after.t.body), 'after progress')
    expect(after.t.body.playbackSession.currentTime).toBe(80)

    // A share that isn't downloadable, an episode share (not playable from a share), a bad cookie and an unknown share.
    const one = await both2('GET', '/public/share/contract-share-one')
    same(sharePage(one.m.body), sharePage(one.t.body), 'share one')
    const oneCookie = { theirs: cookieOf(one.t.setCookie), mine: cookieOf(one.m.setCookie) }
    const denied = await both2('GET', '/public/share/contract-share-one/download', { cookie: oneCookie })
    expect([denied.m.status, denied.m.body]).toEqual([denied.t.status, denied.t.body])
    for (const [label, url, c] of [
      ['episode share', '/public/share/contract-share-episode', undefined],
      ['bad cookie', '/public/share/contract-nope', { theirs: 'not-a-uuid', mine: 'not-a-uuid' }],
      ['unknown', '/public/share/contract-nope', undefined]
    ] as const) {
      const r = await both2('GET', url, { cookie: c })
      expect([r.m.status, r.m.body, r.m.setCookie.replace(/Expires=[^;]*/, '')], label).toEqual([
        r.t.status,
        r.t.body,
        r.t.setCookie.replace(/Expires=[^;]*/, '')
      ])
    }
  })

  it('deletes shares', async () => {
    const created = await both('GET', (s) => `/api/items/${ids.one[s]}?expanded=1&include=share`)
    sameResponse(await both('DELETE', (s) => `/api/share/mediaitem/${created[s === 'theirs' ? 't' : 'm'].body.mediaItemShare.id}`), 'delete share')
    sameResponse(await both('DELETE', () => '/api/share/mediaitem/nope'), 'delete unknown')
    sameResponse(await both('GET', (s) => `/api/items/${ids.one[s]}?expanded=1&include=share`), 'item after delete')
    const r = { t: await pub('theirs', 'GET', '/public/share/contract-share-one'), m: await pub('mine', 'GET', '/public/share/contract-share-one') }
    expect([r.m.status, r.m.body]).toEqual([r.t.status, r.t.body])
  })
})
