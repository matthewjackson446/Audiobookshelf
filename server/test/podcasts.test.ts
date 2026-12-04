import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const tools = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools')

interface FeedEpisode {
  title: string
  file: string
  date: string
  guid: string
}

function rss(title: string, base: string, episodes: FeedEpisode[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
  <title>${title}</title>
  <itunes:author>Pod Host</itunes:author>
  <description>A show about &lt;b&gt;tests&lt;/b&gt;.</description>
  <language>en</language>
  <itunes:image href="${base}/cover.jpg"/>
  <itunes:category text="Technology"/>
  ${episodes
    .map(
      (e, i) => `<item>
    <title>${e.title}</title>
    <description>Episode ${i + 1} notes</description>
    <pubDate>${e.date}</pubDate>
    <guid>${e.guid}</guid>
    <itunes:episode>${i + 1}</itunes:episode>
    <enclosure url="${base}/${e.file}" length="11" type="audio/mpeg"/>
  </item>`
    )
    .join('\n  ')}
</channel>
</rss>`
}

// Episodes are downloaded through stand-ins for ffmpeg and ffprobe (test/tools), from feeds served locally.
describe('podcasts', () => {
  let s: TestServer
  let dir: string
  let root: string
  let token = ''
  let libraryId = ''
  let folderId = ''
  let base = ''
  let itemId = ''
  let feedServer: http.Server
  const ffmpegLog = () => fs.readFileSync(path.join(dir, 'ffmpeg.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
  const events: { evt: string; data: any }[] = []
  const feeds: Record<string, FeedEpisode[]> = {
    show: [
      { title: 'Second Steps', file: 'ep2.mp3', date: 'Tue, 02 Jan 2024 10:00:00 GMT', guid: 'g-2' },
      { title: 'First Steps', file: 'ep1.mp3', date: 'Mon, 01 Jan 2024 10:00:00 GMT', guid: 'g-1' }
    ],
    other: [{ title: 'Other One', file: 'ep1.mp3', date: 'Mon, 01 Jan 2024 10:00:00 GMT', guid: 'o-1' }]
  }
  const savedEnv = { ...process.env }

  const api = async (method: string, url: string, body?: unknown) => {
    const r = await s.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    return { status: r.statusCode, type: String(r.headers['content-type'] ?? ''), body: String(r.headers['content-type'] ?? '').includes('json') ? r.json() : r.body }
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
  const episodesOf = async (id: string) => (await api('GET', `/api/items/${id}?expanded=1`)).body.media.episodes as any[]

  beforeAll(async () => {
    feedServer = http.createServer((req, res) => {
      const url = req.url ?? ''
      const feed = /^\/(\w+)\.xml$/.exec(url)?.[1]
      if (feed && feeds[feed]) {
        res.writeHead(200, { 'content-type': 'application/rss+xml' })
        return res.end(rss(feed === 'show' ? 'The Test Show' : 'Another Show', base, feeds[feed]!))
      }
      if (url === '/cover.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpeg' })
        return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]))
      }
      if (url.endsWith('.mp3')) {
        res.writeHead(200, { 'content-type': 'audio/mpeg' })
        return res.end(`audio ${url}`)
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => feedServer.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}`

    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-podcasts-'))
    root = path.join(dir, 'podcasts').replace(/\\/g, '/')
    fs.mkdirSync(root)
    process.env.DISABLE_SSRF_REQUEST_FILTER = '1'
    process.env.FAKE_FFMPEG_LOG = path.join(dir, 'ffmpeg.log')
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
    token = (await initAndLogin(s)).user.accessToken
    const lib = await api('POST', '/api/libraries', { name: 'Podcasts', folders: [{ fullPath: root }], mediaType: 'podcast' })
    expect(lib.status).toBe(200)
    libraryId = lib.body.id
    folderId = lib.body.folders[0].id
  })
  afterAll(async () => {
    await s.close()
    await new Promise((r) => feedServer.close(r))
    process.env = savedEnv
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reads a feed', async () => {
    expect((await api('POST', '/api/podcasts/feed', { rssFeed: 'not a url' })).status).toBe(400)
    expect((await api('POST', '/api/podcasts/feed', { rssFeed: `${base}/missing.xml` })).body).toBe('Podcast RSS feed request failed or invalid response data')
    const r = await api('POST', '/api/podcasts/feed', { rssFeed: `${base}/show.xml` })
    expect(r.status).toBe(200)
    expect(r.body.podcast.metadata).toMatchObject({ title: 'The Test Show', author: 'Pod Host', language: 'en', image: `${base}/cover.jpg`, categories: ['Technology'] })
    expect(r.body.podcast.episodes.map((e: any) => [e.title, e.guid, e.enclosure.url])).toEqual([
      ['Second Steps', 'g-2', `${base}/ep2.mp3`],
      ['First Steps', 'g-1', `${base}/ep1.mp3`]
    ])
  })

  it('creates a podcast, with its cover in the folder and an auto-download cron', async () => {
    const media = { metadata: { title: 'The Test Show', author: 'Pod Host', feedUrl: `${base}/show.xml`, imageUrl: `${base}/cover.jpg`, description: '<p>Hi</p><script>x</script>' }, autoDownloadEpisodes: true }
    const podcastPath = `${root}/The Test Show`
    expect((await api('POST', '/api/podcasts', { media, libraryId, folderId, path: '/elsewhere/x' })).status).toBe(400)
    expect((await api('POST', '/api/podcasts', { media, libraryId, folderId: 'nope', path: podcastPath })).body).toBe('Folder not found')
    expect((await api('POST', '/api/podcasts', { media: { ...media, autoDownloadSchedule: 'bad' }, libraryId, folderId, path: podcastPath })).status).toBe(400)
    const r = await api('POST', '/api/podcasts', { media, libraryId, folderId, path: podcastPath })
    expect(r.status).toBe(200)
    itemId = r.body.id
    expect(r.body.path).toBe(podcastPath)
    expect(r.body.relPath).toBe('The Test Show')
    expect(r.body.media.metadata).toMatchObject({ title: 'The Test Show', feedUrl: `${base}/show.xml`, description: '<p>Hi</p>' })
    expect(r.body.media.autoDownloadEpisodes).toBe(true)
    expect(r.body.media.coverPath).toBe(`${podcastPath}/cover.jpg`)
    // Upstream builds this entry by hand with the extension's dot dropped, so its file type reads as unknown.
    expect(r.body.libraryFiles.map((f: any) => [f.fileType, f.metadata.filename, f.metadata.ext])).toEqual([['unknown', 'cover.jpg', 'jpg']])
    expect(fs.existsSync(`${podcastPath}/cover.jpg`)).toBe(true)
    expect(events.some((e) => e.evt === 'item_added' && e.data.id === itemId)).toBe(true)
    expect(s.ctx.podcasts.crons.scheduleFor(itemId)).toBe('0 * * * *')
    expect((await api('POST', '/api/podcasts', { media, libraryId, folderId, path: podcastPath })).body).toBe('Podcast already exists')
  })

  it('moves the podcast between crons when its schedule changes', async () => {
    await api('PATCH', `/api/items/${itemId}/media`, { autoDownloadSchedule: '30 2 * * *' })
    expect(s.ctx.podcasts.crons.scheduleFor(itemId)).toBe('30 2 * * *')
    await api('PATCH', `/api/items/${itemId}/media`, { autoDownloadEpisodes: false })
    expect(s.ctx.podcasts.crons.scheduleFor(itemId)).toBe(null)
  })

  it('downloads episodes through ffmpeg, tagged, one at a time', async () => {
    const feed = (await api('POST', '/api/podcasts/feed', { rssFeed: `${base}/show.xml` })).body.podcast
    expect((await api('POST', `/api/podcasts/${itemId}/download-episodes`, [])).status).toBe(400)
    expect((await api('POST', `/api/podcasts/${itemId}/download-episodes`, feed.episodes)).status).toBe(200)
    await until(() => events.filter((e) => e.evt === 'episode_download_finished').length === 2 && true, 'both downloads')
    expect(events.filter((e) => e.evt.startsWith('episode_download')).map((e) => e.evt)).toEqual([
      'episode_download_started',
      'episode_download_queued',
      'episode_download_finished',
      'episode_download_started',
      'episode_download_finished'
    ])
    const finished = events.find((e) => e.evt === 'episode_download_finished')!.data
    expect(finished).toMatchObject({ episodeDisplayTitle: 'Second Steps', libraryItemId: itemId, libraryId, isFinished: true, failed: false, podcastTitle: 'The Test Show', startedAt: null })

    const added = events.filter((e) => e.evt === 'episode_added').map((e) => e.data)
    expect(added.map((e) => [e.title, e.libraryItemId, e.libraryItem.id, e.audioFile.duration])).toEqual([
      ['Second Steps', itemId, itemId, 61.5],
      ['First Steps', itemId, itemId, 61.5]
    ])
    expect(fs.readFileSync(`${root}/The Test Show/Second Steps.mp3`, 'utf8')).toBe('audio /ep2.mp3')

    const args = ffmpegLog()[0]!
    expect(args.slice(0, 11)).toEqual(['-i', 'pipe:0', '-y', '-loglevel', 'debug', '-c:a', 'copy', '-map', '0:a', '-metadata', 'podcast=1'])
    expect(args).toEqual(expect.arrayContaining(['album=The Test Show', 'artist=Pod Host', 'title=Second Steps', 'track=1', 'year=2024', 'comment=Episode 1 notes']))
    expect(args[args.length - 1]).toBe(`${root}/The Test Show/Second Steps.mp3`)

    const eps = await episodesOf(itemId)
    expect(eps.map((e) => [e.title, e.guid, e.enclosure.url, e.publishedAt])).toEqual(
      expect.arrayContaining([
        ['Second Steps', 'g-2', `${base}/ep2.mp3`, Date.parse('2024-01-02T10:00:00Z')],
        ['First Steps', 'g-1', `${base}/ep1.mp3`, Date.parse('2024-01-01T10:00:00Z')]
      ])
    )
    const item = (await api('GET', `/api/items/${itemId}?expanded=1`)).body
    expect(item.media.episodes.length).toBe(2)
    expect(item.libraryFiles.map((f: any) => f.metadata.filename).sort()).toEqual(['First Steps.mp3', 'Second Steps.mp3', 'cover.jpg'])
    expect(item.size).toBe(item.libraryFiles.reduce((n: number, f: any) => n + f.metadata.size, 0))
    expect((await api('GET', `/api/podcasts/${itemId}/downloads`)).body).toEqual({ downloads: [] })
    expect((await api('GET', `/api/libraries/${libraryId}/episode-downloads`)).body).toEqual({ queue: [] })
  })

  it('names a second episode with the same title apart, and retries without tagging when ffmpeg fails', async () => {
    const feed = (await api('POST', '/api/podcasts/feed', { rssFeed: `${base}/show.xml` })).body.podcast
    process.env.FAKE_FFMPEG_FAIL = '1'
    const before = events.filter((e) => e.evt === 'episode_added').length
    await api('POST', `/api/podcasts/${itemId}/download-episodes`, [{ ...feed.episodes[0], guid: 'g-2b', enclosure: { ...feed.episodes[0].enclosure, url: `${base}/ep2b.mp3` } }])
    await until(() => events.filter((e) => e.evt === 'episode_added').length === before + 1, 'the untagged download')
    delete process.env.FAKE_FFMPEG_FAIL
    const ep = events.filter((e) => e.evt === 'episode_added').at(-1)!.data
    expect(ep.audioFile.metadata.filename).toMatch(/^Second Steps \([0-9a-f-]{36}\)\.mp3$/)
    expect(fs.readFileSync(ep.audioFile.metadata.path, 'utf8')).toBe('audio /ep2b.mp3')
  })

  it('reads, updates and deletes an episode', async () => {
    const eps = await episodesOf(itemId)
    const ep = eps.find((e) => e.guid === 'g-2b')
    const one = await api('GET', `/api/podcasts/${itemId}/episode/${ep.id}`)
    expect(one.body).toMatchObject({ id: ep.id, libraryItemId: itemId, title: 'Second Steps' })
    expect(one.body.audioTrack).toBeUndefined()
    expect((await api('GET', `/api/podcasts/${itemId}/episode/nope`)).status).toBe(404)

    const patched = await api('PATCH', `/api/podcasts/${itemId}/episode/${ep.id}`, {
      title: 'Second Steps (again)',
      description: '<b>ok</b><script>bad()</script>',
      season: 2,
      publishedAt: 1700000000000,
      enclosure: { url: 'https://example.com/x.mp3', length: 5 },
      chapters: [{ id: 0, title: 'Intro', start: 1, end: 10 }]
    })
    expect(patched.status).toBe(200)
    const after = patched.body.media.episodes.find((e: any) => e.id === ep.id)
    expect(after).toMatchObject({
      title: 'Second Steps (again)',
      description: '<b>ok</b>',
      season: '',
      publishedAt: 1700000000000,
      enclosure: { url: 'https://example.com/x.mp3', type: null, length: '5' },
      chapters: [{ id: 0, title: 'Intro', start: 1, end: 10 }]
    })

    const del = await api('DELETE', `/api/podcasts/${itemId}/episode/${ep.id}?hard=1`)
    expect(del.status).toBe(200)
    expect(del.body.media.episodes.some((e: any) => e.id === ep.id)).toBe(false)
    expect(del.body.media.numEpisodes ?? del.body.media.episodes.length).toBe(2)
    expect(fs.existsSync(ep.audioFile.metadata.path)).toBe(false)
    expect(del.body.libraryFiles.some((f: any) => f.ino === ep.audioFile.ino)).toBe(false)
  })

  it('checks for new episodes', async () => {
    expect((await api('GET', `/api/podcasts/${itemId}/checknew`)).body).toEqual({ episodes: [] })
    // Checked from the last check: a newer episode is found and downloaded.
    feeds.show!.unshift({ title: 'Third Steps', file: 'ep3.mp3', date: new Date(Date.now() + 60_000).toUTCString(), guid: 'g-3' })
    const r = await api('GET', `/api/podcasts/${itemId}/checknew?limit=5`)
    expect(r.body.episodes.map((e: any) => e.title)).toEqual(['Third Steps'])
    await until(async () => (await episodesOf(itemId)).some((e) => e.guid === 'g-3'), 'the new episode')
    // A scheduled check counts from the newest episode, so it finds nothing more.
    expect(await s.ctx.podcasts.runEpisodeCheck(itemId)).toBe(false) // auto-download was turned off above
  })

  it('turns auto-download off after too many failed checks', async () => {
    process.env.MAX_FAILED_EPISODE_CHECKS = '2'
    await api('PATCH', `/api/items/${itemId}/media`, { autoDownloadEpisodes: true, metadata: { feedUrl: `${base}/gone.xml` } })
    expect(await s.ctx.podcasts.runEpisodeCheck(itemId)).toBe(true)
    expect(await s.ctx.podcasts.runEpisodeCheck(itemId)).toBe(false)
    expect((await api('GET', `/api/items/${itemId}`)).body.media.autoDownloadEpisodes).toBe(false)
    await api('PATCH', `/api/items/${itemId}/media`, { metadata: { feedUrl: `${base}/show.xml` } })
  })

  it('matches episodes that have no enclosure to the feed', async () => {
    const ep = (await episodesOf(itemId)).find((e) => e.guid === 'g-1')
    s.db.prepare('UPDATE podcastEpisodes SET enclosureURL = NULL, subtitle = NULL WHERE id = ?').run(ep.id)
    const r = await api('POST', `/api/podcasts/${itemId}/match-episodes`)
    expect(r.body).toEqual({ numEpisodesUpdated: 1 })
    expect((await episodesOf(itemId)).find((e) => e.id === ep.id).enclosure.url).toBe(`${base}/ep1.mp3`)
    expect((await api('GET', `/api/podcasts/${itemId}/search-episode?title=First`)).body.episodes[0].episode.title).toBe('First Steps')
    expect((await api('GET', `/api/podcasts/${itemId}/search-episode`)).status).toBe(500)
  })

  it('imports and exports OPML', async () => {
    const opml = `<?xml version="1.0"?><opml version="1.0"><body><outline type="rss" text="Another Show" xmlUrl="${base}/other.xml"/><outline type="rss" text="Missing" xmlUrl="${base}/missing.xml"/></body></opml>`
    expect((await api('POST', '/api/podcasts/opml/parse', {})).status).toBe(400)
    const parsed = await api('POST', '/api/podcasts/opml/parse', { opmlText: opml })
    expect(parsed.body.feeds).toEqual([
      { title: 'Another Show', feedUrl: `${base}/other.xml` },
      { title: 'Missing', feedUrl: `${base}/missing.xml` }
    ])
    expect((await api('POST', '/api/podcasts/opml/create', { feeds: ['x'], libraryId, folderId })).status).toBe(400)
    expect((await api('POST', '/api/podcasts/opml/create', { feeds: [`${base}/other.xml`], libraryId: 'nope', folderId })).body).toBe('Folder not found')
    const tasksBefore = events.length
    expect((await api('POST', '/api/podcasts/opml/create', { feeds: parsed.body.feeds.map((f: any) => f.feedUrl), libraryId, folderId })).status).toBe(200)
    await until(() => events.slice(tasksBefore).some((e) => e.evt === 'task_finished' && e.data.action === 'opml-import'), 'the import')
    const taskEvents = events.slice(tasksBefore).filter((e) => e.evt.startsWith('task_'))
    expect(taskEvents.map((e) => [e.evt, e.data.action, e.data.isFailed])).toEqual([
      ['task_started', 'opml-import', false],
      ['task_started', 'opml-import-feed', true],
      ['task_finished', 'opml-import', false]
    ])
    expect(taskEvents[2]!.data.description).toBe('Added 1 podcasts')

    const titles = await api('GET', `/api/libraries/${libraryId}/podcast-titles`)
    expect(titles.body.podcasts.map((p: any) => p.title).sort()).toEqual(['Another Show', 'The Test Show'])
    const out = await api('GET', `/api/libraries/${libraryId}/opml`)
    expect(out.type).toContain('application/xml')
    expect(out.body).toContain(`xmlUrl="${base}/other.xml"`)
    expect(out.body).toContain('text="The Test Show"')
  })

  it('validates the iTunes search', async () => {
    expect((await api('GET', '/api/search/podcast')).body).toEqual({ error: 'Query parameter "term" is required' })
    expect((await api('GET', '/api/search/podcast?term=a&term=b')).status).toBe(400)
    expect((await api('GET', '/api/search/podcast?term=')).body).toBeNull()
  })
})
