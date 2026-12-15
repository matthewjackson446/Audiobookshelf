import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import type http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'
import { absDb, absDetails } from './dual.js'

/**
 * Podcasts against the official server: feeds, creating a podcast, episode downloads (ffmpeg tagging), checks for
 * new episodes, episode edits, matching and OPML. feedServer.cjs serves the same feeds inside the official server's
 * container (http://feeds.shelf.test:8099, whitelisted by e2e/start-abs.sh) and beside ours; the episode audio is made
 * there with ffmpeg, which ours borrows through tools/*.mjs.
 */
const run = process.env.CONTRACT_PODCASTS === '1' && !!absDb
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const docker = (...args: string[]) => execFileSync('docker', args, { env: dockerEnv, encoding: 'utf8' })
const THEIR_BASE = 'http://feeds.shelf.test:8099'

const feeds = {
  show: {
    title: 'The Contract Show',
    author: 'Pat Host',
    description: 'A show about <b>parity</b>.',
    episodes: [
      { title: 'Second Contract', subtitle: 'Two', description: '<p>Notes two</p>', date: 'Tue, 02 Jan 2024 10:00:00 GMT', guid: 'cs-2', season: '1', episode: '2', file: 'ep2.mp3' },
      { title: 'First Contract', subtitle: 'One', description: '<p>Notes one</p>', date: 'Mon, 01 Jan 2024 10:00:00 GMT', guid: 'cs-1', season: '1', episode: '1', file: 'ep1.mp3' }
    ] as any[]
  },
  other: {
    title: 'The Other Contract Show',
    author: 'Sam Host',
    description: 'Imported from OPML.',
    episodes: [{ title: 'Other Episode', date: 'Mon, 01 Jan 2024 10:00:00 GMT', guid: 'os-1', episode: '1', file: 'ep1.mp3' }]
  }
}

