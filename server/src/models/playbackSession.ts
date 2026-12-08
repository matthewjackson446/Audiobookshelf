// Ported from Audiobookshelf (server/objects/PlaybackSession.js, server/models/PlaybackSession.js), GPL-3.0.
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/index.js'
import { dbDateMs, parseJson, toDbDate } from '../db/values.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import { DeviceInfo, devices } from './device.js'
import type { LoadedItem, PlaybackMedia } from './media.js'

export const PlayMethod = { DIRECTPLAY: 0, DIRECTSTREAM: 1, TRANSCODE: 2, LOCAL: 3 } as const

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')
/** 'YYYY-MM-DD' and 'dddd' in the server's local time, as upstream's date.format. */
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const localDayOfWeek = (d: Date) => DAYS[d.getDay()]!

/** A track as a session sends it: file tracks for direct play, or one HLS playlist track. */
export type SessionTrack = Record<string, unknown> & { index?: number | null; contentUrl?: string; metadata?: { path?: string } | null }

/** Open or stored playback session, as upstream's PlaybackSession object. */
export class PlaybackSession {
  id = ''
  userId: string | null = null
  libraryId: string | null = null
  libraryItemId: string | null = null
  bookId: string | null = null
  episodeId: string | null = null
  mediaType: string | null = null
  mediaMetadata: Record<string, unknown> | null = null
  chapters: unknown[] = []
  displayTitle: string | null = ''
  displayAuthor: string | null = ''
  coverPath: string | null = null
  duration: number | null = null
  playMethod: number | null = null
  mediaPlayer: string | null = null
  deviceInfo: DeviceInfo | null = null
  serverVersion: string | null = null
  date: string | null = null
  dayOfWeek: string | null = null
  timeListening: number | null = null
  startTime = 0
  currentTime = 0
  startedAt: number | null = null
  updatedAt: number | null = null

  // Not stored.
  lastSave = 0
  audioTracks: SessionTrack[] = []
  /** Set by the playback manager while an HLS transcode runs. */
  stream: { close(): Promise<void> } | null = null

  /** Builds a session from JSON (stored, or sent by a client for local sessions). Mirrors upstream's construct(). */
  static fromJSON(s: Record<string, any>): PlaybackSession {
    const p = new PlaybackSession()
    p.id = s.id
    p.userId = s.userId
    p.libraryId = s.libraryId || null
    p.libraryItemId = s.libraryItemId
    p.bookId = s.bookId || null
    p.episodeId = s.episodeId
    p.mediaType = s.mediaType
    p.duration = s.duration
    p.playMethod = s.playMethod
    p.mediaPlayer = s.mediaPlayer || null
    if (p.libraryId?.startsWith('lib_')) p.libraryId = null
    if (p.libraryItemId?.startsWith('li_') || p.libraryItemId?.startsWith('local_')) p.libraryItemId = null
    if (p.episodeId?.startsWith('ep_') || p.episodeId?.startsWith('local_')) p.episodeId = null
    p.deviceInfo = new DeviceInfo(s.deviceInfo instanceof DeviceInfo ? s.deviceInfo.toJSON() : s.deviceInfo)
    p.serverVersion = s.serverVersion
    p.chapters = s.chapters || []
    p.mediaMetadata = s.mediaMetadata
    p.displayTitle = s.displayTitle || ''
    p.displayAuthor = s.displayAuthor || ''
    p.coverPath = s.coverPath
    p.date = s.date
    p.dayOfWeek = s.dayOfWeek
    p.timeListening = s.timeListening || null
    p.startTime = s.startTime || 0
    p.currentTime = s.currentTime || 0
    p.startedAt = s.startedAt
    p.updatedAt = s.updatedAt || s.startedAt
    if (!p.date && s.updatedAt) {
      p.date = localDate(new Date(s.updatedAt))
      p.dayOfWeek = localDayOfWeek(new Date(s.updatedAt))
    }
    return p
  }

