import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { readSetting } from '../../src/db/settings.js'
import { startTestServer, type TestServer } from '../helpers.js'

/**
 * Two servers side by side for the contract tests that change state: the live official server, and ours started on
 * an import of its database with copies of its media. Each call runs against both and the responses must match once
 * per-server values (new ids, timestamps, IPs, file locations) are normalised. Call inside a describe block: it
 * registers the beforeAll/afterAll that start and stop our server.
 */
export const absDb = process.env.ABS_DB
export const absDetails = () =>
  JSON.parse(fs.readFileSync(path.resolve('../e2e/.abs.json'), 'utf8')) as { url: string; username: string; password: string; bookLibraryId: string; podcastLibraryId: string }
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface Res {
  status: number
  headers: Record<string, string>
  body: Buffer
}

export type Dual = ReturnType<typeof dualHarness>

export function dualHarness(env: Record<string, string> = {}) {
  // Read in beforeAll: the describe block is collected even when skipped, where the file may not exist.
  let details: ReturnType<typeof absDetails> | null = null
  let ours: TestServer
  let dir: string
  let mediaRoot: string
  let token = ''
  let rootId = ''
  // Per-server values that must line up: [theirs, ours] -> placeholder.
  const aliases = new Map<string, string>()
  const alias = (theirs: unknown, mine: unknown, name: string) => {
    if (typeof theirs === 'string') aliases.set(theirs, name)
    if (typeof mine === 'string') aliases.set(mine, name)
  }
  let items: { tale: any; lantern: any; ebook: any; podcast: any }

  async function theirs(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await fetch(`${details!.url}${url}`, {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${token}`, 'user-agent': UA, ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers },
      body: Buffer.isBuffer(body) ? new Uint8Array(body) : body !== undefined ? JSON.stringify(body) : undefined
    })
    const h: Record<string, string> = {}
    r.headers.forEach((v, k) => (h[k] = v))
    return { status: r.status, headers: h, body: Buffer.from(await r.arrayBuffer()) }
  }

  async function mine(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await ours.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, 'user-agent': UA, ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { payload: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {})
    })
    const h: Record<string, string> = {}
    for (const [k, v] of Object.entries(r.headers)) h[k] = String(v)
    return { status: r.statusCode, headers: h, body: r.rawPayload }
  }

  const TIME_KEYS = new Set(['startedAt', 'updatedAt', 'lastUpdate', 'createdAt', 'finishedAt', 'lastSeen', 'progressLastUpdate', 'addedAt'])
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
    details = absDetails()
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
    // Item and library folders, so downloads, deletes and uploads touch the copies.
    db.prepare("UPDATE libraryItems SET path = ? || path WHERE path LIKE '/audiobooks/%' OR path LIKE '/podcasts/%'").run(mediaRoot)
    db.prepare("UPDATE libraryFolders SET path = ? || path WHERE path IN ('/audiobooks', '/podcasts')").run(mediaRoot)
    // Covers too (year stats only count books whose cover exists), mirrored under the same root.
    for (const table of ['books', 'podcasts']) {
      for (const row of db.prepare(`SELECT id, coverPath FROM ${table} WHERE coverPath IS NOT NULL`).all() as { id: string; coverPath: string }[]) {
        const local = `${mediaRoot}${row.coverPath}`
        fs.mkdirSync(path.dirname(local), { recursive: true })
        execFileSync('docker', ['cp', `${container}:${row.coverPath}`, local], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
        db.prepare(`UPDATE ${table} SET coverPath = ? WHERE id = ?`).run(local, row.id)
      }
    }
    const theirBackups = readSetting<{ backupPath?: string }>(db, 'server-settings')?.backupPath
    ours = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata'), CONFIG_PATH: dir, ...env }, db)
    // Ours keeps its backups in the test folder (see startTestServer) rather than the official server's.
    alias(theirBackups, ours.ctx.settings().backupPath, 'backup folder')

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
    await ours?.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  return {
    theirs,
    mine,
    both,
    file,
    json,
    isJson,
    alias,
    aliases,
    normalise,
    get ours() {
      return ours
    },
    get token() {
      return token
    },
    get mediaRoot() {
      return mediaRoot
    },
    get rootId() {
      return rootId
    },
    get items() {
      return items
    },
    get details() {
      return details!
    }
  }
}
