import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'

/**
 * Playback and progress (milestone 3) compared with a live official server: the same sequence of calls (start a
 * session, fetch tracks, sync, close, progress, bookmarks, offline sessions) runs against both, and each response
 * must match once per-server values (new ids, timestamps, IPs, file locations) are normalised.
 *
 * This changes the official server's state (sessions, progress, bookmarks), so run.sh runs it on its own, after the
 * read-only contract tests, with a fresh copy of the database.
 */
const absDb = process.env.ABS_DB
const enabled = !!absDb && process.env.CONTRACT_PLAYBACK === '1'
const details = enabled
  ? (JSON.parse(fs.readFileSync(path.resolve('../e2e/.abs.json'), 'utf8')) as { url: string; username: string; password: string; bookLibraryId: string; podcastLibraryId: string })
  : null
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface Res {
  status: number
  headers: Record<string, string>
  body: Buffer
}

describe.skipIf(!enabled)('contract: playback and progress against the official server', () => {
  let ours: TestServer
  let dir: string
  let mediaRoot: string
  let token = ''
  let rootId = ''
  const runDevice = `contract-${randomUUID()}`
  // Per-server values that must line up: [theirs, ours] -> placeholder.
  const aliases = new Map<string, string>()
  const alias = (theirs: unknown, mine: unknown, name: string) => {
    if (typeof theirs === 'string') aliases.set(theirs, name)
    if (typeof mine === 'string') aliases.set(mine, name)
  }
  const created: { theirs: string[] } = { theirs: [] }

  let items: { tale: any; lantern: any; ebook: any; podcast: any }

  async function theirs(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await fetch(`${details!.url}${url}`, {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${token}`, 'user-agent': UA, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const h: Record<string, string> = {}
    r.headers.forEach((v, k) => (h[k] = v))
    return { status: r.status, headers: h, body: Buffer.from(await r.arrayBuffer()) }
  }

  async function mine(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, 'user-agent': UA, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    const h: Record<string, string> = {}
    for (const [k, v] of Object.entries(r.headers)) h[k] = String(v)
    return { status: r.statusCode, headers: h, body: r.rawPayload }
  }

  const TIME_KEYS = new Set(['startedAt', 'updatedAt', 'lastUpdate', 'createdAt', 'finishedAt', 'lastSeen', 'progressLastUpdate'])
  /** Replaces per-server values so the two responses can be compared. */
  function normalise(v: any, key = ''): any {
    if (typeof v === 'string') {
      if (aliases.has(v)) return aliases.get(v)
      if (v.startsWith(mediaRoot)) return v.slice(mediaRoot.length)
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) && TIME_KEYS.has(key)) return 'time'
      return v
    }
    if (typeof v === 'number' && TIME_KEYS.has(key) && v > 1_600_000_000_000) return 'time'
    // A user's progress list has no defined order upstream (it's whatever its user cache holds): compare as a set.
    if (Array.isArray(v) && key === 'mediaProgress') return v.map((x) => normalise(x)).sort((a, b) => String(a.mediaItemId).localeCompare(String(b.mediaItemId)))
    if (Array.isArray(v)) return v.map((x) => normalise(x, key))
    if (v && typeof v === 'object') {
      const out: any = {}
      // Progress rows get new ids on each server: name them by what they track.
      const isProgress = 'mediaItemId' in v && 'mediaItemType' in v && 'isFinished' in v
      for (const [k, x] of Object.entries(v)) {
        if (isProgress && k === 'id') {
          out.id = aliases.get(x as string) ?? `progress:${v.mediaItemId}`
          continue
        }
        if (k === 'ipAddress') continue
        out[k] = normalise(x, k)
      }
      return out
    }
    return v
  }

  const json = (r: Res) => (r.body.length ? JSON.parse(r.body.toString('utf8')) : null)
  const isJson = (r: Res) => (r.headers['content-type'] ?? '').includes('json')

  /** Runs one call on both servers and compares status and body. Returns both parsed bodies. */
  async function both(method: string, url: string | [string, string], body?: unknown, o: { headers?: Record<string, string>; shape?: (b: any) => any } = {}) {
    const [u1, u2] = Array.isArray(url) ? url : [url, url]
    const t = await theirs(method, u1, body, o.headers)
    const m = await mine(method, u2, body, o.headers)
    expect(m.status, `${method} ${u2}: ${m.body.toString().slice(0, 300)}`).toBe(t.status)
    if (isJson(t)) {
      const tj = json(t)
      const mj = json(m)
      const shape = o.shape ?? ((x: any) => x)
      expect(normalise(shape(structuredClone(mj))), `${method} ${u2}`).toEqual(normalise(shape(structuredClone(tj))))
      return { t: tj, m: mj, tr: t, mr: m }
    }
    expect(m.body.toString('utf8'), `${method} ${u2}`).toBe(t.body.toString('utf8'))
    return { t: null, m: null, tr: t, mr: m }
  }

  /** Compares a file response: status, type, range headers and bytes. */
  async function file(url: [string, string], headers: Record<string, string> = {}) {
    const t = await theirs('GET', url[0], undefined, headers)
    const m = await mine('GET', url[1], undefined, headers)
    expect(m.status, url[1]).toBe(t.status)
    for (const h of ['content-type', 'content-range', 'accept-ranges', 'content-length', 'content-disposition']) {
      expect(m.headers[h], `${h} of ${url[1]}`).toBe(t.headers[h])
    }
    expect(m.body.equals(t.body), `bytes of ${url[1]}`).toBe(true)
  }

  beforeAll(async () => {
    const login = await (
      await fetch(`${details!.url}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
        body: JSON.stringify({ username: details!.username, password: details!.password })
      })
    ).json()
    token = login.user.accessToken
    rootId = login.user.id

    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-play-'))
    // Forward slashes work on Windows too, and keep the prefix easy to strip from responses.
    mediaRoot = path.join(dir, 'media').replace(/\\/g, '/')
    fs.mkdirSync(mediaRoot, { recursive: true })
    for (const d of ['/audiobooks', '/podcasts']) execFileSync('docker', ['cp', `${container}:${d}`, `${mediaRoot}${d}`], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } })

    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    // Point every stored media path at the copies.
    const fix = (s: string | null) => s?.replace(/"\/(audiobooks|podcasts)\//g, `"${mediaRoot}/$1/`) ?? null
    for (const [table, cols] of [
      ['books', ['audioFiles', 'ebookFile']],
      ['podcastEpisodes', ['audioFile']],
      ['libraryItems', ['libraryFiles']]
    ] as const) {
      for (const row of db.prepare(`SELECT id, ${cols.join(', ')} FROM ${table}`).all() as Record<string, string | null>[]) {
        for (const c of cols) db.prepare(`UPDATE ${table} SET ${c} = ? WHERE id = ?`).run(fix(row[c]!), row.id)
      }
    }
    // Covers too (year stats only count books whose cover exists), mirrored under the same root.
    for (const table of ['books', 'podcasts']) {
      for (const row of db.prepare(`SELECT id, coverPath FROM ${table} WHERE coverPath IS NOT NULL`).all() as { id: string; coverPath: string }[]) {
        const local = `${mediaRoot}${row.coverPath}`
        fs.mkdirSync(path.dirname(local), { recursive: true })
        execFileSync('docker', ['cp', `${container}:${row.coverPath}`, local], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
        db.prepare(`UPDATE ${table} SET coverPath = ? WHERE id = ?`).run(local, row.id)
      }
    }
    ours = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata'), CONFIG_PATH: dir }, db)

    const list = async (lib: string) => json(await theirs('GET', `/api/libraries/${lib}/items?minified=0`)).results as any[]
    const books = await list(details!.bookLibraryId)
    const pods = await list(details!.podcastLibraryId)
    const byTitle = async (t: string) => json(await theirs('GET', `/api/items/${books.find((b) => b.media.metadata.title === t).id}?expanded=1`))
    items = {
      tale: await byTitle('A Standalone Tale'),
      lantern: await byTitle('The First Lantern'),
      ebook: await byTitle('The Paper Garden'),
      podcast: json(await theirs('GET', `/api/items/${pods[0].id}?expanded=1`))
    }
  }, 180_000)

  afterAll(async () => {
    // Leave the official server as we found it, apart from progress (which has no undo).
    for (const id of created.theirs) await theirs('DELETE', `/api/sessions/${id}`)
    await ours?.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  const deviceInfo = (id = runDevice) => ({ deviceId: id, clientName: 'Contract Test', clientVersion: '1.2.3', manufacturer: 'Acme', model: 'X1', sdkVersion: 33 })

  async function play(item: any, body: Record<string, unknown>, episodeId?: string) {
    const url = `/api/items/${item.id}/play${episodeId ? `/${episodeId}` : ''}`
    const t = await theirs('POST', url, body)
    const m = await mine('POST', url, body)
    expect(m.status, m.body.toString()).toBe(t.status)
    const tj = json(t)
    const mj = json(m)
    created.theirs.push(tj.id)
    alias(tj.id, mj.id, 'SESSION')
    alias(tj.deviceInfo?.id, mj.deviceInfo?.id, 'DEVICE')
    const shape = (s: any) => ({ ...s, audioTracks: s.audioTracks.map((t: any) => ({ ...t, contentUrl: t.contentUrl.replace(s.id, 'SESSION') })) })
    expect(normalise(shape(mj))).toEqual(normalise(shape(tj)))
    return { t: tj, m: mj }
  }

  it('direct play: start, fetch tracks, sync, close, then the stored session and stats', async () => {
    const tale = items.tale
    await both('GET', `/api/me/progress/${tale.id}`)
    const s = await play(tale, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg', 'audio/mp4'], mediaPlayer: 'contract' })
    expect(s.m.playMethod).toBe(0)
    const sid = [s.t.id, s.m.id] as [string, string]

    await both('GET', [`/api/session/${sid[0]}`, `/api/session/${sid[1]}`])
    const ino = s.t.audioTracks[1].ino
    await file([`/public/session/${sid[0]}/track/2`, `/public/session/${sid[1]}/track/2`], { range: 'bytes=100-1099' })
    await file([`/public/session/${sid[0]}/track/1`, `/public/session/${sid[1]}/track/1`])
    await file([`/api/items/${tale.id}/file/${ino}`, `/api/items/${tale.id}/file/${ino}`], { range: 'bytes=0-15' })
    await file([`/api/items/${tale.id}/file/${ino}/download`, `/api/items/${tale.id}/file/${ino}/download`])
    await both('GET', [`/public/session/${sid[0]}/track/9`, `/public/session/${sid[1]}/track/9`])
    await both('GET', `/api/items/${tale.id}/file/nope`)

    await both('POST', [`/api/session/${sid[0]}/sync`, `/api/session/${sid[1]}/sync`], { currentTime: 20, timeListened: 15, duration: 80 })
    await both('GET', `/api/me/progress/${tale.id}`)
    await both('GET', '/api/sessions/open', undefined, { shape: (b) => ({ ...b, sessions: b.sessions.filter((x: any) => x.deviceInfo?.deviceId === runDevice) }) })
    await both('POST', [`/api/session/${sid[0]}/sync`, `/api/session/${sid[1]}/sync`], { currentTime: 30, timeListened: 'abc' })
    await both('POST', [`/api/session/${sid[0]}/close`, `/api/session/${sid[1]}/close`], { currentTime: 35, timeListened: 5 })
    await both('GET', [`/api/session/${sid[0]}`, `/api/session/${sid[1]}`])

    await both('GET', '/api/me/listening-sessions?itemsPerPage=3')
    await both('GET', `/api/me/item/listening-sessions/${tale.id}`)
    await both('GET', '/api/me/listening-stats')
    await both('GET', `/api/users/${rootId}/listening-sessions?itemsPerPage=2&page=0`)
    await both('GET', `/api/users/${rootId}/listening-stats`)
    await both('GET', '/api/sessions?sort=timeListening&desc=1&itemsPerPage=3')
    await both('GET', `/api/sessions?user=${rootId}&sort=displayTitle&itemsPerPage=2&page=1`)
    // Covers and the order of books are random picks: compare the counts and the totals.
    await both('GET', `/api/me/stats/year/${new Date().getFullYear()}`, undefined, {
      shape: (b) => ({ ...b, booksWithCovers: b.booksWithCovers.length, finishedBooksWithCovers: b.finishedBooksWithCovers.length })
    })
    await both('GET', '/api/me/stats/year/1999')
  })

  it('a second play on the same device closes the first; podcast episodes play too', async () => {
    const first = await play(items.lantern, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] })
    const second = await play(items.lantern, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] })
    await both('GET', [`/api/session/${first.t.id}`, `/api/session/${first.m.id}`])
    await both('GET', [`/api/session/${second.t.id}`, `/api/session/${second.m.id}`])
    const ep = items.podcast.media.episodes[0]
    const epSession = await play(items.podcast, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] }, ep.id)
    await both('POST', [`/api/session/${epSession.t.id}/sync`, `/api/session/${epSession.m.id}/sync`], { currentTime: 10, timeListened: 10 })
    await both('GET', `/api/me/progress/${items.podcast.id}/${ep.id}`)
    await both('POST', [`/api/session/${epSession.t.id}/close`, `/api/session/${epSession.m.id}/close`], {})
    await both('GET', `/api/me/item/listening-sessions/${items.podcast.id}/${ep.id}`)
    await both('GET', '/api/me/items-in-progress')
  })

  it('rejects what it should', async () => {
    await both('POST', `/api/items/${items.ebook.id}/play`, {})
    await both('POST', `/api/items/${items.tale.id}/play/not-an-episode`, {})
    await both('POST', `/api/items/${items.podcast.id}/play/not-an-episode`, {})
    await both('POST', '/api/items/00000000-0000-4000-8000-000000000000/play', {})
    await both('GET', '/api/session/00000000-0000-4000-8000-000000000000')
    await both('POST', '/api/session/00000000-0000-4000-8000-000000000000/sync', {})
    await both('GET', '/public/session/nope/track/1')
    await both('GET', '/public/session/nope/track/abc')
    await both('GET', '/hls/nope/output.m3u8')
    await both('DELETE', '/api/sessions/00000000-0000-4000-8000-000000000000')
    await both('POST', '/api/sessions/batch/delete', { sessions: ['nope'] })
    await both('DELETE', '/api/me/sessions/not-a-uuid')
    await both('DELETE', '/api/me/sessions/00000000-0000-4000-8000-000000000000')
    await both('GET', '/api/me/progress/00000000-0000-4000-8000-000000000000')
  })

  it('progress: create, finish near the end, unfinish, hide, batch, delete', async () => {
    const lantern = items.lantern
    const ep = items.podcast.media.episodes[1]
    await both('PATCH', `/api/me/progress/${lantern.id}`, { currentTime: 30, duration: 120 })
    await both('GET', `/api/me/progress/${lantern.id}`)
    await both('PATCH', `/api/me/progress/${lantern.id}`, { currentTime: 115 })
    await both('GET', `/api/me/progress/${lantern.id}`)
    await both('PATCH', `/api/me/progress/${lantern.id}`, { isFinished: false })
    await both('GET', `/api/me/progress/${lantern.id}`)
    await both('PATCH', `/api/me/progress/${lantern.id}`, { currentTime: 60, progress: 0.5, markAsFinishedPercentComplete: 40 })
    await both('GET', `/api/me/progress/${lantern.id}`)
    await both('PATCH', `/api/me/progress/${lantern.id}`, { isFinished: true })
    await both('GET', `/api/me/progress/${lantern.id}`)
    await both('PATCH', `/api/me/progress/${items.podcast.id}/${ep.id}`, { currentTime: 5, duration: 30, ebookProgress: 0.25 })
    await both('GET', `/api/me/progress/${items.podcast.id}/${ep.id}`)
    await both('PATCH', `/api/me/progress/${items.tale.id}/${ep.id}`, { currentTime: 5 })
    await both('PATCH', `/api/me/progress/${items.podcast.id}`, { currentTime: 5 })
    await both('PATCH', '/api/me/progress/00000000-0000-4000-8000-000000000000', { currentTime: 5 })
    await both('PATCH', '/api/me/progress/batch/update', [
      { libraryItemId: items.tale.id, currentTime: 40, duration: 80 },
      { libraryItemId: items.podcast.id, episodeId: ep.id, currentTime: 12 },
      { libraryItemId: 'missing', currentTime: 1 }
    ])
    await both('PATCH', '/api/me/progress/batch/update', [])
    await both('PATCH', '/api/me/progress/batch/update', {})
    await both('GET', `/api/me/progress/${items.tale.id}`)

    // Hiding from Continue Listening, and deleting: progress ids differ per server.
    const t = json(await theirs('GET', `/api/me/progress/${items.tale.id}`))
    const m = json(await mine('GET', `/api/me/progress/${items.tale.id}`))
    alias(t.id, m.id, 'PROGRESS')
    await both('GET', [`/api/me/progress/${t.id}/remove-from-continue-listening`, `/api/me/progress/${m.id}/remove-from-continue-listening`])
    await both('GET', [`/api/me/progress/${t.id}/remove-from-continue-listening`, `/api/me/progress/${m.id}/remove-from-continue-listening`])
    await both('GET', '/api/me/progress')
    await both('DELETE', [`/api/me/progress/${t.id}`, `/api/me/progress/${m.id}`])
    await both('DELETE', [`/api/me/progress/${t.id}`, `/api/me/progress/${m.id}`])
    await both('GET', '/api/me/items-in-progress?limit=2')

    const series = lantern.media.metadata.series[0]
    await both('GET', `/api/me/series/${series.id}/remove-from-continue-listening`)
    await both('GET', `/api/me/series/${series.id}/remove-from-continue-listening`)
    await both('GET', `/api/me/series/${series.id}/readd-to-continue-listening`)
    await both('GET', '/api/me/series/00000000-0000-4000-8000-000000000000/readd-to-continue-listening')
  })

  it('bookmarks', async () => {
    const id = items.tale.id
    const shape = (b: any) => b
    await both('POST', `/api/me/item/${id}/bookmark`, { time: 'x', title: 'a' })
    await both('POST', `/api/me/item/${id}/bookmark`, { time: 12, title: '' })
    await both('POST', `/api/me/item/${id}/bookmark`, { time: 12.5, title: 'Contract mark' }, { shape })
    await both('POST', `/api/me/item/${id}/bookmark`, { time: 12.5, title: 'Renamed by create' }, { shape })
    await both('PATCH', `/api/me/item/${id}/bookmark`, { time: 12.5, title: 'Renamed' }, { shape })
    await both('PATCH', `/api/me/item/${id}/bookmark`, { time: 99, title: 'Missing' })
    await both('GET', `/api/me/bookmarks/${id}`)
    await both('GET', '/api/me/bookmarks')
    await both('DELETE', `/api/me/item/${id}/bookmark/abc`)
    await both('DELETE', `/api/me/item/${id}/bookmark/12.5`)
    await both('DELETE', `/api/me/item/${id}/bookmark/12.5`)
    await both('GET', '/api/me/bookmarks/00000000-0000-4000-8000-000000000000')
  })

  it('offline sessions from the apps', async () => {
    const now = Date.now()
    const local = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      libraryItemId: items.lantern.id,
      mediaType: 'book',
      displayTitle: '',
      mediaPlayer: 'exo',
      playMethod: 3,
      duration: 120,
      currentTime: 50,
      timeListening: 40,
      startedAt: now - 120_000,
      updatedAt: now - 60_000,
      deviceInfo: deviceInfo(),
      ...extra
    })
    const uuid = randomUUID()
    alias(uuid, uuid, 'LOCAL')
    await both('POST', '/api/session/local', local(uuid))
    await both('GET', '/api/me/listening-sessions?itemsPerPage=1')
    await both('POST', '/api/session/local', local(uuid, { currentTime: 70, timeListening: 60, updatedAt: now - 1000 }))
    await both('GET', '/api/me/listening-sessions?itemsPerPage=1')
    await both('GET', `/api/me/progress/${items.lantern.id}`)
    await both('POST', '/api/session/local', local(randomUUID(), { libraryItemId: 'missing' }))
    const second = randomUUID()
    alias(second, second, 'LOCAL2')
    await both('POST', '/api/session/local-all', { deviceInfo: deviceInfo(), sessions: [local(second, { updatedAt: now - 10 * 60_000, currentTime: 10 }), local(randomUUID(), { libraryItemId: 'gone' })] }, {
      shape: (b) => ({ results: b.results.map((r: any) => ({ ...r, id: r.success ? r.id : 'failed' })) })
    })
    // An older local session doesn't overwrite newer progress.
    await both('GET', `/api/me/progress/${items.lantern.id}`)
    created.theirs.push(uuid, second)
  })

  it('ebooks', async () => {
    const e = items.ebook
    await file([`/api/items/${e.id}/ebook`, `/api/items/${e.id}/ebook`])
    await file([`/api/items/${e.id}/ebook/${e.media.ebookFile.ino}`, `/api/items/${e.id}/ebook/${e.media.ebookFile.ino}`])
    await both('GET', `/api/items/${items.tale.id}/ebook`)
    const audioIno = items.tale.media.audioFiles[0].ino
    await both('GET', `/api/items/${items.tale.id}/ebook/${audioIno}`)
  })

  it('transcode sessions hand out an HLS playlist track', async () => {
    const s = await play(items.tale, { deviceInfo: deviceInfo(), forceTranscode: true })
    expect(s.m.playMethod).toBe(2)
    expect(s.m.audioTracks[0].contentUrl).toBe(`/hls/${s.m.id}/output.m3u8`)
    // The playlist itself is checked in Docker, where ffmpeg runs (docs/api-parity.md).
    await both('POST', [`/api/session/${s.t.id}/close`, `/api/session/${s.m.id}/close`], {})
  })
})
