import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

/**
 * Playback and progress (milestone 3) compared with a live official server: the same sequence of calls (start a
 * session, fetch tracks, sync, close, progress, bookmarks, offline sessions) runs against both, and each response
 * must match once per-server values (new ids, timestamps, IPs, file locations) are normalised.
 *
 * This changes the official server's state (sessions, progress, bookmarks), so run.sh runs it on its own, after the
 * read-only contract tests, with a fresh copy of the database.
 */
const enabled = !!absDb && process.env.CONTRACT_PLAYBACK === '1'

describe.skipIf(!enabled)('contract: playback and progress against the official server', () => {
  const h = dualHarness()
  const { theirs, mine, both, file, json, alias, normalise } = h
  const runDevice = `contract-${randomUUID()}`
  const created: { theirs: string[] } = { theirs: [] }

  afterAll(async () => {
    // Leave the official server as we found it, apart from progress (which has no undo).
    for (const id of created.theirs) await theirs('DELETE', `/api/sessions/${id}`)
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
    const tale = h.items.tale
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
    await both('GET', `/api/users/${h.rootId}/listening-sessions?itemsPerPage=2&page=0`)
    await both('GET', `/api/users/${h.rootId}/listening-stats`)
    await both('GET', '/api/sessions?sort=timeListening&desc=1&itemsPerPage=3')
    await both('GET', `/api/sessions?user=${h.rootId}&sort=displayTitle&itemsPerPage=2&page=1`)
    // Covers and the order of books are random picks: compare the counts and the totals.
    await both('GET', `/api/me/stats/year/${new Date().getFullYear()}`, undefined, {
      shape: (b) => ({ ...b, booksWithCovers: b.booksWithCovers.length, finishedBooksWithCovers: b.finishedBooksWithCovers.length })
    })
    await both('GET', '/api/me/stats/year/1999')
  })

  it('a second play on the same device closes the first; podcast episodes play too', async () => {
    const first = await play(h.items.lantern, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] })
    const second = await play(h.items.lantern, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] })
    await both('GET', [`/api/session/${first.t.id}`, `/api/session/${first.m.id}`])
    await both('GET', [`/api/session/${second.t.id}`, `/api/session/${second.m.id}`])
    const ep = h.items.podcast.media.episodes[0]
    const epSession = await play(h.items.podcast, { deviceInfo: deviceInfo(), supportedMimeTypes: ['audio/mpeg'] }, ep.id)
    await both('POST', [`/api/session/${epSession.t.id}/sync`, `/api/session/${epSession.m.id}/sync`], { currentTime: 10, timeListened: 10 })
    await both('GET', `/api/me/progress/${h.items.podcast.id}/${ep.id}`)
    await both('POST', [`/api/session/${epSession.t.id}/close`, `/api/session/${epSession.m.id}/close`], {})
    await both('GET', `/api/me/item/listening-sessions/${h.items.podcast.id}/${ep.id}`)
    await both('GET', '/api/me/items-in-progress')
  })

  it('rejects what it should', async () => {
    await both('POST', `/api/items/${h.items.ebook.id}/play`, {})
    await both('POST', `/api/items/${h.items.tale.id}/play/not-an-episode`, {})
    await both('POST', `/api/items/${h.items.podcast.id}/play/not-an-episode`, {})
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
    const lantern = h.items.lantern
    const ep = h.items.podcast.media.episodes[1]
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
    await both('PATCH', `/api/me/progress/${h.items.podcast.id}/${ep.id}`, { currentTime: 5, duration: 30, ebookProgress: 0.25 })
    await both('GET', `/api/me/progress/${h.items.podcast.id}/${ep.id}`)
    await both('PATCH', `/api/me/progress/${h.items.tale.id}/${ep.id}`, { currentTime: 5 })
    await both('PATCH', `/api/me/progress/${h.items.podcast.id}`, { currentTime: 5 })
    await both('PATCH', '/api/me/progress/00000000-0000-4000-8000-000000000000', { currentTime: 5 })
    await both('PATCH', '/api/me/progress/batch/update', [
      { libraryItemId: h.items.tale.id, currentTime: 40, duration: 80 },
      { libraryItemId: h.items.podcast.id, episodeId: ep.id, currentTime: 12 },
      { libraryItemId: 'missing', currentTime: 1 }
    ])
    await both('PATCH', '/api/me/progress/batch/update', [])
    await both('PATCH', '/api/me/progress/batch/update', {})
    await both('GET', `/api/me/progress/${h.items.tale.id}`)

    // Hiding from Continue Listening, and deleting: progress ids differ per server.
    const t = json(await theirs('GET', `/api/me/progress/${h.items.tale.id}`))
    const m = json(await mine('GET', `/api/me/progress/${h.items.tale.id}`))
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
    const id = h.items.tale.id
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
      libraryItemId: h.items.lantern.id,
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
    await both('GET', `/api/me/progress/${h.items.lantern.id}`)
    await both('POST', '/api/session/local', local(randomUUID(), { libraryItemId: 'missing' }))
    const second = randomUUID()
    alias(second, second, 'LOCAL2')
    await both('POST', '/api/session/local-all', { deviceInfo: deviceInfo(), sessions: [local(second, { updatedAt: now - 10 * 60_000, currentTime: 10 }), local(randomUUID(), { libraryItemId: 'gone' })] }, {
      shape: (b) => ({ results: b.results.map((r: any) => ({ ...r, id: r.success ? r.id : 'failed' })) })
    })
    // An older local session doesn't overwrite newer progress.
    await both('GET', `/api/me/progress/${h.items.lantern.id}`)
    created.theirs.push(uuid, second)
  })

  it('ebooks', async () => {
    const e = h.items.ebook
    await file([`/api/items/${e.id}/ebook`, `/api/items/${e.id}/ebook`])
    await file([`/api/items/${e.id}/ebook/${e.media.ebookFile.ino}`, `/api/items/${e.id}/ebook/${e.media.ebookFile.ino}`])
    await both('GET', `/api/items/${h.items.tale.id}/ebook`)
    const audioIno = h.items.tale.media.audioFiles[0].ino
    await both('GET', `/api/items/${h.items.tale.id}/ebook/${audioIno}`)
  })

  it('transcode sessions hand out an HLS playlist track', async () => {
    const s = await play(h.items.tale, { deviceInfo: deviceInfo(), forceTranscode: true })
    expect(s.m.playMethod).toBe(2)
    expect(s.m.audioTracks[0].contentUrl).toBe(`/hls/${s.m.id}/output.m3u8`)
    // The playlist itself is checked in Docker, where ffmpeg runs (docs/api-parity.md).
    await both('POST', [`/api/session/${s.t.id}/close`, `/api/session/${s.m.id}/close`], {})
  })
})
