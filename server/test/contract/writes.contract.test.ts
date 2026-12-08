import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

/**
 * Writes (milestone 4) compared with a live official server: each sequence creates what it needs, changes it, and
 * removes it again, so the official server ends as it started. run.sh runs this on its own copy of the database.
 */
const enabled = !!absDb && process.env.CONTRACT_WRITES === '1'

describe.skipIf(!enabled)('contract: writes against the official server', () => {
  const h = dualHarness()
  const { theirs, both, json, alias } = h
  /** Cleanup on the official server if a test fails half way: [method, url, body?]. */
  const cleanup: [string, string, unknown?][] = []
  let books: Record<string, any> = {}
  let podcast: any

  beforeAll(async () => {
    const list = json(await theirs('GET', `/api/libraries/${h.details.bookLibraryId}/items?minified=1`)).results as any[]
    books = Object.fromEntries(list.map((b) => [b.media.metadata.title, b]))
    podcast = h.items.podcast
  })

  afterAll(async () => {
    for (const [method, url, body] of cleanup.reverse()) await theirs(method, url, body)
  })

  /** Creates on both servers, compares, and aliases the new ids. */
  async function create(url: string | [string, string], body: unknown, name: string, kind: 'collections' | 'playlists') {
    const [u1, u2] = Array.isArray(url) ? url : [url, url]
    const tr = await theirs('POST', u1, body)
    const mr = await h.mine('POST', u2, body)
    const t = json(tr)
    const m = json(mr)
    if (tr.status === 200) {
      cleanup.push(['DELETE', `/api/${kind}/${t.id}`])
      alias(t.id, m?.id, name)
    }
    expect(mr.status, mr.body.toString().slice(0, 300)).toBe(tr.status)
    expect(h.normalise(m)).toEqual(h.normalise(t))
    return { t, m }
  }

  it('collections: create, edit, add and remove books, delete', async () => {
    const lib = h.details.bookLibraryId
    const [first, second, tale, rivers] = ['The First Lantern', 'The Second Lantern', 'A Standalone Tale', 'Quiet Rivers'].map((t) => books[t].id)

    // Validation
    await both('POST', '/api/collections', {})
    await both('POST', '/api/collections', { name: '<i></i>', libraryId: lib, books: [first] })
    await both('POST', '/api/collections', { name: 'X', libraryId: lib, description: 5, books: [first] })
    await both('POST', '/api/collections', { name: 'X', libraryId: lib, books: [] })
    await both('POST', '/api/collections', { name: 'X', libraryId: lib, books: [first, podcast.id] })
    await both('POST', '/api/collections', { name: 'X', libraryId: lib, books: [first, 'nope'] })

    const c = await create('/api/collections', { name: 'Contract <b>Shelf</b> &amp; co', libraryId: lib, description: 'Made by a test', books: [tale, first] }, 'COLLECTION', 'collections')
    const id = c.t.id
    const url = (s = '') => [`/api/collections/${id}${s}`, `/api/collections/${c.m.id}${s}`] as [string, string]

    await both('GET', url())
    await both('PATCH', url(), { name: 'Renamed <script>x</script>', description: 'New' })
    await both('PATCH', url(), { name: 'Renamed x', description: 'New' })
    await both('PATCH', url(), { books: [first, tale] })
    await both('PATCH', url(), { books: [first, tale] })
    await both('PATCH', url(), { description: null })

    await both('POST', url('/book'), { id: second })
    await both('POST', url('/book'), { id: second })
    await both('POST', url('/book'), { id: podcast.id })
    await both('POST', url('/book'), { id: 'nope' })
    await both('DELETE', url(`/book/${tale}`))
    await both('DELETE', url(`/book/${tale}`))
    await both('DELETE', url('/book/nope'))

    await both('POST', url('/batch/add'), { books: [tale, rivers, first, 'nope'] })
    await both('POST', url('/batch/add'), { books: [tale] })
    await both('POST', url('/batch/add'), { books: [] })
    await both('POST', url('/batch/add'), { books: ['nope'] })
    await both('POST', url('/batch/remove'), { books: [first, rivers] })
    await both('POST', url('/batch/remove'), { books: [] })
    await both('GET', '/api/collections', undefined, { shape: (b) => ({ collections: b.collections.filter((x: any) => x.id === c.t.id || x.id === c.m.id) }) })

    // A playlist made from the collection, then removed.
    const p = await create([`/api/playlists/collection/${id}`, `/api/playlists/collection/${c.m.id}`], undefined, 'PLAYLIST_FROM_COLLECTION', 'playlists')
    await both('POST', '/api/playlists/collection/nope')
    await both('DELETE', [`/api/playlists/${p.t.id}`, `/api/playlists/${p.m.id}`])
    cleanup.pop()

    await both('DELETE', url())
    cleanup.pop()
    await both('GET', url())
    await both('PATCH', url(), { name: 'gone' })
  })

  it('playlists: create, edit, add and remove items, delete', async () => {
    const lib = h.details.bookLibraryId
    const plib = h.details.podcastLibraryId
    const [first, second, tale] = ['The First Lantern', 'The Second Lantern', 'A Standalone Tale'].map((t) => books[t].id)
    const eps = podcast.media.episodes.map((e: any) => e.id)

    // Validation
    await both('POST', '/api/playlists', {})
    await both('POST', '/api/playlists', { name: 'X', libraryId: lib, description: 1 })
    await both('POST', '/api/playlists', { name: 'X', libraryId: lib, items: [{}] })
    await both('POST', '/api/playlists', { name: 'X', libraryId: lib, items: [{ libraryItemId: first }, { libraryItemId: podcast.id, episodeId: eps[0] }] })
    await both('POST', '/api/playlists', { name: 'X', libraryId: lib, items: [{ libraryItemId: 'nope' }] })
    await both('POST', '/api/playlists', { name: 'X', libraryId: plib, items: [{ libraryItemId: podcast.id, episodeId: 'nope' }] })

    const p = await create('/api/playlists', { name: 'Contract <b>List</b>', libraryId: lib, items: [{ libraryItemId: tale }, { libraryItemId: first }] }, 'PLAYLIST', 'playlists')
    const url = (s = '') => [`/api/playlists/${p.t.id}${s}`, `/api/playlists/${p.m.id}${s}`] as [string, string]

    await both('GET', url())
    await both('PATCH', url(), { libraryId: lib })
    await both('PATCH', url(), { name: 5 })
    await both('PATCH', url(), { items: [{ libraryItemId: 3 }] })
    await both('PATCH', url(), { name: 'Renamed', description: 'Words' })
    await both('PATCH', url(), { name: 'Renamed', description: 'Words' })
    await both('PATCH', url(), { items: [{ libraryItemId: first }, { libraryItemId: tale }] })
    await both('PATCH', url(), { items: [{ libraryItemId: first }] })
    await both('PATCH', url(), { items: [{ libraryItemId: 'nope' }, { libraryItemId: tale }] })

    await both('POST', url('/item'), {})
    await both('POST', url('/item'), { libraryItemId: 'nope' })
    await both('POST', url('/item'), { libraryItemId: podcast.id, episodeId: eps[0] })
    await both('POST', url('/item'), { libraryItemId: second, episodeId: eps[0] })
    await both('POST', url('/item'), { libraryItemId: second })
    await both('POST', url('/item'), { libraryItemId: second })
    await both('DELETE', url(`/item/${first}`))
    await both('DELETE', url('/item/nope'))
    await both('POST', url('/batch/add'), { items: [] })
    await both('POST', url('/batch/add'), { items: [{ libraryItemId: 'nope' }] })
    await both('POST', url('/batch/add'), { items: [{ libraryItemId: first }, { libraryItemId: tale }] })
    await both('POST', url('/batch/remove'), { items: [{ libraryItemId: first }, { libraryItemId: 'nope' }] })
    await both('GET', '/api/playlists', undefined, { shape: (b) => ({ playlists: b.playlists.filter((x: any) => x.id === p.t.id || x.id === p.m.id) }) })
    // Removing the last items removes the playlist.
    await both('POST', url('/batch/remove'), { items: [{ libraryItemId: tale }, { libraryItemId: second }] })
    cleanup.pop()
    await both('GET', url())

    // Podcast episodes.
    const e = await create('/api/playlists', { name: 'Episodes', libraryId: plib, items: [{ libraryItemId: podcast.id, episodeId: eps[0] }] }, 'EPISODE_PLAYLIST', 'playlists')
    const eurl = (s = '') => [`/api/playlists/${e.t.id}${s}`, `/api/playlists/${e.m.id}${s}`] as [string, string]
    await both('POST', eurl('/item'), { libraryItemId: podcast.id })
    await both('POST', eurl('/item'), { libraryItemId: podcast.id, episodeId: 'nope' })
    await both('POST', eurl('/item'), { libraryItemId: podcast.id, episodeId: eps[1] })
    await both('POST', eurl('/batch/add'), { items: [{ libraryItemId: podcast.id, episodeId: eps[2] }, { libraryItemId: podcast.id, episodeId: eps[0] }] })
    await both('PATCH', eurl(), { items: [eps[2], eps[1], eps[0]].map((episodeId) => ({ libraryItemId: podcast.id, episodeId })) })
    await both('DELETE', eurl(`/item/${podcast.id}/${eps[1]}`))
    await both('DELETE', eurl())
    cleanup.pop()
    await both('DELETE', eurl())
  })

  /** New users get new JWTs on each server: drop tokens before comparing. */
  const noTokens = (v: any): any => {
    if (Array.isArray(v)) return v.map(noTokens)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !['token', 'accessToken', 'refreshToken'].includes(k)).map(([k, x]) => [k, noTokens(x)]))
    return v
  }

  /** Signs in on both servers; returns the two access tokens. */
  async function signIn(username: string, password: string) {
    const t = await fetch(`${h.details.url}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
    const m = await h.ours.app.inject({ method: 'POST', url: '/login', payload: { username, password } })
    expect(m.statusCode).toBe(t.status)
    return t.status === 200 ? [(await t.json()).user.accessToken as string, m.json().user.accessToken as string] : null
  }

  it('users: create, edit, sign in, change password, delete', async () => {
    const lib = h.details.bookLibraryId
    const shape = { shape: noTokens }
    await both('GET', '/api/users', undefined, shape)
    await both('GET', '/api/users?include=latestSession', undefined, shape)
    await both('GET', `/api/users/${h.rootId}`, undefined, shape)
    await both('GET', '/api/users/nope')

    await both('POST', '/api/users', {})
    await both('POST', '/api/users', { username: 'x', password: 'y', type: 'root' })
    await both('POST', '/api/users', { username: 'root', password: 'y' })
    const u = await (async () => {
      const body = { username: 'contract-user', password: 'first-pass', type: 'user', email: 'c@example.com', isActive: true, permissions: { update: false, download: true, bogus: true, delete: 'yes', librariesAccessible: [lib] }, itemTagsSelected: [] }
      const tr = await theirs('POST', '/api/users', body)
      const mr = await h.mine('POST', '/api/users', body)
      const t = json(tr)
      const m = json(mr)
      if (tr.status === 200) cleanup.push(['DELETE', `/api/users/${t.user.id}`])
      alias(t.user?.id, m.user?.id, 'USER')
      expect(mr.status).toBe(tr.status)
      expect(h.normalise(noTokens(m))).toEqual(h.normalise(noTokens(t)))
      return { t: t.user, m: m.user }
    })()
    const url = (s = '') => [`/api/users/${u.t.id}${s}`, `/api/users/${u.m.id}${s}`] as [string, string]
    await both('GET', url(), undefined, shape)
    await both('PATCH', url(), { id: 'x' })
    await both('PATCH', url(), { email: 5 })
    await both('PATCH', url(), { type: 'root' })
    await both('PATCH', url(), { username: 'root' })
    await both('PATCH', url(), { permissions: 'all' })
    await both('PATCH', url(), { email: 'd@example.com', permissions: { upload: true, accessAllTags: false, itemTagsSelected: ['Kids'] } }, shape)
    await both('PATCH', url(), { email: 'd@example.com' }, shape)
    await both('PATCH', url(), { type: 'guest', librariesAccessible: [lib], permissions: { accessAllLibraries: false } }, shape)
    await both('PATCH', url(), { type: 'user', isActive: true, lastSeen: 1700000000000 }, shape)
    await both('PATCH', url(), { username: 'contract-user-2', password: 'second-pass' }, shape)
    await both('PATCH', url('/openid-unlink'))

    // As the new user.
    expect(await signIn('contract-user-2', 'first-pass')).toBeNull()
    const [ut, um] = (await signIn('contract-user-2', 'second-pass'))!
    const as = (t: string) => ({ headers: { authorization: `Bearer ${t}` } })
    const asUser = async (method: string, path: string | [string, string], body?: unknown) => {
      const [p1, p2] = Array.isArray(path) ? path : [path, path]
      const t = await theirs(method, p1, body, as(ut).headers)
      const m = await h.mine(method, p2, body, as(um).headers)
      expect(m.status, `${method} ${p2}: ${m.body.toString().slice(0, 200)}`).toBe(t.status)
      expect(m.body.toString(), `${method} ${p2}`).toBe(t.body.toString())
    }
    await asUser('GET', '/api/users')
    await asUser('GET', url())
    await asUser('PATCH', url(), { email: 'e@example.com' })
    await asUser('GET', [`/api/users/${h.rootId}`, `/api/users/${h.rootId}`])
    await asUser('POST', '/api/collections', { name: 'X', libraryId: lib, books: [] })
    await asUser('PATCH', '/api/settings', { language: 'de' })
    await asUser('PATCH', '/api/me/password', { password: 1, newPassword: 'x' })
    await asUser('PATCH', '/api/me/password', { password: 'wrong', newPassword: 'third-pass' })
    await asUser('PATCH', '/api/me/password', { password: 'second-pass', newPassword: '' })
    await asUser('PATCH', '/api/me/password', { password: 'second-pass', newPassword: 'third-pass' })
    expect(await signIn('contract-user-2', 'third-pass')).not.toBeNull()

    await both('DELETE', [`/api/users/${h.rootId}`, `/api/users/${h.rootId}`])
    await both('DELETE', url())
    cleanup.pop()
    await both('DELETE', url())
    await both('GET', '/api/users', undefined, shape)
  })

  it('server settings, sorting prefixes and cron validation', async () => {
    const original = json(await theirs('POST', '/api/authorize')).serverSettings
    const keys = ['dateFormat', 'language', 'sortingIgnorePrefix', 'chromecastEnabled', 'allowedOrigins', 'homeBookshelfView']
    const originalBody = Object.fromEntries(keys.map((k) => [k, original[k]]))
    cleanup.push(['PATCH', '/api/settings', originalBody], ['PATCH', '/api/sorting-prefixes', { sortingPrefixes: original.sortingPrefixes }])
    const restore = async () => {
      await both('PATCH', '/api/settings', originalBody, settings)
      await both('PATCH', '/api/sorting-prefixes', { sortingPrefixes: original.sortingPrefixes }, settings)
    }
    const settings = { shape: (b: any) => ({ ...b, serverSettings: { ...b.serverSettings, version: 'v', buildNumber: 0, backupPath: 'p', timeZone: 'tz' } }) }
    await both('PATCH', '/api/settings', 'x' as unknown)
    await both('PATCH', '/api/settings', { allowedOrigins: 'x' })
    await both('PATCH', '/api/settings', { dateFormat: 'dd/MM/yyyy', bogus: 1, sortingIgnorePrefix: !original.sortingIgnorePrefix, chromecastEnabled: true, allowedOrigins: ['https://a.example'], homeBookshelfView: 0 }, settings)
    await both('PATCH', '/api/settings', { dateFormat: 'dd/MM/yyyy' }, settings)
    await both('POST', '/api/authorize', undefined, { shape: (b: any) => ({ serverSettings: settings.shape(b).serverSettings }) })

    await both('PATCH', '/api/sorting-prefixes', {})
    await both('PATCH', '/api/sorting-prefixes', { sortingPrefixes: [' ', 3] })
    await both('PATCH', '/api/sorting-prefixes', { sortingPrefixes: [' The', 'a', 'THE', 'quiet'] }, settings)
    await both('GET', `/api/libraries/${h.details.bookLibraryId}/items?sort=media.metadata.title&minified=1`)
    await restore()
    cleanup.splice(-2)

    for (const expression of ['0 * * * *', '*/5 1-3 * * mon-fri', '61 * * * *', 'nonsense', '', '0 0 * * * *', '0 0 31 2 *']) {
      await both('POST', '/api/validate-cron', { expression })
    }
    await both('POST', '/api/validate-cron', {})
  })
  it('items: edit metadata, authors, series, chapters; batch; validation', async () => {
    const tale = books['A Standalone Tale'].id
    const first = books['The First Lantern'].id
    const orig = json(await theirs('GET', `/api/items/${tale}?expanded=1`))
    const md = orig.media.metadata
    const restoreBody = {
      metadata: {
        title: md.title, subtitle: md.subtitle, publishedYear: md.publishedYear, publishedDate: md.publishedDate, publisher: md.publisher,
        description: md.description, isbn: md.isbn, asin: md.asin, language: md.language, explicit: md.explicit, abridged: md.abridged,
        narrators: md.narrators, genres: md.genres,
        authors: md.authors.map((a: any) => ({ name: a.name })),
        series: md.series.map((s: any) => ({ name: s.name, sequence: s.sequence }))
      },
      tags: orig.media.tags
    }
    cleanup.push(['PATCH', `/api/items/${tale}/media`, restoreBody])
    const media = `/api/items/${tale}/media`

    await both('PATCH', media, { metadata: { title: 'Edited Tale', subtitle: 5, publishedYear: 2001, description: '<b>x</b><script>y</script>', explicit: true, narrators: ['N1', 'N2'], genres: ['G'], language: '' }, tags: ['t1'] })
    await both('PATCH', media, { metadata: { title: 'Edited Tale', narrators: ['N1', 'N2'] }, tags: ['t1'] })
    await both('PATCH', media, { metadata: { narrators: [1], genres: 'x' } })
    await both('GET', `/api/items/${tale}?expanded=1`)

    // A new author and series: created on each server with its own id.
    const names = md.authors.map((a: any) => ({ name: a.name }))
    const body = { metadata: { authors: [...names, { name: ' Contract Author ' }, { name: 'contract author' }, { name: 4 }], series: [...md.series.map((s: any) => ({ name: s.name, sequence: '7' })), { name: 'Contract Series', sequence: 2 }] } }
    const t = json(await theirs('PATCH', media, body))
    const m = json(await h.mine('PATCH', media, body))
    const pick = (r: any, list: string, name: string) => r.libraryItem.media.metadata[list].find((x: any) => x.name === name)?.id
    alias(pick(t, 'authors', 'Contract Author'), pick(m, 'authors', 'Contract Author'), 'NEW_AUTHOR')
    alias(pick(t, 'series', 'Contract Series'), pick(m, 'series', 'Contract Series'), 'NEW_SERIES')
    expect(h.normalise(m)).toEqual(h.normalise(t))
    await both('GET', `/api/items/${tale}?expanded=1`)
    await both('PATCH', media, { metadata: { series: [{ name: 'Contract Series', sequence: null }, { name: '' }] } })
    await both('PATCH', media, { metadata: { series: [{ name: 'contract series', sequence: '3' }] } })

    // Batch
    await both('POST', '/api/items/batch/update', [{ id: tale, mediaPayload: { metadata: { subtitle: 'Batch' } } }, { id: first, mediaPayload: { tags: ['b'] } }])
    await both('POST', '/api/items/batch/update', [{ id: tale, mediaPayload: {} }, { id: tale, mediaPayload: {} }])
    await both('POST', '/api/items/batch/update', [{ id: 'nope', mediaPayload: {} }])
    await both('POST', '/api/items/batch/update', {})
    await both('POST', '/api/items/batch/get', { libraryItemIds: [tale, first, 'nope'] })
    await both('POST', '/api/items/batch/get', {})
    await both('POST', '/api/items/batch/update', [{ id: first, mediaPayload: { tags: books['The First Lantern'].media.tags ?? [] } }])

    // Restore (the new author and series go once no book has them).
    await both('PATCH', media, restoreBody)
    cleanup.pop()
    await both('GET', `/api/items/${tale}?expanded=1`)
    await both('GET', `/api/libraries/${h.details.bookLibraryId}/authors`)
    await both('GET', `/api/libraries/${h.details.bookLibraryId}/series?limit=50`)

    // Chapters: unchanged, changed, restored.
    const chapters = orig.media.chapters
    await both('POST', `/api/items/${tale}/chapters`, { chapters })
    await both('POST', `/api/items/${tale}/chapters`, { chapters: [{ title: 1, start: 0, end: 1 }] })
    if (chapters.length) {
      cleanup.push(['POST', `/api/items/${tale}/chapters`, { chapters }])
      await both('POST', `/api/items/${tale}/chapters`, { chapters: chapters.map((c: any, i: number) => (i ? c : { ...c, title: 'Renamed' })) })
      await both('POST', `/api/items/${tale}/chapters`, { chapters })
      cleanup.pop()
    }
    await both('GET', `/api/items/${tale}/metadata-object`)

    // Validation that changes nothing
    await both('PATCH', '/api/items/nope/media', {})
    await both('DELETE', '/api/items/nope')
    await both('PATCH', `/api/items/${tale}/tracks`, {})
    await both('PATCH', `/api/items/${tale}/tracks`, { orderedFileData: [{ ino: 'nope' }] })
    await both('PATCH', `/api/items/${podcast.id}/tracks`, { orderedFileData: [{ ino: 'x' }] })
    await both('PATCH', `/api/items/${tale}/cover`, {})
    await both('PATCH', `/api/items/${tale}/cover`, { cover: '/nope.jpg' })
    await both('PATCH', `/api/items/${tale}/cover`, { cover: 'https://example.com/a.jpg' })
    await both('POST', `/api/items/${tale}/cover`, {})
    await both('DELETE', `/api/items/${tale}/file/nope`)
    await both('PATCH', `/api/items/${tale}/ebook/nope/status`)
    await both('PATCH', `/api/items/${podcast.id}/media`, { autoDownloadSchedule: 'nonsense' })
    await both('POST', '/api/items/batch/delete', {})
    await both('POST', '/api/items/batch/delete', { libraryItemIds: ['nope'] })
  })
  it('libraries: create, edit, reorder, delete', async () => {
    const original = json(await theirs('GET', '/api/libraries')).libraries as any[]
    await both('POST', '/api/libraries', {})
    await both('POST', '/api/libraries', { name: 'X', folders: [{}] })
    await both('POST', '/api/libraries', { name: 'X', folders: [{ fullPath: '/audiobooks' }], icon: 5 })
    await both('POST', '/api/libraries', { name: 'X', folders: [{ fullPath: '/audiobooks' }], settings: [] })
    await both('POST', '/api/libraries', { name: 'X', folders: [{ fullPath: '/audiobooks' }], settings: { coverAspectRatio: 'x' } })
    await both('POST', '/api/libraries', { name: 'X', folders: [{ fullPath: '/audiobooks' }], settings: { markAsFinishedPercentComplete: 101 } })
    await both('POST', '/api/libraries', { name: 'X', folders: [{ fullPath: '/audiobooks' }], provider: 'custom-nope' })

    const body = (root: string) => ({ name: 'Contract Library', folders: [{ fullPath: `${root}/audiobooks` }], settings: { coverAspectRatio: 0, markAsFinishedTimeRemaining: '5', bogus: 1, metadataPrecedence: ['absMetadata'] } })
    const tr = await theirs('POST', '/api/libraries', body(''))
    const mr = await h.mine('POST', '/api/libraries', body(h.mediaRoot))
    const t = json(tr)
    const m = json(mr)
    if (tr.status === 200) cleanup.push(['DELETE', `/api/libraries/${t.id}`])
    alias(t.id, m.id, 'NEW_LIBRARY')
    alias(t.folders[0].id, m.folders[0].id, 'NEW_FOLDER')
    expect(h.normalise(m)).toEqual(h.normalise(t))
    const url = (s = '') => [`/api/libraries/${t.id}${s}`, `/api/libraries/${m.id}${s}`] as [string, string]

    await both('PATCH', url(), { name: 5 })
    await both('PATCH', url(), { displayOrder: 'x' })
    await both('PATCH', url(), { settings: { metadataPrecedence: 'x' } })
    await both('PATCH', url(), { settings: { autoScanCronExpression: 5 } })
    await both('PATCH', url(), { settings: { markAsFinishedTimeRemaining: -1 } })
    await both('PATCH', url(), { settings: { audiobooksOnly: 'yes' } })
    await both('PATCH', url(), { name: 'Contract Library 2', icon: 'headphones', settings: { audiobooksOnly: true, autoScanCronExpression: null, markAsFinishedPercentComplete: '90' } })
    await both('PATCH', url(), { name: 'Contract Library 2' })
    await both('DELETE', url('/issues'))
    await both('POST', url('/remove-metadata'))
    await both('GET', '/api/libraries')

    // Reorder: the new library first, then back.
    const ids = original.map((l) => l.id)
    const order = (mine: boolean) => [{ id: mine ? m.id : t.id, newOrder: 1 }, ...ids.map((id, i) => ({ id, newOrder: i + 2 }))]
    await both('POST', '/api/libraries/order', {})
    await both('POST', '/api/libraries/order', [{ id: 'nope', newOrder: 1 }])
    const to = await theirs('POST', '/api/libraries/order', order(false))
    const mo = await h.mine('POST', '/api/libraries/order', order(true))
    expect(h.normalise(json(mo))).toEqual(h.normalise(json(to)))

    // Removing the folder, then the library; the others are renumbered.
    await both('PATCH', url(), { folders: [] })
    await both('DELETE', url())
    cleanup.pop()
    await both('GET', '/api/libraries')
    await both('DELETE', url())
  })

  it('authors, series, narrators, tags and genres', async () => {
    const lib = h.details.bookLibraryId
    const tale = books['A Standalone Tale'].id
    const orig = json(await theirs('GET', `/api/items/${tale}?expanded=1`)).media
    const restore = { metadata: { authors: orig.metadata.authors.map((a: any) => ({ name: a.name })), narrators: orig.metadata.narrators, genres: orig.metadata.genres }, tags: orig.tags }
    cleanup.push(['PATCH', `/api/items/${tale}/media`, restore])
    const media = `/api/items/${tale}/media`

    // Narrators, tags and genres, set on one book then renamed and removed.
    const b64 = (s: string) => Buffer.from(s).toString('base64')
    await both('PATCH', media, { metadata: { narrators: ['Contract N'], genres: ['Contract G', 'Contract G2'] }, tags: ['Contract T', 'Contract T2'] })
    await both('PATCH', `/api/libraries/${lib}/narrators/${b64('Contract N')}`, {})
    await both('PATCH', `/api/libraries/${lib}/narrators/${b64('Contract N')}`, { name: 'Contract N2' })
    await both('PATCH', `/api/libraries/${lib}/narrators/${b64('nobody')}`, { name: 'x' })
    await both('DELETE', `/api/libraries/${lib}/narrators/${b64('Contract N2')}`)
    await both('POST', '/api/tags/rename', { tag: 'Contract T' })
    await both('POST', '/api/tags/rename', { tag: 'Contract T', newTag: 'Contract T3' })
    await both('POST', '/api/tags/rename', { tag: 'Contract T3', newTag: 'Contract T2' })
    await both('DELETE', `/api/tags/${encodeURIComponent(b64('Contract T2'))}`)
    await both('POST', '/api/genres/rename', { genre: 'Contract G', newGenre: 'Contract G2' })
    await both('POST', '/api/genres/rename', {})
    await both('DELETE', `/api/genres/${encodeURIComponent(b64('Contract G2'))}`)
    await both('DELETE', `/api/genres/${encodeURIComponent(b64('nothing'))}`)
    await both('GET', `/api/items/${tale}?expanded=1`)

    // Authors: a new one is edited, merged into an existing one, and another deleted.
    const addAuthor = async (name: string, label: string) => {
      const body = { metadata: { authors: [...restore.metadata.authors, { name }] } }
      const t = json(await theirs('PATCH', media, body))
      const m = json(await h.mine('PATCH', media, body))
      const pick = (r: any) => r.libraryItem.media.metadata.authors.find((a: any) => a.name === name).id
      alias(pick(t), pick(m), label)
      cleanup.push(['DELETE', `/api/authors/${pick(t)}`])
      return [`/api/authors/${pick(t)}`, `/api/authors/${pick(m)}`] as [string, string]
    }
    const a = await addAuthor('Contract Author', 'NEW_AUTHOR')
    await both('PATCH', a, {})
    await both('PATCH', a, { name: 5 })
    await both('PATCH', a, { description: '<b>Bio</b> <i>x</i>', asin: 'B0CONTRACT', bogus: 1 })
    await both('PATCH', a, { description: '<b>Bio</b> <i>x</i>' })
    await both('PATCH', a, { name: 'Contract Author Renamed', asin: null })
    await both('GET', a)
    await both('POST', [a[0] + '/image', a[1] + '/image'], {})
    await both('POST', [a[0] + '/image', a[1] + '/image'], { url: 'ftp://x' })
    await both('DELETE', [a[0] + '/image', a[1] + '/image'])
    await both('PATCH', a, { name: restore.metadata.authors[0].name })
    cleanup.pop()
    await both('GET', a)
    const d = await addAuthor('Contract Doomed', 'DOOMED_AUTHOR')
    await both('DELETE', d)
    cleanup.pop()
    await both('GET', d)
    await both('GET', `/api/items/${tale}?expanded=1`)
    await both('PATCH', '/api/authors/nope', { name: 'x' })

    await both('PATCH', media, restore)
    cleanup.pop()

    // Series: renamed and named back (its description can't be set back to null through the API).
    const series = json(await theirs('GET', `/api/libraries/${lib}/series?limit=50`)).results.find((s: any) => s.name === 'The Lantern Cycle')
    cleanup.push(['PATCH', `/api/series/${series.id}`, { name: series.name }])
    await both('PATCH', `/api/series/${series.id}`, {})
    await both('PATCH', `/api/series/${series.id}`, { name: 5 })
    await both('PATCH', `/api/series/${series.id}`, { name: 'The Lantern Cycle Renamed' })
    await both('PATCH', `/api/series/${series.id}`, { name: 'The Lantern Cycle Renamed' })
    await both('PATCH', `/api/series/${series.id}`, { name: series.name })
    cleanup.pop()
    await both('PATCH', '/api/series/nope', { name: 'x' })
  })
  /** A multipart/form-data body. */
  function multipart(fields: Record<string, string>, files: [field: string, name: string, data: Buffer][] = []) {
    const boundary = '----shelfcontract' + Math.random().toString(16).slice(2)
    const parts: Buffer[] = []
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
    for (const [field, name, data] of files) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from('\r\n'))
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`))
    return { body: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
  }
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const container = () => process.env.ABS_CONTAINER ?? 'shelf-e2e-abs'
  const dockerRm = (p: string) => execFileSync('docker', ['exec', container(), 'rm', '-rf', p], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } })

  it('stats, tasks and filesystem', async () => {
    await both('GET', '/api/stats/server')
    await both('GET', '/api/stats/year/1999')
    await both('GET', '/api/stats/year/x')
    const sorted = { shape: (b: any) => ({ ...b, booksAddedWithCovers: [...b.booksAddedWithCovers].sort() }) }
    await both('GET', `/api/stats/year/${new Date().getFullYear()}`, undefined, sorted)
    await both('GET', '/api/tasks')
    await both('GET', '/api/tasks?include=queue')
    await both('GET', '/api/filesystem?path=relative')
    await both('GET', '/api/filesystem?path=/definitely/not/here')
    await both('POST', '/api/filesystem/pathexists', {})
    await both('POST', '/api/filesystem/pathexists', { directory: 'x', folderPath: '/nope' })
    const tale = h.items.tale
    for (const directory of [tale.relPath, 'Nobody/Nothing', `${tale.relPath}/Extra`, '../escape']) {
      const t = await theirs('POST', '/api/filesystem/pathexists', { directory, folderPath: '/audiobooks' })
      const m = await h.mine('POST', '/api/filesystem/pathexists', { directory, folderPath: `${h.mediaRoot}/audiobooks` })
      expect(m.status, directory).toBe(t.status)
      expect(m.body.toString(), directory).toBe(t.body.toString())
    }
  })

  it('uploads, covers and item downloads', async () => {
    const lib = h.details.bookLibraryId
    const folderOf = async (mine: boolean) => json(await (mine ? h.mine : theirs)('GET', `/api/libraries/${lib}`)).folders[0].id
    const [tf, mf] = [await folderOf(false), await folderOf(true)]
    alias(tf, mf, 'BOOK_FOLDER')
    const upload = async (fields: (folder: string) => Record<string, string>, files: [string, string, Buffer][], label: string) => {
      const a = multipart(fields(tf), files)
      const b = multipart(fields(mf), files)
      const t = await theirs('POST', '/api/upload', a.body, a.headers)
      const m = await h.mine('POST', '/api/upload', b.body, b.headers)
      expect(m.status, label).toBe(t.status)
      expect(m.body.toString(), label).toBe(t.body.toString())
    }
    // Every one of these is refused before anything is written, by both servers.
    await upload(() => ({ title: 'x' }), [], 'no files')
    await upload(() => ({ title: 'x' }), [['0', 'a.mp3', Buffer.from('x')]], 'no library')
    await upload((f) => ({ title: 'x', library: 'nope', folder: f }), [['0', 'a.mp3', Buffer.from('x')]], 'bad library')
    await upload(() => ({ title: 'x', library: lib, folder: 'nope' }), [['0', 'a.mp3', Buffer.from('x')]], 'bad folder')

    // A real upload goes to a library made for it, so the official server's scan of it goes when the library does.
    const libBody = (root: string) => ({ name: 'Contract Uploads', folders: [{ fullPath: `${root}/contract-upload` }] })
    const tl = json(await theirs('POST', '/api/libraries', libBody('')))
    cleanup.push(['DELETE', `/api/libraries/${tl.id}`])
    const ml = json(await h.mine('POST', '/api/libraries', libBody(h.mediaRoot)))
    try {
      const files: [string, string, Buffer][] = [['0', 'Track: 1?.mp3', Buffer.from('one')], ['1', 'notes.txt', Buffer.from('two')]]
      const send = (l: any) => multipart({ title: 'A <Book>', author: 'Some/One', series: '', library: l.id, folder: l.folders[0].id }, files)
      const a = send(tl)
      const b = send(ml)
      const t = await theirs('POST', '/api/upload', a.body, a.headers)
      const m = await h.mine('POST', '/api/upload', b.body, b.headers)
      expect(m.status).toBe(t.status)
      expect(m.body.toString()).toBe(t.body.toString())
      const dir = `${h.mediaRoot}/contract-upload/SomeOne/A Book`
      expect(fs.readdirSync(dir).sort()).toEqual(['Track - 1.mp3', 'notes.txt'])
      expect(fs.readFileSync(`${dir}/notes.txt`, 'utf8')).toBe('two')
      // Ours refuses to write over what is there (the official v2.38.0 overwrites, so it isn't asked).
      const again = await h.mine('POST', '/api/upload', b.body, b.headers)
      expect([again.status, json(again).code]).toEqual([409, 'UPLOAD_PATH_EXISTS'])
      const escape = multipart({ title: '..', library: ml.id, folder: ml.folders[0].id }, files)
      expect((await h.mine('POST', '/api/upload', escape.body, escape.headers)).body.toString()).toBe('Invalid upload path')
      const dupes = multipart({ title: 'Dupes', library: ml.id, folder: ml.folders[0].id }, [files[0]!, ['2', 'TRACK - 1.mp3', Buffer.from('x')]])
      const d = await h.mine('POST', '/api/upload', dupes.body, dupes.headers)
      expect([d.status, json(d).code]).toEqual([409, 'UPLOAD_DUPLICATE_FILENAME'])
      expect(fs.existsSync(`${h.mediaRoot}/contract-upload/Dupes`)).toBe(false)
    } finally {
      await theirs('DELETE', `/api/libraries/${tl.id}`)
      cleanup.pop()
      dockerRm('/contract-upload')
    }

    // Covers: upload, then remove, on a book that has none.
    const tale = h.items.tale
    expect(tale.media.coverPath).toBeNull()
    const coverName = { shape: (b: any) => ({ ...b, cover: b.cover?.split('/').slice(-2).join('/') }) }
    const cover = `/api/items/${tale.id}/cover`
    cleanup.push(['DELETE', cover])
    try {
      const up = multipart({}, [['cover', 'front.PNG', PNG]])
      await both('POST', cover, up.body, { headers: up.headers, ...coverName })
      const bad = multipart({}, [['cover', 'front.gif', PNG]])
      await both('POST', cover, bad.body, { headers: bad.headers })
      await both('GET', `/api/items/${tale.id}`, undefined, { shape: (b: any) => ({ ...b, media: { ...b.media, coverPath: b.media.coverPath?.split('/').slice(-2).join('/') } }) })
      await both('DELETE', cover)
      await both('DELETE', cover)
      await both('GET', `/api/items/${tale.id}`)
    } finally {
      cleanup.pop()
      await theirs('DELETE', cover)
      dockerRm(`/metadata/items/${tale.id}/cover.png`)
    }

    // Downloads: a folder as a zip (the bytes differ: entry times), and a single-file item as itself.
    const zt = await theirs('GET', `/api/items/${tale.id}/download`)
    const zm = await h.mine('GET', `/api/items/${tale.id}/download`)
    expect([zm.status, zm.headers['content-type'], zm.headers['content-disposition']]).toEqual([zt.status, zt.headers['content-type'], zt.headers['content-disposition']])
    expect(zm.body.subarray(0, 2).toString()).toBe('PK')
    await both('GET', '/api/items/nope/download')
    const dl = (s: string) => `/api/libraries/${h.details.bookLibraryId}/download${s}`
    await both('GET', dl(''))
    await both('GET', dl('?ids=nope'))
    const lt = await theirs('GET', dl(`?ids=${tale.id},${h.items.lantern.id},nope`))
    const lm = await h.mine('GET', dl(`?ids=${tale.id},${h.items.lantern.id},nope`))
    expect([lm.status, lm.headers['content-type'], /^attachment; filename="LibraryItems-\d+\.zip"$/.test(lm.headers['content-disposition']!)]).toEqual([lt.status, lt.headers['content-type'], true])
    await both('GET', '/api/tags')
    await both('GET', '/api/genres')
  })

  it('ebook file status: primary to supplementary and back', async () => {
    const ebook = h.items.ebook
    const file = ebook.libraryFiles.find((f: any) => f.fileType === 'ebook')
    const url = `/api/items/${ebook.id}/ebook/${file.ino}/status`
    cleanup.push(['PATCH', url])
    await both('PATCH', url)
    await both('GET', `/api/items/${ebook.id}`)
    await both('PATCH', url)
    cleanup.pop()
    await both('GET', `/api/items/${ebook.id}`)
    const tale = h.items.tale
    await both('PATCH', `/api/items/${tale.id}/ebook/${tale.media.audioFiles[0].ino}/status`)
  })

  it('item delete (ours only: its database is a copy)', async () => {
    // A file first: the lantern loses one audio file, from disk and from its tracks.
    const lantern = h.items.lantern
    const audio = lantern.media.audioFiles[0]
    expect((await h.mine('DELETE', `/api/items/${lantern.id}/file/${audio.ino}`)).status).toBe(200)
    const after = json(await h.mine('GET', `/api/items/${lantern.id}`))
    expect(after.media.audioFiles.map((a: any) => a.ino)).toEqual(lantern.media.audioFiles.slice(1).map((a: any) => a.ino))
    expect(after.libraryFiles.some((f: any) => f.ino === audio.ino)).toBe(false)
    expect(fs.existsSync(audio.metadata.path.replace(/^\/audiobooks/,`${h.mediaRoot}/audiobooks`))).toBe(false)
    expect(after.isMissing).toBe(lantern.media.audioFiles.length === 1)

    const tale = h.items.tale
    const authors = async () => json(await h.mine('GET', `/api/libraries/${h.details.bookLibraryId}/authors`)).authors.map((a: any) => [a.name, a.numBooks])
    const before = await authors()
    expect((await h.mine('DELETE', `/api/items/${tale.id}?hard=1`)).status).toBe(200)
    expect((await h.mine('GET', `/api/items/${tale.id}`)).status).toBe(404)
    expect(fs.existsSync(tale.path.replace(/^\/audiobooks/, `${h.mediaRoot}/audiobooks`))).toBe(false)
    // Jane Writer keeps her other books; the count drops by one.
    expect(await authors()).toEqual(before.map(([n, c]: [string, number]) => [n, n === 'Jane Writer' ? c - 1 : c]))
    expect((await h.mine('POST', '/api/items/batch/delete', { libraryItemIds: [tale.id] })).status).toBe(404)
  })
})