describe.skipIf(!run)('podcast contract', () => {
  let details: ReturnType<typeof absDetails>
  let ours: TestServer
  let dir: string
  let feedDir: string
  let mediaRoot: string
  let metadataRoot: string
  let feedServer: http.Server
  let myBase = ''
  let token = ''
  const lib = { theirs: '', mine: '', theirsFolder: '', mineFolder: '' }
  const item = { theirs: '', mine: '' }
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
  /** The same request to both servers, with each one's ids and URLs swapped in. */
  async function both(method: string, url: (side: 'theirs' | 'mine') => string, body?: (side: 'theirs' | 'mine') => unknown) {
    const [t, m] = await Promise.all([theirs(method, url('theirs'), body?.('theirs')), mine(method, url('mine'), body?.('mine'))])
    return { t, m }
  }

  const TIME_KEYS = new Set(['addedAt', 'updatedAt', 'createdAt', 'lastScan', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'lastEpisodeCheck', 'lastUpdate'])
  function normalise(v: any, key = ''): any {
    if (key === 'ino') return 'ino'
    if (typeof v === 'string') {
      if (aliases.has(v)) return aliases.get(v)
      let s = v.split(THEIR_BASE).join('FEED').split(myBase).join('FEED')
      if (s.startsWith(mediaRoot)) s = s.slice(mediaRoot.length)
      if (s.startsWith(metadataRoot)) s = '/metadata' + s.slice(metadataRoot.length)
      s = s.replace(/^\/podfix\/(theirs|mine)/, '/podfix/X')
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

  const expandedBoth = async () => {
    const r = await both('GET', (s) => `/api/items/${item[s]}?expanded=1`)
    for (const side of [r.t.body, r.m.body]) for (const ep of side.media.episodes) aliases.set(ep.id, `episode:${ep.title}`)
    return r
  }
  async function untilEpisodes(n: number) {
    for (let i = 0; i < 240; i++) {
      const r = await both('GET', (s) => `/api/items/${item[s]}?expanded=1`)
      const queues = await both('GET', (s) => `/api/libraries/${lib[s]}/episode-downloads`)
      if (r.t.body.media.episodes.length === n && r.m.body.media.episodes.length === n && !queues.t.body.currentDownload && !queues.m.body.currentDownload) return
      await sleep(500)
    }
    throw new Error(`Episodes did not reach ${n}`)
  }
  function writeFeeds() {
    fs.writeFileSync(path.join(feedDir, 'feeds.json'), JSON.stringify(feeds))
    docker('cp', path.join(feedDir, 'feeds.json'), `${container}:/feedfix/feeds.json`)
  }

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

    // Episode audio and a cover, made in the container; the feed server runs there and here.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-podcasts-'))
    feedDir = path.join(dir, 'feedfix')
    mediaRoot = path.join(dir, 'media').replace(/\\/g, '/')
    metadataRoot = path.join(dir, 'metadata').replace(/\\/g, '/')
    fs.mkdirSync(`${mediaRoot}/podfix/mine`, { recursive: true })
    docker(
      'exec',
      container,
      'sh',
      '-c',
      `set -e; rm -rf /feedfix /podfix; mkdir -p /feedfix /podfix/theirs
       for n in 1 2 3; do ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((300+n*40)):duration=4" -b:a 32k -metadata title="Raw $n" /feedfix/ep$n.mp3; done
       ffmpeg -loglevel error -f lavfi -i color=c=teal:s=64x64 -frames:v 1 /feedfix/cover.jpg`
    )
    docker('cp', `${container}:/feedfix`, feedDir)
    docker('cp', path.resolve('test/contract/feedServer.cjs'), `${container}:/feedfix/feedServer.cjs`)
    writeFeeds()
    docker('exec', '-d', container, 'sh', '-c', 'node /feedfix/feedServer.cjs 8099 /feedfix & echo $! > /feedfix/server.pid; wait')
    const { createFeedServer } = createRequire(import.meta.url)('./feedServer.cjs') as { createFeedServer(folder: string): http.Server }
    feedServer = createFeedServer(feedDir)
    await new Promise<void>((r) => feedServer.listen(0, '127.0.0.1', r))
    myBase = `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}`
    for (let i = 0; i < 40 && spawnSync('docker', ['exec', container, 'wget', '-q', '-O', '/dev/null', `${THEIR_BASE}/show.xml`], { env: dockerEnv }).status !== 0; i++) await sleep(250)

    const tools = path.resolve('test/contract/tools')
    process.env.SHIM_CONTAINER = container
    process.env.SHIM_LOCAL_ROOT = mediaRoot
    process.env.SHIM_REMOTE_ROOT = ''
    // Our server reaches its feed server on 127.0.0.1, as theirs reaches feeds.shelf.test.
    process.env.SSRF_REQUEST_FILTER_WHITELIST = '127.0.0.1'
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    ours = await startTestServer(
      { METADATA_PATH: metadataRoot, CONFIG_PATH: dir, FFPROBE_PATH: path.join(tools, 'ffprobe.mjs'), FFMPEG_PATH: path.join(tools, 'ffmpeg.mjs') },
      db
    )

    const body = (root: string) => ({ name: 'Podcast contract', folders: [{ fullPath: root }], mediaType: 'podcast' })
    const t = await theirs('POST', '/api/libraries', body('/podfix/theirs'))
    const m = await mine('POST', '/api/libraries', body(`${mediaRoot}/podfix/mine`))
    lib.theirs = t.body.id
    lib.mine = m.body.id
    lib.theirsFolder = t.body.folders[0].id
    lib.mineFolder = m.body.folders[0].id
    aliases.set(lib.theirs, 'library').set(lib.mine, 'library').set(lib.theirsFolder, 'folder').set(lib.mineFolder, 'folder')
  }, 300_000)

  afterAll(async () => {
    if (lib.theirs) await theirs('DELETE', `/api/libraries/${lib.theirs}`)
    await ours?.close()
    await new Promise((r) => (feedServer ? feedServer.close(r) : r(null)))
    spawnSync('docker', ['exec', container, 'sh', '-c', 'kill $(cat /feedfix/server.pid) 2>/dev/null; rm -rf /feedfix /podfix'], { env: dockerEnv })
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  const feedUrl = (s: 'theirs' | 'mine', slug = 'show') => `${s === 'theirs' ? THEIR_BASE : myBase}/${slug}.xml`

  it('reads a feed the same way', async () => {
    sameResponse(await both('POST', () => '/api/podcasts/feed', (s) => ({ rssFeed: feedUrl(s) })), 'feed')
    sameResponse(await both('POST', () => '/api/podcasts/feed', () => ({ rssFeed: 'nope' })), 'bad url')
    sameResponse(await both('POST', () => '/api/podcasts/feed', (s) => ({ rssFeed: feedUrl(s, 'missing') })), 'missing feed')
  })

  it('parses OPML the same way', async () => {
    const opml = `<?xml version="1.0"?><opml version="1.0"><head><title>Subs</title></head><body><outline text="Subs"><outline type="rss" text="A &amp; B" title="A &amp; B" xmlUrl="https://example.com/a.xml"/><outline type="rss" xmlUrl="https://example.com/b.xml"/></outline></body></opml>`
    sameResponse(await both('POST', () => '/api/podcasts/opml/parse', () => ({ opmlText: opml })), 'opml parse')
    sameResponse(await both('POST', () => '/api/podcasts/opml/parse', () => ({})), 'opml parse empty')
  })

  it('creates the same podcast', async () => {
    const feed = (await mine('POST', '/api/podcasts/feed', { rssFeed: feedUrl('mine') })).body.podcast.metadata
    const media = (s: 'theirs' | 'mine') => ({
      metadata: {
        title: feed.title,
        author: feed.author,
        description: feed.description,
        releaseDate: '',
        genres: feed.categories,
        feedUrl: feedUrl(s),
        imageUrl: s === 'theirs' ? feed.image.replace(myBase, THEIR_BASE) : feed.image,
        itunesPageUrl: '',
        itunesId: '',
        itunesArtistId: '',
        explicit: false,
        language: feed.language,
        type: feed.type
      },
      autoDownloadEpisodes: false
    })
    const root = (s: 'theirs' | 'mine') => (s === 'theirs' ? '/podfix/theirs' : `${mediaRoot}/podfix/mine`)
    const req = (s: 'theirs' | 'mine', extra: Record<string, unknown> = {}) => ({
      media: media(s),
      libraryId: lib[s],
      folderId: s === 'theirs' ? lib.theirsFolder : lib.mineFolder,
      path: `${root(s)}/The Contract Show`,
      ...extra
    })
    sameResponse(await both('POST', () => '/api/podcasts', (s) => req(s, { path: '/elsewhere/Show' })), 'path outside folder')
    sameResponse(await both('POST', () => '/api/podcasts', (s) => req(s, { folderId: 'nope' })), 'unknown folder')
    sameResponse(await both('POST', () => '/api/podcasts', (s) => req(s, { media: { metadata: {}, autoDownloadSchedule: 'not cron' } })), 'bad cron')
    const r = await both('POST', () => '/api/podcasts', (s) => req(s))
    item.theirs = r.t.body.id
    item.mine = r.m.body.id
    aliases.set(item.theirs, 'item').set(item.mine, 'item').set(r.t.body.media.id, 'podcast').set(r.m.body.media.id, 'podcast')
    sameResponse(r, 'create')
    sameResponse(await both('POST', () => '/api/podcasts', (s) => req(s)), 'create twice')
  })

  it('downloads and tags the same episodes', async () => {
    const r = await both('POST', (s) => `/api/podcasts/${item[s]}/download-episodes`, (s) => feedFor(s))
    sameResponse(r, 'download-episodes')
    await untilEpisodes(2)
    const items = await expandedBoth()
    sameResponse(items, 'item after downloads')
    // ffmpeg wrote the same tags: the probed metadata in the audio files matches.
    expect(items.m.body.media.episodes.map((e: any) => e.audioFile.metaTags)).toEqual(items.t.body.media.episodes.map((e: any) => e.audioFile.metaTags))
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/downloads`), 'downloads')
  }, 180_000)

  const feedCache: Record<string, any> = {}
  async function feedForAsync(s: 'theirs' | 'mine') {
    feedCache[s] = (await (s === 'theirs' ? theirs : mine)('POST', '/api/podcasts/feed', { rssFeed: feedUrl(s) })).body.podcast.episodes
  }
  function feedFor(s: 'theirs' | 'mine') {
    return feedCache[s]
  }
  beforeAll(async () => {
    if (!run) return
    await Promise.all([feedForAsync('theirs'), feedForAsync('mine')])
  }, 60_000)

  it('finds and downloads new episodes the same way', async () => {
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/checknew`), 'checknew with none')
    feeds.show.episodes.unshift({
      title: 'Third Contract',
      subtitle: 'Three',
      description: 'Plain notes',
      date: new Date(Date.now() + 3_600_000).toUTCString(),
      guid: 'cs-3',
      episode: '3',
      type: 'bonus',
      file: 'ep3.mp3'
    })
    writeFeeds()
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/checknew?limit=2`), 'checknew')
    await untilEpisodes(3)
    sameResponse(await expandedBoth(), 'item after checknew')
  }, 180_000)

  it('reads, edits and deletes episodes the same way', async () => {
    const items = await expandedBoth()
    const pick = (b: any, title: string) => b.media.episodes.find((e: any) => e.title === title).id
    const ep = { theirs: pick(items.t.body, 'Second Contract'), mine: pick(items.m.body, 'Second Contract') }
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/episode/${ep[s]}`), 'get episode')
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/episode/nope`), 'missing episode')
    const patch = {
      title: 'Second Contract, Edited',
      description: '<b>Bold</b><script>alert(1)</script>',
      season: 7,
      episodeType: 'trailer',
      publishedAt: 1700000000000,
      enclosure: { url: 'https://example.com/e.mp3', type: 'audio/mpeg', length: '12' },
      chapters: [{ id: 0, title: 'Start', start: 1, end: 2 }],
      ignored: 'x'
    }
    sameResponse(await both('PATCH', (s) => `/api/podcasts/${item[s]}/episode/${ep[s]}`, () => patch), 'patch episode')
    sameResponse(await both('PATCH', (s) => `/api/podcasts/${item[s]}/episode/${ep[s]}`, () => ({ title: 'Second Contract, Edited' })), 'patch unchanged')
    sameResponse(await both('PATCH', (s) => `/api/podcasts/${item[s]}/episode/${ep[s]}`, () => ({ enclosure: null })), 'patch enclosure off')
    sameResponse(await both('POST', (s) => `/api/podcasts/${item[s]}/match-episodes`), 'match episodes')
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/search-episode?title=First`), 'search episode')
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/search-episode`), 'search episode without a title')
    const first = { theirs: pick(items.t.body, 'First Contract'), mine: pick(items.m.body, 'First Contract') }
    sameResponse(await both('DELETE', (s) => `/api/podcasts/${item[s]}/episode/${first[s]}?hard=1`), 'delete episode')
    sameResponse(await expandedBoth(), 'item after edits')
  })

  it('serves the same library podcast lists and OPML', async () => {
    sameResponse(await both('GET', (s) => `/api/libraries/${lib[s]}/podcast-titles`), 'podcast titles')
    sameResponse(await both('GET', (s) => `/api/libraries/${lib[s]}/episode-downloads`), 'episode downloads')
    const opml = await both('GET', (s) => `/api/libraries/${lib[s]}/opml`)
    expect(opml.m.type).toBe(opml.t.type)
    sameResponse(opml, 'opml')
    sameResponse(await both('GET', (s) => `/api/podcasts/${item[s]}/clear-queue`), 'clear queue')
    sameResponse(await both('GET', () => '/api/search/podcast'), 'search without a term')
    sameResponse(await both('GET', () => '/api/search/podcast?term='), 'search with an empty term')
  })

  it('imports OPML the same way', async () => {
    const req = (s: 'theirs' | 'mine', feedsList: string[]) => ({ feeds: feedsList, libraryId: lib[s], folderId: s === 'theirs' ? lib.theirsFolder : lib.mineFolder })
    sameResponse(await both('POST', () => '/api/podcasts/opml/create', (s) => req(s, ['bad'])), 'opml create bad feed')
    sameResponse(await both('POST', () => '/api/podcasts/opml/create', (s) => ({ ...req(s, [feedUrl(s, 'other')]), folderId: 'nope' })), 'opml create bad folder')
    sameResponse(await both('POST', () => '/api/podcasts/opml/create', (s) => req(s, [feedUrl(s, 'other'), feedUrl(s, 'missing'), feedUrl(s)])), 'opml create')
    const listUrl = (s: 'theirs' | 'mine', sort = 'media.metadata.title') => `/api/libraries/${lib[s]}/items?minified=0&sort=${sort}`
    for (let i = 0; i < 120; i++) {
      // Wait on another sort than the one compared below: upstream caches each list's total, and one counted
      // halfway through the import can stay wrong.
      const l = await both('GET', (s) => listUrl(s, 'addedAt'))
      // Each podcast appears before its cover is downloaded: wait for the covers too.
      const done = (b: any) => b.results.length === 2 && b.results.every((i: any) => i.media.coverPath)
      if (done(l.t.body) && done(l.m.body)) break
      await sleep(500)
    }
    const l = await both('GET', (s) => listUrl(s))
    for (const side of [l.t.body, l.m.body]) {
      const other = side.results.find((i: any) => i.media.metadata.title === 'The Other Contract Show')
      aliases.set(other.id, 'other item').set(other.media.id, 'other podcast')
    }
    sameResponse(l, 'items after import')
  }, 120_000)
})
