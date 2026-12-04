import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'

/**
 * Browse routes (milestone 2) compared with a live official server: the same GET against both, status and JSON
 * body must match. Run with `npm run test:contract`.
 */
const absDb = process.env.ABS_DB
const details = absDb
  ? (JSON.parse(fs.readFileSync(path.resolve('../e2e/.abs.json'), 'utf8')) as { url: string; username: string; password: string; bookLibraryId: string; podcastLibraryId: string })
  : null

let token = ''
let bookFilterData: any = null
let podcastFilterData: any = null
const progressByItem = new Map<string, any>()
if (details) {
  const login = await (
    await fetch(`${details.url}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify({ username: details.username, password: details.password })
    })
  ).json()
  token = login.user.accessToken
  const get = async (p: string) => (await fetch(`${details.url}${p}`, { headers: { authorization: `Bearer ${token}` } })).json()
  for (const mp of (await get('/api/me')).mediaProgress) progressByItem.set(mp.libraryItemId, mp)
  bookFilterData = await get(`/api/libraries/${details.bookLibraryId}/filterdata`)
  podcastFilterData = await get(`/api/libraries/${details.podcastLibraryId}/filterdata`)
}

const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const b64 = (s: string) => encodeURIComponent(Buffer.from(s).toString('base64'))

function urls(): string[] {
  if (!details) return []
  const book = `/api/libraries/${details.bookLibraryId}`
  const pod = `/api/libraries/${details.podcastLibraryId}`
  const list: string[] = [
    '/api/libraries',
    '/api/libraries?include=stats',
    book,
    `${book}?include=filterdata`,
    `${book}/filterdata`,
    pod,
    `${pod}?include=filterdata`,
    `${pod}/filterdata`,
    '/api/libraries/00000000-0000-0000-0000-000000000000',
    `${book}/items?limit=-1`,
    `${book}/items?page=1.5`,
    `${book}/items?limit=abc`
  ]

  const bookSorts = ['', 'addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.duration', 'media.metadata.publishedYear', 'media.metadata.authorNameLF', 'media.metadata.authorName', 'media.metadata.title', 'progress', 'progress.createdAt', 'progress.finishedAt', 'sequence']
  for (const sort of bookSorts) {
    for (const desc of ['0', '1']) {
      list.push(`${book}/items?sort=${sort}&desc=${desc}&minified=1`)
      list.push(`${book}/items?sort=${sort}&desc=${desc}&minified=1&collapseseries=1`)
    }
  }
  list.push(`${book}/items?limit=3&page=0&sort=media.metadata.title`, `${book}/items?limit=3&page=1&sort=media.metadata.title`, `${book}/items?limit=3&page=5`)

  const fd = bookFilterData
  const filters: string[] = ['issues', 'recent', 'feed-open', 'share-open', 'abridged', 'explicit']
  for (const g of ['genres', 'tags', 'narrators', 'publishers', 'languages', 'publishedDecades']) for (const v of fd[g]) filters.push(`${g}.${b64(v)}`)
  for (const a of fd.authors) filters.push(`authors.${b64(a.id)}`)
  for (const s of fd.series) filters.push(`series.${b64(s.id)}`)
  filters.push(`series.${b64('no-series')}`)
  for (const v of ['not-finished', 'not-started', 'finished', 'in-progress', 'audio-in-progress', 'ebook-in-progress', 'ebook-finished']) filters.push(`progress.${b64(v)}`)
  for (const v of ['asin', 'isbn', 'subtitle', 'authors', 'publishedYear', 'series', 'description', 'genres', 'tags', 'narrators', 'publisher', 'language', 'cover', 'chapters'])
    filters.push(`missing.${b64(v)}`)
  for (const v of ['none', 'single', 'multi']) filters.push(`tracks.${b64(v)}`)
  for (const v of ['ebook', 'no-ebook', 'supplementary', 'no-supplementary']) filters.push(`ebooks.${b64(v)}`)
  for (const f of filters) {
    list.push(`${book}/items?filter=${f}&sort=media.metadata.title`)
    list.push(`${book}/items?filter=${f}&sort=media.metadata.title&collapseseries=1`)
  }
  for (const s of fd.series) {
    for (const sort of ['', 'sequence', 'media.metadata.title', 'addedAt']) {
      list.push(`${book}/items?filter=series.${b64(s.id)}&sort=${sort}&collapseseries=1`)
      list.push(`${book}/items?filter=series.${b64(s.id)}&sort=${sort}&desc=1`)
    }
  }

  for (const sort of ['', 'addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.metadata.author', 'media.metadata.title', 'media.numTracks']) {
    for (const desc of ['0', '1']) list.push(`${pod}/items?sort=${sort}&desc=${desc}&include=numEpisodesIncomplete`)
  }
  const pf = podcastFilterData
  for (const g of ['genres', 'tags', 'languages']) for (const v of pf[g]) list.push(`${pod}/items?filter=${g}.${b64(v)}`)
  list.push(`${pod}/items?filter=explicit`, `${pod}/items?filter=issues`, `${pod}/items?filter=recent`)
  for (const lib of [book, pod]) list.push(`${lib}/personalized`, `${lib}/personalized?limit=2`, `${lib}/personalized?limit=0`)

  for (const lib of [book, pod]) {
    list.push(`${lib}/collections`, `${lib}/collections?limit=1&page=0`, `${lib}/playlists`, `${lib}/playlists?limit=1&page=1`)
    list.push(`${lib}/stats`, `${lib}/narrators`, `${lib}/authors`, `${lib}/recent-episodes`, `${lib}/recent-episodes?limit=2&page=0`, `${lib}/recent-episodes?limit=100`, `${lib}/search`)
    for (const q of ['lantern', 'LANTERN', 'jane', 'writer', 'test', 'episode 2', 'fantasy', 'zzz', 'ö', 'a'])
      list.push(`${lib}/search?q=${encodeURIComponent(q)}`, `${lib}/search?q=${encodeURIComponent(q)}&limit=1`)
  }
  for (const sort of ['', 'name', 'numBooks', 'addedAt', 'totalDuration', 'lastBookAdded', 'lastBookUpdated'])
    for (const desc of ['0', '1']) list.push(`${book}/series?sort=${sort}&desc=${desc}`, `${book}/series?sort=${sort}&desc=${desc}&limit=100`)
  list.push(`${book}/series?limit=1&page=0`, `${book}/series?limit=1&page=1`)
  for (const g of ['genres', 'tags', 'narrators', 'publishers', 'languages']) for (const v of fd[g]) list.push(`${book}/series?filter=${g}.${b64(v)}&limit=100`)
  for (const a of fd.authors) list.push(`${book}/series?filter=authors.${b64(a.id)}&limit=100`)
  for (const v of ['not-finished', 'finished', 'not-started', 'in-progress']) list.push(`${book}/series?filter=progress.${b64(v)}&limit=100`)
  for (const s of fd.series) list.push(`${book}/series/${s.id}`, `${book}/series/${s.id}?include=progress`, `${pod}/series/${s.id}`)
  list.push(`${book}/series/00000000-0000-0000-0000-000000000000`)
  for (const sort of ['', 'name', 'lastFirst', 'addedAt', 'updatedAt', 'numBooks'])
    for (const desc of ['0', '1']) list.push(`${book}/authors?sort=${sort}&desc=${desc}`, `${book}/authors?sort=${sort}&desc=${desc}&limit=2&page=0`, `${book}/authors?sort=${sort}&desc=${desc}&limit=2&page=1`)
  list.push(`${book}/authors?limit=2`)

  // Single entities
  const db = new Database(absDb!, { readonly: true })
  const itemIds = db.prepare('SELECT id FROM libraryItems').pluck().all() as string[]
  for (const id of itemIds) {
    list.push(`/api/items/${id}`, `/api/items/${id}?expanded=1`, `/api/items/${id}?expanded=1&include=progress`)
    list.push(`/api/items/${id}/cover`, `/api/items/${id}/cover?raw=1`, `/api/items/${id}/cover?format=gif`, `/api/items/${id}/cover?width=-5`, `/api/items/${id}/cover?width=120&format=jpeg`, `/api/items/${id}/cover?width=100&height=50&format=png`, `/api/items/${id}/cover?width=99999&ts=1`)
  }
  for (const ep of db.prepare('SELECT pe.id, li.id AS itemId FROM podcastEpisodes pe JOIN libraryItems li ON li.mediaId = pe.podcastId').all() as any[])
    list.push(`/api/items/${ep.itemId}?expanded=1&include=progress&episode=${ep.id}`)
  list.push('/api/items/00000000-0000-0000-0000-000000000000', '/api/items/not-a-uuid/cover', '/api/items/00000000-0000-0000-0000-000000000000/cover')
  for (const id of db.prepare('SELECT id FROM authors').pluck().all() as string[])
    list.push(`/api/authors/${id}`, `/api/authors/${id}?include=items`, `/api/authors/${id}?include=items,series`, `/api/authors/${id}/image`, `/api/authors/${id}/image?raw=1`)
  list.push('/api/authors/00000000-0000-0000-0000-000000000000', '/api/authors/nope/image')
  for (const id of db.prepare('SELECT id FROM series').pluck().all() as string[]) list.push(`/api/series/${id}`, `/api/series/${id}?include=progress`, `/api/series/${id}?include=progress,rssfeed`)
  list.push('/api/series/00000000-0000-0000-0000-000000000000', '/api/collections', '/api/playlists')
  for (const id of db.prepare('SELECT id FROM collections').pluck().all() as string[]) list.push(`/api/collections/${id}`)
  for (const id of db.prepare('SELECT id FROM playlists').pluck().all() as string[]) list.push(`/api/playlists/${id}`)
  list.push('/api/collections/00000000-0000-0000-0000-000000000000', '/api/playlists/00000000-0000-0000-0000-000000000000')
  db.close()
  return list
}

/**
 * The value a list is sorted by, for a result row. Upstream leaves rows that tie on it in whatever order SQLite's
 * planner produces (it depends on table statistics and the SQLite version); ours are in insertion order. So the
 * contract is: the same sequence of keys, and the same rows within each run of equal keys.
 */
function sortKey(url: string, r: any): unknown {
  const p = new URL(url, 'http://x').searchParams
  const sort = p.get('sort') || ''
  const m = r.media ?? {}
  const md = m.metadata ?? {}
  const title = (r.collapsedSeries?.name ?? md.title ?? '').toLowerCase()
  const prog = progressByItem.get(r.id)
  const series = p.get('filter')?.startsWith('series.') && !p.get('collapseseries')
  let key: unknown[]
  switch (sort) {
    case 'addedAt': key = [r.addedAt]; break
    case 'size': key = [r.size]; break
    case 'birthtimeMs': key = [r.birthtimeMs]; break
    case 'mtimeMs': key = [r.mtimeMs]; break
    case 'media.duration': key = [m.duration]; break
    case 'media.metadata.publishedYear': key = [Number.parseInt(md.publishedYear) || null]; break
    case 'media.metadata.authorNameLF': key = [md.authorNameLF?.toLowerCase(), title]; break
    case 'media.metadata.authorName': key = [md.authorName?.toLowerCase(), title]; break
    case 'media.metadata.author': key = [md.author?.toLowerCase() ?? null]; break
    case 'media.metadata.title': key = [title]; break
    case 'media.numTracks': key = [m.numEpisodes]; break
    case 'progress': key = [prog?.lastUpdate ?? null]; break
    case 'progress.createdAt': key = [prog?.startedAt ?? null]; break
    case 'progress.finishedAt': key = [prog?.finishedAt ?? null]; break
    case 'sequence': key = series ? [md.series?.sequence ?? null] : [title]; break
    default: key = []
  }
  if (series && sort !== 'sequence' && sort) key.push(md.series?.sequence ?? null)
  return key
}

/** Rows with runs of equal sort keys put in id order, so two servers' lists compare equal. */
function tieSorted(url: string, rows: any[]) {
  const runs: any[][] = []
  for (const r of rows) {
    const last = runs.at(-1)
    if (last && JSON.stringify(sortKey(url, last[0])) === JSON.stringify(sortKey(url, r))) last.push(r)
    else runs.push([r])
  }
  return runs.flatMap((run) => run.sort((x, y) => String(x.id + (x.collapsedSeries?.id ?? '')).localeCompare(y.id + (y.collapsedSeries?.id ?? ''))))
}

/** Values that differ by nature between two servers. */
function normalise(url: string, body: unknown): unknown {
  const b = JSON.parse(JSON.stringify(body), (k, v) => (k === 'loadedAt' ? 0 : (k === 'coverPath' || k === 'imagePath') && v ? 'set' : v))
  const path = url.split('?')[0]!
  const params = new URL(url, 'http://x').searchParams
  // Search has no order upstream (whatever SQLite's plan gives): compare each list as a set.
  if (path.endsWith('/search')) {
    const id = (x: any) => x.libraryItem?.id ?? x.series?.id ?? x.id ?? x.name
    for (const k of Object.keys(b)) b[k].sort((x: any, y: any) => String(id(x)).localeCompare(String(id(y))))
    // With a limit below the number of matches, which ones come back is up to the plan too.
    if (params.get('limit')) for (const k of Object.keys(b)) b[k] = b[k].length
  }
  // Without a limit upstream's series and recent-episodes lists come back empty (Sequelize turns limit 0 into
  // LIMIT 0); ours return everything. Documented in docs/api-parity.md.
  if (!Number(params.get('limit')) && (path.endsWith('/series') || path.endsWith('/recent-episodes'))) {
    delete b.results
    delete b.episodes
  }
  // coverPath/imagePath: ours point at copies of the files (see beforeAll).
  // The Discover shelf is a random pick from the books that qualify: compare how many, not which.
  if (url.includes('/personalized')) for (const shelf of b) if (shelf.id === 'discover') shelf.entities = shelf.entities.length
  return b
}

describe.skipIf(!absDb)('contract: browse routes against the official server', () => {
  let ours: TestServer
  let dir: string

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-'))
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    // Covers and author images live in the official server's container: copy them out and point our rows at the
    // copies, so image routes can be compared.
    for (const table of ['books', 'podcasts', 'authors']) {
      const col = table === 'authors' ? 'imagePath' : 'coverPath'
      for (const row of db.prepare(`SELECT id, ${col} AS p FROM ${table} WHERE ${col} IS NOT NULL`).all() as { id: string; p: string }[]) {
        const local = path.join(dir, 'media', `${row.id}${path.extname(row.p)}`)
        fs.mkdirSync(path.dirname(local), { recursive: true })
        execFileSync('docker', ['cp', `${container}:${row.p}`, local], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
        db.prepare(`UPDATE ${table} SET ${col} = ? WHERE id = ?`).run(local, row.id)
      }
    }
    ours = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata') }, db)
  })
  afterAll(async () => {
    await ours?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it.each(urls())('GET %s', async (url) => {
    const theirs = await fetch(`${details!.url}${url}`, { headers: { authorization: `Bearer ${token}` } })
    // fetch() sends Accept: */*, which upstream reads as webp support: send the same.
    const mine = await ours.app.inject({ url, headers: { authorization: `Bearer ${token}`, accept: '*/*' } })
    expect(mine.statusCode, mine.body).toBe(theirs.status)
    const theirType = theirs.headers.get('content-type') ?? ''
    if (theirType.startsWith('image/')) {
      // Images: same type and size (upstream resizes with ffmpeg, we use sharp, so the bytes differ).
      const theirImage = await sharp(Buffer.from(await theirs.arrayBuffer())).metadata()
      const myImage = await sharp(mine.rawPayload).metadata()
      expect(mine.headers['content-type']).toBe(theirType)
      expect([myImage.format, myImage.width, myImage.height]).toEqual([theirImage.format, theirImage.width, theirImage.height])
      return
    }
    const theirText = await theirs.text()
    if (!theirType.includes('json')) {
      expect(mine.body).toBe(theirText)
      return
    }
    const a: any = normalise(url, mine.json())
    const b: any = normalise(url, JSON.parse(theirText))
    if (Array.isArray(a?.results) && Array.isArray(b?.results)) {
      // Rows must come in the same order of sort key; rows that tie may come in any order (see sortKey).
      const keys = (x: any) => x.results.map((r: any) => JSON.stringify(sortKey(url, r)))
      const label = (r: any) => `${JSON.stringify(sortKey(url, r))} ${r.collapsedSeries?.name ?? r.media?.metadata?.title ?? r.id}`
      expect(keys(a), a.results.map(label).join(' / ')).toEqual(keys(b))
      const canon = (x: any) => ({ ...x, results: tieSorted(url, x.results) })
      expect(canon(a)).toEqual(canon(b))
    } else {
      expect(a).toEqual(b)
    }
  })
})