  /** A new session for `item`, as upstream's setData(). */
  static start(item: LoadedItem, media: PlaybackMedia, userId: string, mediaPlayer: string, deviceInfo: DeviceInfo, startTime: number, episodeId: string | null) {
    const p = new PlaybackSession()
    const now = new Date()
    p.id = randomUUID()
    p.userId = userId
    p.libraryId = item.row.libraryId
    p.libraryItemId = item.row.id
    p.bookId = episodeId ? null : item.media.row.id
    p.episodeId = episodeId
    p.mediaType = item.row.mediaType
    p.mediaMetadata = media.mediaMetadata
    p.chapters = media.chapters
    p.displayTitle = media.displayTitle
    p.displayAuthor = media.displayAuthor
    p.coverPath = media.coverPath
    p.duration = media.duration
    p.mediaPlayer = mediaPlayer
    p.deviceInfo = deviceInfo
    p.serverVersion = COMPAT_SERVER_VERSION
    p.timeListening = 0
    p.startTime = startTime
    p.currentTime = startTime
    p.date = localDate(now)
    p.dayOfWeek = localDayOfWeek(now)
    p.startedAt = now.valueOf()
    p.updatedAt = now.valueOf()
    return p
  }

  get progress(): number {
    if (!this.duration) return 0
    return Math.max(0, Math.min(this.currentTime / this.duration, 1))
  }

  get deviceId(): string | null {
    return this.deviceInfo?.id ?? null
  }

  get deviceDescription(): string {
    return this.deviceInfo ? this.deviceInfo.deviceDescription : 'No Device Info'
  }

  get mediaProgressObject() {
    return { duration: this.duration, currentTime: this.currentTime, progress: this.progress, lastUpdate: this.updatedAt }
  }

  addListeningTime(timeListened: unknown): void {
    const t = Number.parseFloat(String(timeListened))
    if (!timeListened || Number.isNaN(Number(timeListened)) || Number.isNaN(t)) return
    if (!this.date) {
      this.date = localDate(new Date())
      this.dayOfWeek = localDayOfWeek(new Date())
    }
    this.timeListening = (this.timeListening ?? 0) + t
    this.updatedAt = Date.now()
  }

  toJSON() {
    return {
      id: this.id,
      userId: this.userId,
      libraryId: this.libraryId,
      libraryItemId: this.libraryItemId,
      bookId: this.bookId,
      episodeId: this.episodeId,
      mediaType: this.mediaType,
      mediaMetadata: structuredClone(this.mediaMetadata),
      chapters: (this.chapters || []).map((c) => ({ ...(c as object) })),
      displayTitle: this.displayTitle,
      displayAuthor: this.displayAuthor,
      coverPath: this.coverPath,
      duration: this.duration,
      playMethod: this.playMethod,
      mediaPlayer: this.mediaPlayer,
      deviceInfo: this.deviceInfo?.toJSON() || null,
      serverVersion: this.serverVersion,
      date: this.date,
      dayOfWeek: this.dayOfWeek,
      timeListening: this.timeListening,
      startTime: this.startTime,
      currentTime: this.currentTime,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt
    }
  }

  /**
   * Upstream spreads the session object (`{ ...session, user }`) in admin session lists, so the JSON also carries
   * its in-memory fields.
   */
  toSpreadJSON() {
    return {
      ...this.toJSON(),
      chapters: this.chapters,
      lastSave: this.lastSave,
      audioTracks: this.audioTracks,
      stream: null,
      shareSessionId: null,
      mediaItemShareId: null,
      coverAspectRatio: null
    }
  }

  /** `libraryItem` is the expanded item JSON, or null. */
  toJSONForClient(libraryItem: unknown) {
    return {
      ...this.toJSON(),
      audioTracks: this.audioTracks.map((t) => ({ ...t })),
      libraryItem: libraryItem ?? null
    }
  }
}

interface SessionRow {
  id: string
  mediaItemId: string | null
  mediaItemType: string | null
  displayTitle: string | null
  displayAuthor: string | null
  duration: number | null
  playMethod: number | null
  mediaPlayer: string | null
  startTime: number | null
  currentTime: number | null
  serverVersion: string | null
  coverPath: string | null
  timeListening: number | null
  mediaMetadata: string | null
  date: string | null
  dayOfWeek: string | null
  extraData: string | null
  createdAt: string
  updatedAt: string
  userId: string | null
  deviceId: string | null
  libraryId: string | null
}

