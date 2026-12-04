import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'
import { absDb, absDetails } from './dual.js'

/**
 * The scanner against the official one. scan-fixtures.sh builds a corpus inside the official server's container
 * (one folder per metadata source and naming rule); both servers get a new book and podcast library over their own
 * copy of it, scan, and must then serve the same items, authors and series. ffprobe and ffmpeg run in the container
 * for our server too (tools/*.mjs), so both read the same probe output.
 */
const run = process.env.CONTRACT_SCAN === '1' && !!absDb
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!run)('scanner contract', () => {
  let details: ReturnType<typeof absDetails>
  let ours: TestServer
  let dir: string
  let mediaRoot: string
  let metadataRoot: string
  let token = ''
  const libs = { theirs: { book: '', podcast: '' }, mine: { book: '', podcast: '' } }
  const aliases = new Map<string, string>()
  const events: [string, any][] = []

  async function theirs(method: string, url: string, body?: unknown) {
    const r = await fetch(`${details.url}${url}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const text = await r.text()
    return { status: r.status, body: text && (r.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text }
  }
  async function mine(method: string, url: string, body?: unknown) {
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    return { status: r.statusCode, body: r.body && String(r.headers['content-type'] ?? '').includes('json') ? r.json() : r.body }
  }

  const TIME_KEYS = new Set(['addedAt', 'updatedAt', 'createdAt', 'lastScan', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'lastUpdate'])
  function normalise(v: any, key = ''): any {
    // Inodes are per file system (and Linux reuses a deleted file's): files are compared by path instead.
    if (key === 'ino') return 'ino'
    if (typeof v === 'string' && key === 'contentUrl') return normalise(v.replace(/\/file\/[^/]+$/, '/file/ino'))
    if (typeof v === 'string') {
      if (aliases.has(v)) return aliases.get(v)
      let s = v
      if (s.startsWith(mediaRoot)) s = s.slice(mediaRoot.length)
      else if (s.startsWith(metadataRoot)) s = '/metadata' + s.slice(metadataRoot.length)
      if (s.includes('/')) for (const [k, name] of aliases) if (k.length >= 5) s = s.split(k).join(name)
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

  async function scanBoth(kind: 'book' | 'podcast', force = false) {
    const since = Date.now() - 1000
    const q = force ? '?force=1' : ''
    expect((await theirs('POST', `/api/libraries/${libs.theirs[kind]}/scan${q}`)).status).toBe(200)
    expect((await mine('POST', `/api/libraries/${libs.mine[kind]}/scan${q}`)).status).toBe(200)
    await Promise.all([waitForScan(theirs, libs.theirs[kind], since), waitForScan(mine, libs.mine[kind], since)])
  }

  const listUrl = (id: string) => `/api/libraries/${id}/items?minified=0&sort=media.metadata.title`
  async function lists(kind: 'book' | 'podcast') {
    const t = (await theirs('GET', listUrl(libs.theirs[kind]))).body.results as any[]
    const m = (await mine('GET', listUrl(libs.mine[kind]))).body.results as any[]
    return { t, m }
  }

  /** Lines up per-server values: ids by relative path or name, file inodes by path. */
  async function learnAliases() {
    for (const kind of ['book', 'podcast'] as const) {
      const { t, m } = await lists(kind)
      for (const ti of t) {
        const mi = m.find((x) => x.relPath === ti.relPath)
        if (!mi) continue
        const name = `item:${ti.relPath}`
        aliases.set(ti.id, name).set(mi.id, name)
        aliases.set(ti.media.id, `media:${ti.relPath}`).set(mi.media.id, `media:${ti.relPath}`)
        aliases.set(ti.ino, `ino:${ti.relPath}`).set(mi.ino, `ino:${ti.relPath}`)
        const te = (await theirs('GET', `/api/items/${ti.id}?expanded=1`)).body
        const me = (await mine('GET', `/api/items/${mi.id}?expanded=1`)).body
        for (const lf of te.libraryFiles) aliases.set(lf.ino, `ino:${ti.relPath}/${lf.metadata.relPath}`)
        for (const lf of me.libraryFiles) aliases.set(lf.ino, `ino:${ti.relPath}/${lf.metadata.relPath}`)
        for (const ep of te.media.episodes ?? []) aliases.set(ep.id, `episode:${ep.title}`)
        for (const ep of me.media.episodes ?? []) aliases.set(ep.id, `episode:${ep.title}`)
        for (const side of [te, me]) {
          for (const a of side.media.metadata.authors ?? []) aliases.set(a.id, `author:${a.name}`)
          for (const s of side.media.metadata.series ?? []) aliases.set(s.id, `series:${s.name}`)
        }
      }
    }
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

    execFileSync('docker', ['exec', container, 'sh', '-c', fs.readFileSync(path.resolve('test/contract/scan-fixtures.sh'), 'utf8')], { env: dockerEnv, stdio: 'ignore' })
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-scan-'))
    mediaRoot = path.join(dir, 'media').replace(/\\/g, '/')
    metadataRoot = path.join(dir, 'metadata').replace(/\\/g, '/')
    fs.mkdirSync(mediaRoot, { recursive: true })
    execFileSync('docker', ['cp', `${container}:/scanfix`, `${mediaRoot}/scanfix`], { env: dockerEnv })

    const tools = path.resolve('test/contract/tools')
    process.env.SHIM_CONTAINER = container
    process.env.SHIM_LOCAL_ROOT = mediaRoot
    process.env.SHIM_REMOTE_ROOT = ''
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    ours = await startTestServer(
      { METADATA_PATH: metadataRoot, CONFIG_PATH: dir, FFPROBE_PATH: path.join(tools, 'ffprobe.mjs'), FFMPEG_PATH: path.join(tools, 'ffmpeg.mjs') },
      db
    )

    const emitter = ours.ctx.sockets.emitter.bind(ours.ctx.sockets)
    ours.ctx.sockets.emitter = (evt: string, data?: any, ...rest: any[]) => {
      events.push([evt, data])
      return (emitter as any)(evt, data, ...rest)
    }
    const emitterEach = ours.ctx.sockets.emitterEach.bind(ours.ctx.sockets)
    ours.ctx.sockets.emitterEach = (evt: string, data: (u: any) => unknown) => {
      events.push([evt, null])
      return emitterEach(evt, data)
    }
    for (const kind of ['book', 'podcast'] as const) {
      const sub = kind === 'book' ? 'books' : 'podcasts'
      const body = (root: string) => ({ name: `Scan ${sub}`, folders: [{ fullPath: `${root}/scanfix/${sub}` }], mediaType: kind })
      const t = await theirs('POST', '/api/libraries', body(''))
      const m = await mine('POST', '/api/libraries', body(mediaRoot))
      expect(m.status).toBe(t.status)
      libs.theirs[kind] = t.body.id
      libs.mine[kind] = m.body.id
      aliases.set(t.body.id, `library:${kind}`).set(m.body.id, `library:${kind}`)
      aliases.set(t.body.folders[0].id, `folder:${kind}`).set(m.body.folders[0].id, `folder:${kind}`)
      await scanBoth(kind)
    }
    await learnAliases()
  }, 600_000)

  afterAll(async () => {
    for (const id of Object.values(libs.theirs)) if (id) await theirs('DELETE', `/api/libraries/${id}`)
    await ours?.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('finds the same items, with the same metadata', async () => {
    for (const kind of ['book', 'podcast'] as const) {
      const { t, m } = await lists(kind)
      expect(m.map((i) => i.relPath)).toEqual(t.map((i) => i.relPath))
      for (const ti of t) {
        const mi = m.find((x) => x.relPath === ti.relPath)
        same(mi, ti, `list entry ${ti.relPath}`)
        const te = await theirs('GET', `/api/items/${ti.id}?expanded=1&include=authors`)
        const me = await mine('GET', `/api/items/${mi.id}?expanded=1&include=authors`)
        same(me.body, te.body, `expanded ${ti.relPath}`)
      }
    }
  })

  it('creates the same authors and series', async () => {
    const ta = await theirs('GET', `/api/libraries/${libs.theirs.book}/authors`)
    const ma = await mine('GET', `/api/libraries/${libs.mine.book}/authors`)
    same(ma.body, ta.body, 'authors')
    const ts = await theirs('GET', `/api/libraries/${libs.theirs.book}/series?limit=50`)
    const ms = await mine('GET', `/api/libraries/${libs.mine.book}/series?limit=50`)
    same(ms.body, ts.body, 'series')
    const tf = await theirs('GET', `/api/libraries/${libs.theirs.book}/filterdata`)
    const mf = await mine('GET', `/api/libraries/${libs.mine.book}/filterdata`)
    // Upstream serves its cache here, filled in as the scan went (unsorted, counts unset): ours is always rebuilt
    // (a deliberate difference). Compare the values only.
    const values = (f: any) => {
      const out: any = {}
      for (const [k, v] of Object.entries(f)) {
        if (k === 'loadedAt' || k.endsWith('Count')) continue
        out[k] = Array.isArray(v) ? [...normalise(v)].sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : v
      }
      return out
    }
    expect(values(mf.body), 'filterdata').toEqual(values(tf.body))
  })

  it('reports an unchanged item as up to date, and a changed one as updated', async () => {
    const { t, m } = await lists('book')
    const pick = (list: any[]) => list.find((i) => i.relPath === 'Dan Txt/Txt Book')
    const [ti, mi] = [pick(t), pick(m)]
    const tr = await theirs('POST', `/api/items/${ti.id}/scan`)
    const mr = await mine('POST', `/api/items/${mi.id}/scan`)
    expect(mr.body).toEqual(tr.body)
    expect(mr.body).toEqual({ result: 'UPTODATE' })

    execFileSync('docker', ['exec', container, 'sh', '-c', "printf 'Changed description.\\n' > '/scanfix/books/Dan Txt/Txt Book/desc.txt'"], { env: dockerEnv })
    fs.writeFileSync(`${mediaRoot}/scanfix/books/Dan Txt/Txt Book/desc.txt`, 'Changed description.\n')
    const tr2 = await theirs('POST', `/api/items/${ti.id}/scan`)
    const mr2 = await mine('POST', `/api/items/${mi.id}/scan`)
    expect(mr2.body).toEqual(tr2.body)
    expect(mr2.body).toEqual({ result: 'UPDATED' })
    const te = await theirs('GET', `/api/items/${ti.id}?expanded=1`)
    const me = await mine('GET', `/api/items/${mi.id}?expanded=1`)
    same(me.body, te.body, 'rescanned item')
  })

  it('marks removed items missing and finds new ones on a library rescan', async () => {
    const moved = 'scanfix/books/Fay Cover/Cover Book'
    execFileSync('docker', ['exec', container, 'sh', '-c', `rm -rf '/${moved}' && mkdir -p '/scanfix/books/New Author/New Book' && cp '/scanfix/books/Root File.mp3' '/scanfix/books/New Author/New Book/01.mp3'`], { env: dockerEnv })
    fs.rmSync(`${mediaRoot}/${moved}`, { recursive: true })
    fs.mkdirSync(`${mediaRoot}/scanfix/books/New Author/New Book`, { recursive: true })
    fs.copyFileSync(`${mediaRoot}/scanfix/books/Root File.mp3`, `${mediaRoot}/scanfix/books/New Author/New Book/01.mp3`)
    await scanBoth('book')
    await learnAliases()
    const { t, m } = await lists('book')
    expect(m.map((i) => [i.relPath, i.isMissing])).toEqual(t.map((i) => [i.relPath, i.isMissing]))
    for (const ti of t) same(m.find((x) => x.relPath === ti.relPath), ti, `after rescan ${ti.relPath}`)
  }, 120_000)

  it('gives the same result on a forced rescan', async () => {
    await scanBoth('book', true)
    await scanBoth('podcast', true)
    for (const kind of ['book', 'podcast'] as const) {
      const { t, m } = await lists(kind)
      for (const ti of t) {
        const mi = m.find((x) => x.relPath === ti.relPath)
        const te = await theirs('GET', `/api/items/${ti.id}?expanded=1`)
        const me = await mine('GET', `/api/items/${mi.id}?expanded=1`)
        same(me.body, te.body, `forced rescan ${ti.relPath}`)
      }
    }
  }, 120_000)

  it('serves raw ffprobe output and the scan tasks', async () => {
    const { t, m } = await lists('book')
    const pick = (list: any[]) => list.find((i) => i.relPath === 'Jo Chapters/Chapter Book')
    const ti = (await theirs('GET', `/api/items/${pick(t).id}?expanded=1`)).body
    const mi = (await mine('GET', `/api/items/${pick(m).id}?expanded=1`)).body
    const tp = await theirs('GET', `/api/items/${ti.id}/ffprobe/${ti.media.audioFiles[0].ino}`)
    const mp = await mine('GET', `/api/items/${mi.id}/ffprobe/${mi.media.audioFiles[0].ino}`)
    expect(mp.status).toBe(200)
    same(mp.body, tp.body, 'ffprobe')
    // Finished tasks leave the list straight away, as upstream; clients hear about them over the socket.
    same((await mine('GET', '/api/tasks?include=queue')).body, (await theirs('GET', '/api/tasks?include=queue')).body, 'tasks')
    const finished = events.filter(([e, d]) => e === 'task_finished' && d.action === 'library-scan' && d.data.libraryId === libs.mine.book)
    expect(events.some(([e, d]) => e === 'task_started' && d.data?.libraryId === libs.mine.book)).toBe(true)
    expect(finished.length).toBeGreaterThan(0)
    expect(finished[0]![1].data.scanResults).toMatchObject({ added: 14, updated: 0, missing: 0 })
    // Chunks of 10, as upstream: 14 books (10 + 4), the podcast, then the book the rescan found.
    expect(events.filter(([e]) => e === 'items_added').length).toBe(4)
    expect(finished[0]![1]).toMatchObject({ isFinished: true, isFailed: false, title: 'Scanning "Scan books" library', titleKey: 'MessageTaskScanningLibrary' })
  })
})
