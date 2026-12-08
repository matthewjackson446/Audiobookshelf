import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { io } from 'socket.io-client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword } from '../src/auth/login.js'
import { users } from '../src/models/user.js'
import { LibraryFixture } from './fixtures.js'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const bearer = (t: string) => ({ authorization: `Bearer ${t}` })

describe('playback and progress', () => {
  let s: TestServer
  let dir: string
  let root: string
  let lib: LibraryFixture
  let book: { bookId: string; itemId: string }
  const audio = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251))

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-play-'))
    fs.writeFileSync(path.join(dir, '01.mp3'), audio)
    fs.writeFileSync(path.join(dir, '02.m4b'), audio)
    s = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata'), FFMPEG_PATH: path.join(dir, 'no-ffmpeg') })
    root = (await initAndLogin(s)).user.accessToken
    lib = new LibraryFixture(s.db)
    const author = lib.author('Jane Writer')
    book = lib.book({
      title: 'The Long Book',
      authors: [author],
      narrators: ['Nora Reader'],
      genres: ['Fantasy'],
      files: [
        { path: path.join(dir, '01.mp3'), duration: 1000, mimeType: 'audio/mpeg' },
        { path: path.join(dir, '02.m4b'), duration: 2000, mimeType: 'audio/mp4' }
      ]
    })
  })
  afterEach(async () => {
    await s.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const req = (method: string, url: string, payload?: unknown, token = root) =>
    s.app.inject({ method: method as 'GET', url, headers: bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) })
  const play = (payload: Record<string, unknown> = {}) =>
    req('POST', `/api/items/${book.itemId}/play`, { supportedMimeTypes: ['audio/mpeg', 'audio/mp4'], mediaPlayer: 'test', deviceInfo: { deviceId: 'dev-1', clientName: 'Test', clientVersion: '1.0' }, ...payload })

  it('starts a direct-play session from saved progress and serves its tracks with ranges', async () => {
    await req('PATCH', `/api/me/progress/${book.itemId}`, { currentTime: 1500, duration: 3000 })
    const res = await play()
    expect(res.statusCode).toBe(200)
    const session = res.json()
    expect(session).toMatchObject({
      libraryItemId: book.itemId,
      bookId: book.bookId,
      mediaType: 'book',
      playMethod: 0,
      mediaPlayer: 'test',
      displayTitle: 'The Long Book',
      displayAuthor: 'Jane Writer',
      duration: 3000,
      startTime: 1500,
      currentTime: 1500,
      timeListening: 0,
      deviceInfo: { deviceId: 'dev-1', clientName: 'Test', clientVersion: '1.0' },
      mediaMetadata: { title: 'The Long Book', narrators: ['Nora Reader'] },
      libraryItem: { id: book.itemId }
    })
    expect(session.audioTracks.map((t: any) => [t.index, t.startOffset, t.contentUrl])).toEqual([
      [1, 0, `/api/items/${book.itemId}/file/1`],
      [2, 1000, `/api/items/${book.itemId}/file/2`]
    ])

    const whole = await req('GET', `/api/items/${book.itemId}/file/1`)
    expect(whole.statusCode).toBe(200)
    expect(whole.headers['content-type']).toBe('audio/mpeg')
    expect(whole.rawPayload.equals(audio)).toBe(true)

    // m4b gets audio/mp4, which Express (and so upstream) can't guess.
    const ranged = await s.app.inject({ url: `/api/items/${book.itemId}/file/2?token=${root}`, headers: { range: 'bytes=10-19' } })
    expect(ranged.statusCode).toBe(206)
    expect(ranged.headers['content-type']).toBe('audio/mp4')
    expect(ranged.rawPayload.equals(audio.subarray(10, 20))).toBe(true)

    // Casting players fetch tracks of an open session without a token.
    const pub = await s.app.inject({ url: `/public/session/${session.id}/track/2` })
    expect(pub.statusCode).toBe(200)
    expect((await s.app.inject({ url: `/public/session/${session.id}/track/3` })).statusCode).toBe(404)
    expect((await req('GET', `/api/items/${book.itemId}/file/99`)).statusCode).toBe(404)
  })

  it('syncs listening time and progress, then closes and stores the session', async () => {
    const session = (await play()).json()
    expect((await req('POST', `/api/session/${session.id}/sync`, { currentTime: 120, timeListened: 30, duration: 3000 })).statusCode).toBe(200)
    expect((await req('GET', `/api/session/${session.id}`)).json()).toMatchObject({ currentTime: 120, timeListening: 30 })

    const progress = (await req('GET', `/api/me/progress/${book.itemId}`)).json()
    expect(progress).toMatchObject({ libraryItemId: book.itemId, currentTime: 120, duration: 3000, isFinished: false, progress: 0.04 })

    expect((await req('POST', `/api/session/${session.id}/close`, { currentTime: 180, timeListened: 60 })).statusCode).toBe(200)
    expect((await req('GET', `/api/session/${session.id}`)).statusCode).toBe(404)

    const listening = (await req('GET', '/api/me/listening-sessions')).json()
    expect(listening).toMatchObject({ total: 1, numPages: 1, page: 0, itemsPerPage: 10 })
    expect(listening.sessions[0]).toMatchObject({ id: session.id, timeListening: 90, currentTime: 180, libraryItemId: book.itemId, chapters: [] })

    const stats = (await req('GET', '/api/me/listening-stats')).json()
    expect(stats.totalTime).toBe(90)
    expect(stats.items[book.itemId]).toMatchObject({ id: book.itemId, timeListening: 90 })
    expect(Object.values(stats.dayOfWeek)).toEqual([90])

    const year = (await req('GET', `/api/me/stats/year/${new Date().getFullYear()}`)).json()
    expect(year).toMatchObject({ totalListeningSessions: 1, totalListeningTime: 90, topAuthors: [{ name: 'Jane Writer', time: 90 }], mostListenedNarrator: { name: 'Nora Reader', time: 90 } })

    const admin = (await req('GET', '/api/sessions?sort=timeListening&desc=1')).json()
    expect(admin.sessions[0]).toMatchObject({ id: session.id, user: { username: 'root' }, lastSave: expect.any(Number), audioTracks: [] })
  })

  it('opening a second session on the same device closes the first', async () => {
    const first = (await play()).json()
    const second = (await play()).json()
    expect((await req('GET', `/api/session/${first.id}`)).statusCode).toBe(404)
    expect((await req('GET', `/api/session/${second.id}`)).statusCode).toBe(200)
    // The device is reused by its deviceId.
    expect(s.db.prepare('SELECT count(*) FROM devices').pluck().get()).toBe(1)
  })

  it('marks progress finished near the end and restarts finished books', async () => {
    await req('PATCH', `/api/me/progress/${book.itemId}`, { currentTime: 10, duration: 3000 })
    await req('PATCH', `/api/me/progress/${book.itemId}`, { currentTime: 2995 })
    const done = (await req('GET', `/api/me/progress/${book.itemId}`)).json()
    expect(done).toMatchObject({ isFinished: true, progress: 1 })
    expect(done.finishedAt).toEqual(expect.any(Number))
    expect((await play()).json().startTime).toBe(0)

    await req('PATCH', `/api/me/progress/${book.itemId}`, { isFinished: false })
    expect((await req('GET', `/api/me/progress/${book.itemId}`)).json()).toMatchObject({ isFinished: false, currentTime: 0, progress: 0, finishedAt: null })

    expect((await req('PATCH', '/api/me/progress/00000000-0000-4000-8000-000000000000', { currentTime: 1 })).body).toBe('Library item not found')
    expect((await req('PATCH', '/api/me/progress/batch/update', [])).statusCode).toBe(400)
  })

  it('creates, renames and removes bookmarks', async () => {
    expect((await req('POST', `/api/me/item/${book.itemId}/bookmark`, { time: 'x', title: 'a' })).body).toBe('Invalid time')
    const created = (await req('POST', `/api/me/item/${book.itemId}/bookmark`, { time: 42, title: 'Good bit' })).json()
    expect(created).toMatchObject({ libraryItemId: book.itemId, time: 42, title: 'Good bit' })
    expect((await req('PATCH', `/api/me/item/${book.itemId}/bookmark`, { time: 42, title: 'Best bit' })).json().title).toBe('Best bit')
    expect((await req('GET', `/api/me/bookmarks/${book.itemId}`)).json().bookmarks).toHaveLength(1)
    expect((await req('DELETE', `/api/me/item/${book.itemId}/bookmark/42`)).statusCode).toBe(200)
    expect((await req('DELETE', `/api/me/item/${book.itemId}/bookmark/42`)).statusCode).toBe(404)
    expect((await req('GET', '/api/me')).json().bookmarks).toEqual([])
  })

  it('stores offline sessions from the apps without overwriting newer progress', async () => {
    const now = Date.now()
    const local = {
      id: 'play_local_abc',
      libraryItemId: book.itemId,
      mediaType: 'book',
      displayTitle: 'The Long Book',
      currentTime: 300,
      timeListening: 120,
      startedAt: now - 200_000,
      updatedAt: now - 100_000,
      playMethod: 3,
      deviceInfo: { deviceId: 'phone' }
    }
    const res = (await req('POST', '/api/session/local-all', { sessions: [local], deviceInfo: { deviceId: 'phone', model: 'Pixel', sdkVersion: 34, manufacturer: 'Google', clientVersion: '0.9' } })).json()
    expect(res.results[0]).toMatchObject({ success: true, progressSynced: true })
    expect((await req('GET', `/api/me/progress/${book.itemId}`)).json()).toMatchObject({ currentTime: 300 })
    const stored = (await req('GET', '/api/me/listening-sessions')).json().sessions[0]
    expect(stored).toMatchObject({ timeListening: 120, deviceInfo: { clientName: 'Abs Android', deviceName: 'Google Pixel', sdkVersion: '34' } })
    expect(stored.id).not.toBe('play_local_abc')

    // Progress made since (on the server) wins over an older local session.
    await req('PATCH', `/api/me/progress/${book.itemId}`, { currentTime: 500 })
    const again = (await req('POST', '/api/session/local', { ...local, currentTime: 350, timeListening: 150 })).statusCode
    expect(again).toBe(200)
    expect((await req('GET', `/api/me/progress/${book.itemId}`)).json().currentTime).toBe(500)
    expect((await req('GET', '/api/me/listening-sessions')).json()).toMatchObject({ total: 1, sessions: [{ timeListening: 150 }] })

    expect((await req('POST', '/api/session/local', { ...local, libraryItemId: 'nope' })).body).toBe('Media item not found')
  })

  it('starts a transcode session with an HLS track', async () => {
    const session = (await play({ forceTranscode: true })).json()
    expect(session.playMethod).toBe(2)
    expect(session.audioTracks).toEqual([
      { index: 1, startOffset: 0, duration: 3000, title: 'The Long Book', contentUrl: `/hls/${session.id}/output.m3u8`, mimeType: 'application/vnd.apple.mpegurl', codec: null, metadata: null }
    ])
    expect((await s.app.inject({ url: `/hls/${session.id}/..%2F..%2Fsecret.ts` })).statusCode).toBe(400)
    expect((await s.app.inject({ url: '/hls/not-a-session/output.m3u8' })).statusCode).toBe(404)
  })

  it('keeps other users out of sessions and hidden items', async () => {
    const session = (await play()).json()
    const pash = await hashPassword('pw')
    const u = users.create(s.db, { type: 'user', username: 'other', pash, token: 'x' })
    const perms = JSON.parse(s.db.prepare('SELECT permissions FROM users WHERE id = ?').pluck().get(u.id) as string)
    s.db.prepare('UPDATE users SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...perms, accessAllTags: false, itemTagsSelected: ['kids'] }), u.id)
    const token = s.ctx.tokens.generateAccessToken(users.byId(s.db, u.id)!)

    expect((await req('GET', `/api/session/${session.id}`, undefined, token)).statusCode).toBe(403)
    expect((await req('POST', `/api/session/${session.id}/sync`, { currentTime: 1, timeListened: 1 }, token)).statusCode).toBe(403)
    expect((await req('GET', `/api/items/${book.itemId}/file/1`, undefined, token)).statusCode).toBe(403)
    expect((await req('POST', `/api/items/${book.itemId}/play`, {}, token)).statusCode).toBe(403)
    const patch = await req('PATCH', `/api/me/progress/${book.itemId}`, { currentTime: 5 }, token)
    expect(patch.statusCode).toBe(403)
    expect(patch.body).toBe('User does not have access to this library item')
    expect((await req('GET', '/api/sessions', undefined, token)).statusCode).toBe(404)
    expect((await req('GET', '/api/users/online', undefined, token)).statusCode).toBe(403)
    const online = (await req('GET', '/api/users/online')).json()
    expect(online.openSessions.map((o: { id: string }) => o.id)).toEqual([session.id])
    expect(Array.isArray(online.usersOnline)).toBe(true)
    expect((await s.app.inject({ url: `/api/items/${book.itemId}/file/1` })).statusCode).toBe(401)
  })

  it("tells the user's other clients about progress and closed sessions", async () => {
    await s.app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = s.app.server.address() as { port: number }
    const client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true })
    try {
      const next = <T>(event: string) => new Promise<T>((resolve) => client.once(event, resolve))
      const init = next('init')
      client.emit('auth', root)
      await init

      const streamUpdate = next<any>('user_stream_update')
      const session = (await play()).json()
      // Admins see who is playing what.
      expect((await streamUpdate).session).toMatchObject({ id: session.id, libraryItem: null })

      const progress = next<any>('user_item_progress_updated')
      await req('POST', `/api/session/${session.id}/sync`, { currentTime: 60, timeListened: 10 })
      expect(await progress).toMatchObject({ sessionId: session.id, deviceDescription: 'null null / null', data: { currentTime: 60, libraryItemId: book.itemId } })

      const closed = next<string>('user_session_closed')
      await req('POST', `/api/session/${session.id}/close`, {})
      expect(await closed).toBe(session.id)
    } finally {
      client.disconnect()
    }
  })
})
