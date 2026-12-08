// Ported from Audiobookshelf (server/managers/PlaybackSessionManager.js), GPL-3.0.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FastifyBaseLogger, FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import type { Db } from '../db/index.js'
import { DeviceInfo, devices, type ClientDeviceInfo } from '../models/device.js'
import { libraries, librarySettings } from '../models/library.js'
import { canDirectPlay, itemToOldJSONExpanded, loadItem, playbackMedia, type LoadedItem, type SerialiseOpts } from '../models/media.js'
import { mediaProgressFor, toOldMediaProgress, type MediaProgressRow } from '../models/mediaProgress.js'
import { localDate, localDayOfWeek, PlaybackSession, playbackSessions, PlayMethod } from '../models/playbackSession.js'
import { users, userToJSONForPublic, type User } from '../models/user.js'
import type { SocketHub } from '../socket.js'
import { getClientIp, parseUserAgent } from '../vendor/abs.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import { createUpdateMediaProgress } from './progress.js'
import { Stream } from './stream.js'

export interface StartOptions {
  forceDirectPlay?: boolean
  forceTranscode?: boolean
  mediaPlayer?: string
  supportedMimeTypes?: string[]
  deviceInfo?: ClientDeviceInfo
}

const UUID_V4 = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/

/** Open playback sessions: started by /play, kept in memory, saved to the database as listening time accrues. */
export class PlaybackManager {
  readonly streamsPath: string
  sessions: PlaybackSession[] = []
  /** Old local session ids ("play_local_…") mapped to the UUIDs they were stored under. */
  private oldSessionIds = new Map<string, string>()

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly sockets: SocketHub,
    private readonly log: FastifyBaseLogger,
    private readonly serialiseOpts: () => SerialiseOpts
  ) {
    this.streamsPath = path.join(config.metadataPath, 'streams')
  }

  getSession(id: string) {
    return this.sessions.find((s) => s.id === id)
  }

  getStream(id: string): Stream | null {
    return (this.getSession(id)?.stream as Stream | null) ?? null
  }

  /** The user JSON admins see in socket events, with the user's open session if any. */
  userForPublic(user: User) {
    const session = this.sessions.find((s) => s.userId === user.id)
    return userToJSONForPublic(user, session ? session.toJSONForClient(null) : null)
  }

  expandedItem(item: LoadedItem | null) {
    return item ? itemToOldJSONExpanded(item, this.serialiseOpts()) : null
  }

  /** Finds or records the device a request comes from. */
  deviceInfo(req: FastifyRequest, client: ClientDeviceInfo | null | undefined): DeviceInfo {
    const ua = parseUserAgent(req.headers['user-agent'])
    const d = DeviceInfo.fromRequest(getClientIp({ headers: req.headers, socket: req.raw.socket }), ua, client, COMPAT_SERVER_VERSION, req.user?.id ?? null)
    if (client?.deviceId) {
      const existing = devices.byDeviceId(this.db, client.deviceId)
      if (existing) {
        if (existing.update(d)) devices.update(this.db, existing)
        return existing
      }
    }
    devices.create(this.db, d)
    return d
  }

  async startSession(user: User, deviceInfo: DeviceInfo, item: LoadedItem, episodeId: string | null, options: StartOptions): Promise<PlaybackSession> {
    for (const s of this.sessions.filter((s) => s.userId === user.id && s.deviceId === deviceInfo.id)) {
      this.log.info(`[PlaybackSessionManager] startSession: Closing open session "${s.displayTitle}" for user "${user.username}" (Device: ${s.deviceDescription})`)
      await this.closeSession(user, s, null)
    }

    const media = playbackMedia(item, episodeId)
    const shouldDirectPlay = options.forceDirectPlay || (!options.forceTranscode && canDirectPlay(item, options.supportedMimeTypes, episodeId))
    const progress = mediaProgressFor(this.db, user.id, episodeId || item.media.row.id)
    // A finished item starts again from the beginning.
    const startTime = progress && !progress.isFinished ? Number.parseFloat(String(progress.currentTime)) || 0 : 0
    if (progress?.isFinished) {
      this.log.info(`[PlaybackSessionManager] Starting session for user "${user.username}" and resetting progress for finished item "${item.row.title}"`)
    }

    const session = PlaybackSession.start(item, media, user.id, options.mediaPlayer || 'unknown', deviceInfo, startTime, episodeId)
    if (shouldDirectPlay) {
      this.log.debug(`[PlaybackSessionManager] "${user.username}" starting direct play session for item "${item.row.id}" with id ${session.id} (Device: ${session.deviceDescription})`)
      session.audioTracks = media.tracks
      session.playMethod = PlayMethod.DIRECTPLAY
    } else {
      this.log.debug(`[PlaybackSessionManager] "${user.username}" starting stream session for item "${item.row.id}" (Device: ${session.deviceDescription})`)
      const stream: Stream = new Stream({
        id: session.id,
        streamsPath: this.streamsPath,
        userId: user.id,
        ffmpegPath: this.config.ffmpegPath,
        title: media.displayTitle,
        duration: media.duration,
        tracks: media.tracks,
        startTime,
        log: this.log,
        emit: (event, data) => this.sockets.clientEmitter(user.id, event, data),
        describe: (st) => ({
          id: st.id,
          userId: user.id,
          libraryItem: this.expandedItem(item),
          episode: media.episode ? (this.expandedItem(item) as { media: { episodes?: { id: string }[] } }).media.episodes?.find((e) => e.id === episodeId) ?? null : null,
          segmentLength: st.segmentLength,
          playlistPath: st.playlistPath,
          clientPlaylistUri: st.clientPlaylistUri,
          startTime: st.startTime,
          segmentStartNumber: st.segmentStartNumber,
          isTranscodeComplete: st.isTranscodeComplete
        })
      })
      await stream.generatePlaylist()
      void stream.start()
      session.audioTracks = [stream.audioTrack()]
      session.stream = stream
      session.playMethod = PlayMethod.TRANSCODE
      stream.on('closed', () => {
        this.log.debug(`[PlaybackSessionManager] Stream closed for session "${session.id}" (Device: ${session.deviceDescription})`)
        session.stream = null
      })
    }

    this.sessions.push(session)
    this.sockets.adminEmitter('user_stream_update', this.userForPublic(user))
    return session
  }

  private emitProgress(user: User, session: PlaybackSession, mp: MediaProgressRow) {
    this.sockets.clientEmitter(user.id, 'user_item_progress_updated', {
      id: mp.id,
      sessionId: session.id,
      deviceDescription: session.deviceDescription,
      data: toOldMediaProgress(mp)
    })
  }

  /** Applies a periodic sync from a client: listening time and position. False if the item is gone. */
  syncSession(user: User, session: PlaybackSession, sync: { currentTime?: unknown; timeListened?: unknown; duration?: unknown }): boolean {
    const item = session.libraryItemId ? loadItem(this.db, session.libraryItemId, { episodes: false, bookRelations: false }) : null
    if (!item) {
      this.log.error(`[PlaybackSessionManager] syncSession Library Item not found "${session.libraryItemId}"`)
      return false
    }
    const library = item.row.libraryId ? libraries.byId(this.db, item.row.libraryId) : null
    if (!library) {
      this.log.error(`[PlaybackSessionManager] syncSession Library not found "${item.row.libraryId}"`)
      return false
    }
    const settings = librarySettings(library)

    session.currentTime = sync.currentTime as number
    session.addListeningTime(sync.timeListened)
    this.log.debug(`[PlaybackSessionManager] syncSession "${session.id}" (Device: ${session.deviceDescription}) | Total Time Listened: ${session.timeListening}`)
    const result = createUpdateMediaProgress(this.db, user, {
      libraryItemId: item.row.id,
      episodeId: session.episodeId,
      duration: sync.duration || session.duration || 0,
      currentTime: sync.currentTime,
      progress: session.progress,
      markAsFinishedTimeRemaining: settings.markAsFinishedTimeRemaining,
      markAsFinishedPercentComplete: settings.markAsFinishedPercentComplete
    })
    if ('mediaProgress' in result) this.emitProgress(user, session, result.mediaProgress)
    this.saveSession(session)
    return true
  }

  async closeSession(user: User, session: PlaybackSession, sync: Parameters<PlaybackManager['syncSession']>[2] | null) {
    if (sync) this.syncSession(user, session, sync)
    else this.saveSession(session)
    this.log.debug(`[PlaybackSessionManager] closeSession "${session.id}"`)
    await this.removeSession(session.id)
    this.sockets.adminEmitter('user_stream_update', this.userForPublic(user))
    this.sockets.clientEmitter(session.userId!, 'user_session_closed', session.id)
  }

  /** Stores the session once it has some listening time. */
  saveSession(session: PlaybackSession) {
    if (!session.timeListening) return
    if (session.lastSave) playbackSessions.update(this.db, session)
    else {
      session.lastSave = Date.now()
      playbackSessions.upsert(this.db, session)
    }
  }

  async removeSession(id: string) {
    const session = this.getSession(id)
    if (!session) return
    this.sessions = this.sessions.filter((s) => s.id !== id)
    if (session.stream) await session.stream.close()
    this.log.debug(`[PlaybackSessionManager] Removed session "${id}"`)
  }

  /** Stores a session that played offline in an app. Ported from syncLocalSession. */
  syncLocalSession(user: User, json: Record<string, any>, deviceInfo: DeviceInfo) {
    const item = typeof json.libraryItemId === 'string' ? loadItem(this.db, json.libraryItemId, { episodes: true }) : null
    const episode = json.episodeId && item?.media.kind === 'podcast' ? item.media.episodes?.find((e) => e.id === json.episodeId) : null
    if (!item || (item.media.kind === 'podcast' && !episode)) {
      this.log.error(`[PlaybackSessionManager] syncLocalSession: Media item not found for session "${json.displayTitle}" (${json.id})`)
      return { id: json.id, success: false, error: 'Media item not found' }
    }
    const library = item.row.libraryId ? libraries.byId(this.db, item.row.libraryId) : null
    if (!library) {
      this.log.error(`[PlaybackSessionManager] syncLocalSession: Library not found for session "${json.displayTitle}" (${json.id})`)
      return { id: json.id, success: false, error: 'Library not found' }
    }

    json.userId = user.id
    json.serverVersion = COMPAT_SERVER_VERSION
    if (typeof json.id === 'string' && json.id.startsWith('play_local_')) {
      const mapped = this.oldSessionIds.get(json.id) ?? randomUUID()
      this.oldSessionIds.set(json.id, mapped)
      json.id = mapped
    }
    if (json.libraryItemId !== item.row.id) {
      this.log.info(`[PlaybackSessionManager] Mapped old libraryItemId "${json.libraryItemId}" to ${item.row.id}`)
      json.libraryItemId = item.row.id
      json.bookId = episode ? null : item.media.row.id
    }
    if (!json.bookId && !episode) json.bookId = item.media.row.id
    if (episode && json.episodeId !== episode.id) {
      this.log.info(`[PlaybackSessionManager] Mapped old episodeId "${json.episodeId}" to ${episode.id}`)
      json.episodeId = episode.id
    }
    if (json.libraryId !== item.row.libraryId) json.libraryId = item.row.libraryId

    let session = typeof json.id === 'string' ? playbackSessions.byId(this.db, json.id) : null
    if (!session) {
      session = PlaybackSession.fromJSON(json)
      session.deviceInfo = deviceInfo
      if (session.mediaMetadata == null) session.mediaMetadata = {}
      const media = playbackMedia(item, json.episodeId ?? null)
      for (const [k, v] of Object.entries(media.mediaMetadata)) if (session.mediaMetadata[k] === undefined) session.mediaMetadata[k] = v
      if (!session.displayTitle) session.displayTitle = item.row.title
      if (!session.displayAuthor) session.displayAuthor = item.row.authorNamesFirstLast
      session.duration = media.duration
      this.log.debug(`[PlaybackSessionManager] Inserting new session for "${session.displayTitle}" (${session.id})`)
      playbackSessions.upsert(this.db, session)
    } else {
      session.currentTime = json.currentTime
      session.timeListening = json.timeListening
      session.updatedAt = json.updatedAt
      let when = new Date(json.updatedAt)
      if (Number.isNaN(when.valueOf())) when = new Date()
      session.date = localDate(when)
      session.dayOfWeek = localDayOfWeek(when)
      this.log.debug(`[PlaybackSessionManager] Updated session for "${session.displayTitle}" (${session.id})`)
      playbackSessions.update(this.db, session)
    }

    const result = { id: session.id, success: true, progressSynced: false }
    const mediaItemId = session.episodeId || item.media.row.id
    const existing = mediaProgressFor(this.db, user.id, mediaItemId)
    const existingUpdatedAt = existing ? (toOldMediaProgress(existing).lastUpdate ?? 0) : 0
    if (existing && existingUpdatedAt > (session.updatedAt ?? 0)) {
      this.log.info(
        `[PlaybackSessionManager] Not updating progress for "${session.displayTitle}" because it has been updated more recently (${existingUpdatedAt} > ${session.updatedAt}) (incoming currentTime: ${session.currentTime}) (current currentTime: ${existing.currentTime})`
      )
      return result
    }
    if (existing) {
      this.log.info(`[PlaybackSessionManager] Updating progress for "${session.displayTitle}" with current time ${session.currentTime} (previously ${existing.currentTime})`)
    } else {
      this.log.info(`[PlaybackSessionManager] Creating new media progress for media item "${session.displayTitle}"`)
    }
    const settings = librarySettings(library)
    const update = createUpdateMediaProgress(this.db, user, {
      libraryItemId: item.row.id,
      episodeId: session.episodeId,
      ...session.mediaProgressObject,
      markAsFinishedPercentComplete: settings.markAsFinishedPercentComplete,
      markAsFinishedTimeRemaining: settings.markAsFinishedTimeRemaining
    })
    if ('mediaProgress' in update) {
      result.progressSynced = true
      this.emitProgress(user, session, update.mediaProgress)
    }
    return result
  }

  /** Deletes stream folders left behind by a previous run. */
  async removeOrphanStreams() {
    // The folder is created when the first transcode starts.
    const entries = await fs.readdir(this.streamsPath).catch(() => [] as string[])
    for (const id of entries) {
      if (!UUID_V4.test(id) || this.getSession(id)) continue
      const streamPath = path.join(this.streamsPath, id)
      this.log.debug(`[PlaybackSessionManager] Removing orphan stream "${streamPath}"`)
      await fs.rm(streamPath, { recursive: true, force: true })
    }
  }

  /** Closes sessions with no sync for 36 hours (upstream runs this nightly). */
  async closeStaleOpenSessions() {
    const cutoff = Date.now() - 36 * 60 * 60 * 1000
    for (const s of this.sessions.filter((s) => (s.updatedAt ?? 0) < cutoff)) {
      this.log.info(`[PlaybackSessionManager] Closing stale session "${s.displayTitle}" (${s.id}) last updated at ${new Date(s.updatedAt ?? 0)}`)
      await this.removeSession(s.id)
    }
  }

  /** On shutdown: stores what open sessions have so far and stops transcodes. Upstream loses these. */
  async shutdown() {
    for (const s of [...this.sessions]) {
      this.saveSession(s)
      await this.removeSession(s.id)
    }
  }

  userById(id: string) {
    return users.byId(this.db, id)
  }
}