/** Upstream's getOldPlaybackSession: a stored row as the session object clients read. */
export function sessionFromRow(db: Db, row: SessionRow, deviceCache?: Map<string, DeviceInfo | null>): PlaybackSession {
  const isEpisode = row.mediaItemType === 'podcastEpisode'
  let device: DeviceInfo | null = null
  if (row.deviceId) {
    if (deviceCache?.has(row.deviceId)) device = deviceCache.get(row.deviceId)!
    else {
      device = devices.byId(db, row.deviceId)
      deviceCache?.set(row.deviceId, device)
    }
  }
  return PlaybackSession.fromJSON({
    id: row.id,
    userId: row.userId,
    libraryId: row.libraryId,
    libraryItemId: parseJson<{ libraryItemId?: string }>(row.extraData, {}).libraryItemId || null,
    bookId: isEpisode ? null : row.mediaItemId,
    episodeId: isEpisode ? row.mediaItemId : null,
    mediaType: isEpisode ? 'podcast' : 'book',
    mediaMetadata: parseJson(row.mediaMetadata, null),
    chapters: null,
    displayTitle: row.displayTitle,
    displayAuthor: row.displayAuthor,
    coverPath: row.coverPath,
    duration: row.duration,
    playMethod: row.playMethod,
    mediaPlayer: row.mediaPlayer,
    deviceInfo: device ? device.toJSON() : null,
    serverVersion: row.serverVersion,
    date: row.date,
    dayOfWeek: row.dayOfWeek,
    timeListening: row.timeListening,
    startTime: row.startTime,
    currentTime: row.currentTime,
    startedAt: dbDateMs(row.createdAt),
    updatedAt: dbDateMs(row.updatedAt)
  })
}

function rowValues(s: PlaybackSession) {
  return {
    id: s.id,
    mediaItemId: s.episodeId || s.bookId,
    mediaItemType: s.episodeId ? 'podcastEpisode' : 'book',
    libraryId: s.libraryId,
    displayTitle: s.displayTitle,
    displayAuthor: s.displayAuthor,
    duration: s.duration,
    playMethod: s.playMethod,
    mediaPlayer: s.mediaPlayer,
    startTime: s.startTime,
    currentTime: s.currentTime,
    serverVersion: s.serverVersion || null,
    createdAt: toDbDate(s.startedAt ?? Date.now()),
    updatedAt: toDbDate(s.updatedAt ?? Date.now()),
    userId: s.userId,
    deviceId: s.deviceInfo?.id || null,
    timeListening: s.timeListening,
    coverPath: s.coverPath,
    mediaMetadata: s.mediaMetadata == null ? null : JSON.stringify(s.mediaMetadata),
    date: s.date,
    dayOfWeek: s.dayOfWeek,
    extraData: JSON.stringify({ libraryItemId: s.libraryItemId })
  }
}

const COLUMNS = [
  'id',
  'mediaItemId',
  'mediaItemType',
  'libraryId',
  'displayTitle',
  'displayAuthor',
  'duration',
  'playMethod',
  'mediaPlayer',
  'startTime',
  'currentTime',
  'serverVersion',
  'createdAt',
  'updatedAt',
  'userId',
  'deviceId',
  'timeListening',
  'coverPath',
  'mediaMetadata',
  'date',
  'dayOfWeek',
  'extraData'
]

export const playbackSessions = {
  byId(db: Db, id: string): PlaybackSession | null {
    const row = db.prepare('SELECT * FROM playbackSessions WHERE id = ?').get(id) as SessionRow | undefined
    return row ? sessionFromRow(db, row) : null
  },
  /** All of a user's stored sessions (optionally for one book or episode), newest update first. */
  forUser(db: Db, userId: string, mediaItemId?: string): PlaybackSession[] {
    const rows = (
      mediaItemId
        ? db.prepare('SELECT * FROM playbackSessions WHERE userId = ? AND mediaItemId = ? ORDER BY rowid').all(userId, mediaItemId)
        : db.prepare('SELECT * FROM playbackSessions WHERE userId = ? ORDER BY rowid').all(userId)
    ) as SessionRow[]
    const cache = new Map<string, DeviceInfo | null>()
    return rows.map((r) => sessionFromRow(db, r, cache)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  },
  /** Insert, or replace an existing row (upstream upserts). Keeps the session's own timestamps. */
  upsert(db: Db, s: PlaybackSession): void {
    const v = rowValues(s)
    db.prepare(
      `INSERT INTO playbackSessions (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => '@' + c).join(', ')})
       ON CONFLICT(id) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`
    ).run(v)
  },
  update(db: Db, s: PlaybackSession): void {
    const v = rowValues(s)
    db.prepare(`UPDATE playbackSessions SET ${COLUMNS.filter((c) => c !== 'id').map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run(v)
  },
  remove(db: Db, ids: string[]): void {
    const del = db.prepare('DELETE FROM playbackSessions WHERE id = ?')
    db.transaction(() => ids.forEach((id) => del.run(id)))()
  }
}
