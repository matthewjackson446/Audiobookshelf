import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import type http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { io } from 'socket.io-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'
import { absDb, absDetails } from './dual.js'

/**
 * Metadata providers and matching against the official server. providerServer.cjs answers for Audible, Audnexus,
 * Google Books, Open Library, iTunes, FantLab and AudiobookCovers as an HTTPS proxy (the container's HTTPS_PROXY,
 * set by e2e/start-abs.sh, and ours here), is a custom metadata provider, and serves the images. Both servers get
 * libraries over copies of the same few books, then search, quick match (one item, a batch and a whole library),
 * match an author, stream a cover search and look for covers while scanning.
 */
const run = process.env.CONTRACT_METADATA === '1' && !!absDb
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const docker = (...args: string[]) => execFileSync('docker', args, { env: dockerEnv, encoding: 'utf8' })
const THEIR_IMAGES = 'http://feeds.shelf.test:8098'
const THEIR_CUSTOM = 'http://127.0.0.1:8098/custom'
type Side = 'theirs' | 'mine'

describe.skipIf(!run)('metadata contract', () => {
  let details: ReturnType<typeof absDetails>
  let ours: TestServer
  let dir: string
  let mediaRoot: string
  let metadataRoot: string
  let providerServer: http.Server
  let myBase = ''
  let myPort = 0
  let token = ''
  let originalCoverProvider = 'google'
  const libs = { theirs: { book: '', podcast: '' }, mine: { book: '', podcast: '' } }
  const custom = { theirs: '', mine: '' }
  const aliases = new Map<string, string>()

  async function theirs(method: string, url: string, body?: unknown) {
    const r = await fetch(`${details.url}${url}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const text = await r.text()
    const type = r.headers.get('content-type') ?? ''
    return { status: r.status, type, body: text && type.includes('json') ? JSON.parse(text) : text }
  }
  async function mine(method: string, url: string, body?: unknown) {
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    const type = String(r.headers['content-type'] ?? '')
    return { status: r.statusCode, type, body: r.body && type.includes('json') ? r.json() : r.body }
  }
  async function both(method: string, url: (side: Side) => string, body?: (side: Side) => unknown) {
    const [t, m] = await Promise.all([theirs(method, url('theirs'), body?.('theirs')), mine(method, url('mine'), body?.('mine'))])
    return { t, m }
  }

  const TIME_KEYS = new Set(['addedAt', 'updatedAt', 'createdAt', 'lastScan', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'lastUpdate'])
  function normalise(v: any, key = ''): any {
    if (key === 'ino') return 'ino'
    if (typeof v === 'string') {
      if (aliases.has(v)) return aliases.get(v)
      if (TIME_KEYS.has(key) && /^\d{4}-\d\d-\d\dT/.test(v)) return 'time'
      let s = v
      for (const b of [THEIR_CUSTOM, `${myBase}/custom`, THEIR_IMAGES, THEIR_IMAGES.replace('http:', 'https:'), myBase, myBase.replace('http:', 'https:')]) s = s.split(b).join('BASE')
      if (s.startsWith(mediaRoot)) s = s.slice(mediaRoot.length)
      if (s.startsWith(metadataRoot)) s = '/metadata' + s.slice(metadataRoot.length)
      if (key === 'contentUrl') s = s.replace(/\/file\/[^/]+$/, '/file/ino')
      for (const [k, name] of aliases) if (k.length >= 8 && s.includes(k)) s = s.split(k).join(name)
      return s
    }
    if (typeof v === 'number' && TIME_KEYS.has(key)) return 'time'
    if (Array.isArray(v)) return v.map((x) => normalise(x, key))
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
      for (const s of v.series ?? []) if (s?.id && s.name) aliases.set(s.id, `series:${s.name}`)
      for (const e of v.episodes ?? []) if (e?.id && e.audioFile) aliases.set(e.id, `episode:${e.audioFile.metadata.filename}`)
      for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x)
    }
    values.forEach(walk)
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
  async function scanBoth(kind: 'book' | 'podcast') {
    const since = Date.now() - 1000
    expect((await theirs('POST', `/api/libraries/${libs.theirs[kind]}/scan`)).status).toBe(200)
    expect((await mine('POST', `/api/libraries/${libs.mine[kind]}/scan`)).status).toBe(200)
    await Promise.all([waitForScan(theirs, libs.theirs[kind], since), waitForScan(mine, libs.mine[kind], since)])
  }
  const listUrl = (id: string) => `/api/libraries/${id}/items?minified=0&sort=media.metadata.title`
  async function itemIds(kind: 'book' | 'podcast', relPath: string) {
    const t = (await theirs('GET', listUrl(libs.theirs[kind]))).body.results as any[]
    const m = (await mine('GET', listUrl(libs.mine[kind]))).body.results as any[]
    const ti = t.find((i) => i.relPath === relPath)
    const mi = m.find((i) => i.relPath === relPath)
    aliases.set(ti.id, `item:${relPath}`).set(mi.id, `item:${relPath}`)
    aliases.set(ti.media.id, `media:${relPath}`).set(mi.media.id, `media:${relPath}`)
    return { theirs: ti.id as string, mine: mi.id as string }
  }
  async function expandedBoth(ids: Record<Side, string>) {
    const r = await both('GET', (s) => `/api/items/${ids[s]}?expanded=1&include=authors`)
    learnEntities(r.t.body, r.m.body)
    for (const side of [r.t.body, r.m.body]) for (const lf of side.libraryFiles ?? []) aliases.set(lf.ino, `ino:${lf.metadata.relPath}`)
    return r
  }
  /** Sets each side's custom provider id in a URL or body. */
  const withCustom = (s: Side, text: string) => text.split('CUSTOM').join(`custom-${custom[s]}`)

  beforeAll(async () => {
    details = absDetails()
    const login = await (
      await fetch(`${details.url}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
        body: JSON.stringify({ username: details.username, password: details.password })
      })
    ).json()
    token = login.user.accessToken

    // Books and a podcast from the e2e audio, and the images, made in the container; the provider server runs there
    // (its HTTPS_PROXY) and here.
    docker(
      'exec',
      container,
      'sh',
      '-c',
      `set -e; rm -rf /matchfix; mkdir -p /matchfix/img /matchfix/podcasts/Some\\ Show
       src="/audiobooks/Jane Writer/A Standalone Tale/01.mp3"
       for b in "Jane Writer/The First Lantern" "Jane Writer/The Second Lantern" "Jane Writer/Second Lantern" "Sam Author/Quiet Rivers" "Nobody/Mystery Book"; do mkdir -p "/matchfix/books/$b"; cp "$src" "/matchfix/books/$b/01.mp3"; done
       cp "/podcasts/The Test Show/Episode 1.mp3" "/matchfix/podcasts/Some Show/ep1.mp3"
       for f in cover author small 100x100bb; do ffmpeg -loglevel error -f lavfi -i color=c=navy:s=48x48 -frames:v 1 /matchfix/img/$f.jpg; done
       for f in alt author; do ffmpeg -loglevel error -f lavfi -i color=c=olive:s=48x48 -frames:v 1 /matchfix/img/$f.png; done`
    )
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-metadata-'))
    mediaRoot = path.join(dir, 'media').replace(/\\/g, '/')
    metadataRoot = path.join(dir, 'metadata').replace(/\\/g, '/')
    fs.mkdirSync(mediaRoot, { recursive: true })
    docker('cp', `${container}:/matchfix`, `${mediaRoot}/matchfix`)
    docker('cp', path.resolve('test/contract/providerServer.cjs'), `${container}:/matchfix/providerServer.cjs`)
    docker('exec', '-d', container, 'sh', '-c', `node /matchfix/providerServer.cjs 8098 /matchfix/img ${THEIR_IMAGES} & echo $! > /matchfix/server.pid; wait`)

    const { createProviderServer } = createRequire(import.meta.url)('./providerServer.cjs') as { createProviderServer(folder: string, imageBase: string): http.Server }
    const probe = createProviderServer('.', '')
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    myPort = (probe.address() as AddressInfo).port
    await new Promise((r) => probe.close(r))
    myBase = `http://127.0.0.1:${myPort}`
    providerServer = createProviderServer(`${mediaRoot}/matchfix/img`, myBase)
    await new Promise<void>((r) => providerServer.listen(myPort, '127.0.0.1', r))
    for (let i = 0; i < 40 && spawnSync('docker', ['exec', container, 'wget', '-q', '-O', '/dev/null', `${THEIR_IMAGES}/img/cover.jpg`], { env: dockerEnv }).status !== 0; i++) await sleep(250)

    const tools = path.resolve('test/contract/tools')
    process.env.SHIM_CONTAINER = container
    process.env.SHIM_LOCAL_ROOT = mediaRoot
    process.env.SHIM_REMOTE_ROOT = ''
    process.env.SSRF_REQUEST_FILTER_WHITELIST = '127.0.0.1'
    process.env.HTTPS_PROXY = myBase
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    ours = await startTestServer(
      { METADATA_PATH: metadataRoot, CONFIG_PATH: dir, FFPROBE_PATH: path.join(tools, 'ffprobe.mjs'), FFMPEG_PATH: path.join(tools, 'ffmpeg.mjs') },
      db
    )
    originalCoverProvider = (await theirs('GET', '/api/settings')).body?.serverSettings?.scannerCoverProvider ?? 'google'

    for (const kind of ['book', 'podcast'] as const) {
      const sub = kind === 'book' ? 'books' : 'podcasts'
      const body = (root: string) => ({ name: `Match ${sub}`, folders: [{ fullPath: `${root}/matchfix/${sub}` }], mediaType: kind })
      const t = await theirs('POST', '/api/libraries', body(''))
      const m = await mine('POST', '/api/libraries', body(mediaRoot))
      libs.theirs[kind] = t.body.id
      libs.mine[kind] = m.body.id
      aliases.set(t.body.id, `library:${kind}`).set(m.body.id, `library:${kind}`)
      aliases.set(t.body.folders[0].id, `folder:${kind}`).set(m.body.folders[0].id, `folder:${kind}`)
      await scanBoth(kind)
    }
  }, 600_000)

  afterAll(async () => {
    for (const id of Object.values(libs.theirs)) if (id) await theirs('DELETE', `/api/libraries/${id}`)
    if (custom.theirs) await theirs('DELETE', `/api/custom-metadata-providers/${custom.theirs}`)
    if (details) await theirs('PATCH', '/api/settings', { scannerFindCovers: false, scannerCoverProvider: originalCoverProvider })
    await ours?.close()
    await new Promise((r) => (providerServer ? providerServer.close(r) : r(null)))
    spawnSync('docker', ['exec', container, 'sh', '-c', 'kill $(cat /matchfix/server.pid) 2>/dev/null; rm -rf /matchfix'], { env: dockerEnv })
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('adds custom metadata providers and lists the providers', async () => {
    for (const body of [{ name: 'x', url: 'http://x' }, { name: 'x', url: 'not a url', mediaType: 'book' }, {}]) {
      sameResponse(await both('POST', () => '/api/custom-metadata-providers', () => body), `invalid ${JSON.stringify(body)}`)
    }
    const created = await both(
      'POST',
      () => '/api/custom-metadata-providers',
      (s) => ({ name: 'Contract Provider', url: s === 'theirs' ? THEIR_CUSTOM : `${myBase}/custom`, mediaType: 'book', authHeaderValue: 'Bearer shelf-test' })
    )
    custom.theirs = created.t.body.provider.id
    custom.mine = created.m.body.provider.id
    aliases.set(custom.theirs, 'provider').set(custom.mine, 'provider')
    sameResponse(created, 'created provider')
    sameResponse(await both('GET', () => '/api/custom-metadata-providers'), 'providers')
    sameResponse(await both('GET', () => '/api/search/providers'), 'search providers')
    sameResponse(await both('DELETE', () => '/api/custom-metadata-providers/nope'), 'delete unknown')
  })

  it('searches every book provider the same way', async () => {
    const lantern = await itemIds('book', 'Jane Writer/The Second Lantern')
    const queries = [
      'provider=audible&title=The%20Second%20Lantern&author=Jane%20Writer',
      'provider=audible.uk&title=The%20First%20Lantern',
      'provider=audible&title=B0LANTERN1',
      'provider=audible&title=Jane%20Writer%20-%20The%20Second%20Lantern%20(Unabridged)',
      'provider=audible&title=Nothing%20Here&author=Nobody',
      'provider=google&title=Quiet%20Rivers&author=Sam%20Author',
      'title=The%20First%20Lantern',
      'provider=openlibrary&title=Quiet%20Rivers&author=Sam%20Author',
      'provider=itunes&title=Lantern',
      'provider=fantlab&title=Quiet%20Rivers',
      'provider=audiobookcovers&title=Quiet%20Rivers',
      'provider=CUSTOM&title=Quiet%20Rivers&author=Sam',
      'provider=CUSTOM&title=malformed',
      'provider=audible&title=x&id=nope',
      'title=a&title=b',
      'provider=google'
    ]
    const counts: number[] = []
    for (const q of queries) {
      const r = await both('GET', (s) => withCustom(s, `/api/search/books?${q}`))
      sameResponse(r, `search ${q}`)
      counts.push(Array.isArray(r.t.body) ? r.t.body.length : -1)
    }
    // The canned providers did answer (so this is not two servers failing alike).
    expect(counts).toEqual([2, 1, 1, 2, 0, 1, 1, 2, 1, 0, 1, 1, 0, -1, -1, 0])
    sameResponse(await both('GET', (s) => `/api/search/books?provider=audible&title=The%20Second%20Lantern&author=Jane%20Writer&id=${lantern[s]}`), 'search with item')
  }, 120_000)

  it('finds covers, authors and chapters the same way', async () => {
    const queries = [
      '/api/search/covers?title=The%20First%20Lantern&author=Jane%20Writer&provider=best',
      '/api/search/covers?title=The%20First%20Lantern&author=Jane%20Writer&provider=all',
      '/api/search/covers?title=Quiet%20Rivers&provider=audiobookcovers',
      '/api/search/covers?title=Quiet%20Rivers&provider=CUSTOM',
      '/api/search/covers?title=Matched&podcast=1',
      '/api/search/covers?title=&podcast=1',
      '/api/search/covers',
      '/api/search/authors?q=Jane%20Writer',
      '/api/search/authors?q=Zed',
      '/api/search/authors',
      '/api/search/chapters?asin=B0LANTERN1',
      '/api/search/chapters?asin=b0lantern1&region=UK',
      '/api/search/chapters?asin=B0LANTERN9',
      '/api/search/chapters?asin=short',
      '/api/search/chapters',
      '/api/search/chapters?asin=B0LANTERN1&region=a&region=b'
    ]
    for (const q of queries) sameResponse(await both('GET', (s) => withCustom(s, q)), q)
  }, 120_000)

  it('quick matches books and a podcast', async () => {
    const first = await itemIds('book', 'Jane Writer/The First Lantern')
    const rivers = await itemIds('book', 'Sam Author/Quiet Rivers')
    const mystery = await itemIds('book', 'Nobody/Mystery Book')
    const pod = await itemIds('podcast', 'Some Show')
    await expandedBoth(first)
    await expandedBoth(rivers)
    const steps: [Record<Side, string>, (s: Side) => unknown, string][] = [
      [first, () => ({ provider: 'audible' }), 'audible match'],
      [first, () => ({ provider: 'audible' }), 'audible match again'],
      [first, () => ({ provider: 'audible.uk', overrideCover: true }), 'audible cover override'],
      [mystery, () => ({ provider: 'audible' }), 'no match'],
      [rivers, (s) => ({ provider: `custom-${custom[s]}`, overrideDetails: true }), 'custom override'],
      [rivers, () => ({ provider: 'google', overrideDetails: true, author: 'Sam Author' }), 'google override'],
      [rivers, () => ({ provider: 'openlibrary', title: 'Quiet Rivers' }), 'open library'],
      [pod, () => ({}), 'podcast, by its own title'],
      [pod, () => ({ title: 'Matched Show' }), 'podcast match'],
      [pod, () => ({ title: 'Matched Show', overrideDetails: true }), 'podcast override']
    ]
    const outcomes: unknown[] = []
    for (const [ids, body, label] of steps) {
      const r = await both('POST', (s) => `/api/items/${ids[s]}/match`, body)
      learnEntities(r.t.body, r.m.body)
      sameResponse(r, label)
      outcomes.push(r.t.body.warning ?? r.t.body.updated)
      const after = await expandedBoth(ids)
      sameResponse(after, `${label}: item after`)
    }
    expect(outcomes).toEqual([true, false, true, 'No audible match found', true, true, false, true, false, true])
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/authors`), 'authors after matching')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].book}/series?limit=50`), 'series after matching')
  }, 180_000)

  it('batch quick matches, then matches the rest of the library', async () => {
    const second = await itemIds('book', 'Jane Writer/The Second Lantern')
    const other = await itemIds('book', 'Jane Writer/Second Lantern')
    sameResponse(await both('POST', () => '/api/items/batch/quickmatch', () => ({ libraryItemIds: [] })), 'batch, no ids')
    sameResponse(await both('POST', () => '/api/items/batch/quickmatch', () => ({ libraryItemIds: ['nope'] })), 'batch, unknown ids')
    sameResponse(await both('POST', () => '/api/items/batch/quickmatch', (s) => ({ libraryItemIds: [second[s]], options: { provider: 'audible' } })), 'batch')
    for (let i = 0; i < 60; i++) {
      const r = await both('GET', (s) => `/api/items/${second[s]}`)
      if (r.t.body.media.metadata.asin && r.m.body.media.metadata.asin) break
      await sleep(250)
    }
    sameResponse(await expandedBoth(second), 'batch matched item')

    const settings = await both('PATCH', (s) => `/api/libraries/${libs[s].book}`, () => ({ provider: 'audible', settings: { skipMatchingMediaWithAsin: true } }))
    expect(settings.m.status).toBe(settings.t.status)
    const start = await both('GET', (s) => `/api/libraries/${libs[s].book}/matchall`)
    sameResponse(start, 'match all')
    sameResponse(await both('GET', (s) => `/api/libraries/${libs[s].podcast}/matchall`), 'match all, podcasts')
    for (let i = 0; i < 120; i++) {
      await sleep(500)
      const r = await both('GET', () => '/api/tasks')
      const busy = (b: any) => b.tasks.some((t: any) => t.action === 'library-match-all' && !t.isFinished)
      if (!busy(r.t.body) && !busy(r.m.body)) break
    }
    const matched = await expandedBoth(other)
    expect(matched.t.body.media.metadata.asin).toBe('B0LANTERN3')
    sameResponse(matched, 'matched by match all')
    const lists = await both('GET', (s) => listUrl(libs[s].book))
    learnEntities(lists.t.body, lists.m.body)
    sameResponse(lists, 'library after match all')
  }, 180_000)

  it('matches an author', async () => {
    const authors = await both('GET', (s) => `/api/libraries/${libs[s].book}/authors`)
    learnEntities(authors.t.body, authors.m.body)
    const id = (s: Side) => (s === 'theirs' ? authors.t.body : authors.m.body).authors.find((a: any) => a.name === 'Jane Writer').id
    const sam = (s: Side) => (s === 'theirs' ? authors.t.body : authors.m.body).authors.find((a: any) => a.name === 'Sam Author').id
    for (const [who, body, label] of [
      [id, { q: 'Nobody At All' }, 'not found'],
      [id, { q: 'Jane Writer' }, 'by name'],
      [id, { asin: 'B0AUTHJANE' }, 'by asin, unchanged'],
      [sam, { asin: 'b0authsama', region: 'uk' }, 'by asin'],
      [sam, {}, 'no query']
    ] as const) {
      const r = await both('POST', (s) => `/api/authors/${who(s)}/match`, () => body)
      sameResponse(r, `author ${label}`)
      if (label === 'by name' || label === 'by asin') expect(r.t.body.updated).toBe(true)
    }
    sameResponse(await both('GET', (s) => `/api/authors/${id(s)}?include=items`), 'author after')
  }, 60_000)

  it('streams a cover search over the socket', async () => {
    await ours.app.listen({ port: 0, host: '127.0.0.1' })
    const myUrl = `http://127.0.0.1:${(ours.app.server.address() as AddressInfo).port}`
    async function search(url: string, payloads: any[]) {
      const client = io(url, { transports: ['websocket'], forceNew: true })
      const got: [string, any][] = []
      for (const evt of ['cover_search_result', 'cover_search_complete', 'cover_search_error', 'cover_search_provider_error', 'cover_search_cancelled']) {
        client.on(evt, (d: any) => got.push([evt, d]))
      }
      await new Promise<void>((resolve) => client.on('init', () => resolve()).emit('auth', token))
      for (const p of payloads) client.emit('search_covers', p)
      for (let i = 0; i < 80 && got.filter(([e]) => e === 'cover_search_complete' || e === 'cover_search_error').length < payloads.length; i++) await sleep(100)
      client.close()
      // Providers answer in any order.
      return got.map(([e, d]) => JSON.stringify([e, normalise(d)])).sort()
    }
    const payloads = [
      { requestId: 'r1', title: 'The First Lantern', author: 'Jane Writer', provider: 'best' },
      { requestId: 'r2', title: 'Matched', podcast: true },
      { requestId: 'r3', author: 'No Title' }
    ]
    const [t, m] = await Promise.all([search(details.url, payloads), search(myUrl, payloads)])
    expect(m).toEqual(t)
    expect(t.filter((e) => e.startsWith('["cover_search_result"')).length).toBe(3)
  }, 60_000)

  it('finds a cover online while scanning, when the setting is on', async () => {
    const settings = { scannerFindCovers: true, scannerCoverProvider: 'audiobookcovers' }
    expect((await both('PATCH', () => '/api/settings', () => settings)).m.status).toBe(200)
    docker('exec', container, 'sh', '-c', 'mkdir -p "/matchfix/books/Jane Writer/Lantern Extras" && cp "/matchfix/books/Nobody/Mystery Book/01.mp3" "/matchfix/books/Jane Writer/Lantern Extras/01.mp3"')
    fs.mkdirSync(`${mediaRoot}/matchfix/books/Jane Writer/Lantern Extras`, { recursive: true })
    fs.copyFileSync(`${mediaRoot}/matchfix/books/Nobody/Mystery Book/01.mp3`, `${mediaRoot}/matchfix/books/Jane Writer/Lantern Extras/01.mp3`)
    await scanBoth('book')
    const extras = await itemIds('book', 'Jane Writer/Lantern Extras')
    const r = await expandedBoth(extras)
    expect(r.t.body.media.coverPath).toMatch(/cover\.png$/)
    sameResponse(r, 'scanned with an online cover')
    await both('PATCH', () => '/api/settings', () => ({ scannerFindCovers: false, scannerCoverProvider: originalCoverProvider }))
  }, 120_000)
})
