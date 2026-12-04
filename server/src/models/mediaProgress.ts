import { randomUUID } from 'node:crypto'
import type { Db } from '../db/index.js'
import { dbDateMs, parseJson, toDbDate } from '../db/values.js'

export interface MediaProgressRow {
  id: string
  mediaItemId: string
  mediaItemType: 'book' | 'podcastEpisode'
  duration: number | null
  currentTime: number | null
  isFinished: number | null
  hideFromContinueListening: number | null
  ebookLocation: string | null
  ebookProgress: number | null
  finishedAt: string | null
  extraData: string | null
  podcastId: string | null
  createdAt: string
  updatedAt: string
  userId: string
}

/** The "old" media progress JSON every client reads. Ported from MediaProgress.getOldMediaProgress(). */
export function toOldMediaProgress(row: MediaProgressRow) {
  const extra = parseJson<{ libraryItemId?: string; progress?: number }>(row.extraData, {})
  const isEpisode = row.mediaItemType === 'podcastEpisode'
  return {
    id: row.id,
    userId: row.userId,
    libraryItemId: extra.libraryItemId || null,
    episodeId: isEpisode ? row.mediaItemId : null,
    mediaItemId: row.mediaItemId,
    mediaItemType: row.mediaItemType,
    duration: row.duration,
    progress: extra.progress || 0,
    currentTime: row.currentTime,
    isFinished: !!row.isFinished,
    hideFromContinueListening: !!row.hideFromContinueListening,
    ebookLocation: row.ebookLocation,
    ebookProgress: row.ebookProgress,
    lastUpdate: dbDateMs(row.updatedAt),
    startedAt: dbDateMs(row.createdAt),
    finishedAt: dbDateMs(row.finishedAt)
  }
}

export function getMediaProgressForUser(db: Db, userId: string): MediaProgressRow[] {
  return db.prepare('SELECT * FROM mediaProgresses WHERE userId = ?').all(userId) as MediaProgressRow[]
}

export function mediaProgressById(db: Db, id: string): MediaProgressRow | null {
  return (db.prepare('SELECT * FROM mediaProgresses WHERE id = ?').get(id) as MediaProgressRow | undefined) ?? null
}

/** The user's progress for a book or episode id, as upstream's user.getMediaProgress(mediaItemId). */
export function mediaProgressFor(db: Db, userId: string, mediaItemId: string): MediaProgressRow | null {
  return (
    (db.prepare('SELECT * FROM mediaProgresses WHERE userId = ? AND mediaItemId = ? ORDER BY rowid LIMIT 1').get(userId, mediaItemId) as
      | MediaProgressRow
      | undefined) ?? null
  )
}

/** What clients send to create or update progress (PATCH /api/me/progress, session syncs). */
export interface ProgressPayload {
  libraryItemId?: string | null
  episodeId?: string | null
  duration?: unknown
  currentTime?: unknown
  progress?: unknown
  isFinished?: unknown
  hideFromContinueListening?: unknown
  ebookLocation?: unknown
  ebookProgress?: unknown
  finishedAt?: unknown
  createdAt?: unknown
  lastUpdate?: unknown
  markAsFinishedPercentComplete?: unknown
  markAsFinishedTimeRemaining?: unknown
  [k: string]: unknown
}

const isNullOrNaN = (v: unknown) => v === null || Number.isNaN(Number(v))
const num = (v: unknown) => (isNullOrNaN(v) ? 0 : Number(v))
const asDbDate = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null
  const d = new Date(typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : (v as string | number))
  return Number.isNaN(d.valueOf()) ? null : toDbDate(d)
}

/** Creates a progress row. Ported from the create branch of User.createUpdateMediaProgressFromPayload. */
export function createMediaProgress(db: Db, userId: string, mediaItemId: string, podcastId: string | null, p: ProgressPayload): MediaProgressRow {
  const isFinished = !!p.isFinished
  const now = toDbDate()
  const row: MediaProgressRow = {
    id: randomUUID(),
    userId,
    mediaItemId,
    podcastId,
    mediaItemType: p.episodeId ? 'podcastEpisode' : 'book',
    duration: num(p.duration),
    currentTime: num(p.currentTime),
    isFinished: isFinished ? 1 : 0,
    hideFromContinueListening: p.hideFromContinueListening ? 1 : 0,
    ebookLocation: (p.ebookLocation as string) || null,
    ebookProgress: num(p.ebookProgress),
    finishedAt: isFinished ? (asDbDate(p.finishedAt) ?? now) : null,
    createdAt: asDbDate(p.createdAt) ?? now,
    updatedAt: now,
    extraData: JSON.stringify({ libraryItemId: p.libraryItemId, progress: isFinished ? 1 : num(p.progress) })
  }
  db.prepare(
    `INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, duration, currentTime, isFinished, hideFromContinueListening, ebookLocation,
       ebookProgress, finishedAt, extraData, podcastId, createdAt, updatedAt, userId)
     VALUES (@id, @mediaItemId, @mediaItemType, @duration, @currentTime, @isFinished, @hideFromContinueListening, @ebookLocation,
       @ebookProgress, @finishedAt, @extraData, @podcastId, @createdAt, @updatedAt, @userId)`
  ).run(row)
  return row
}

/**
 * Applies an update to an existing progress row, including marking it finished near the end.
 * Ported from MediaProgress.applyProgressUpdate. Unlike upstream, only the progress fields can be set from the
 * payload: never its id, owner, item or extraData.
 */
export function applyProgressUpdate(db: Db, current: MediaProgressRow, input: ProgressPayload): MediaProgressRow {
  const p = { ...input }
  const row = { ...current }
  const extra = parseJson<{ libraryItemId?: string; progress?: number }>(row.extraData, {})
  const progressOf = () => (row.duration ? Math.max(0, Math.min((row.currentTime ?? 0) / row.duration, 1)) : 0)

  if (p.isFinished !== undefined) {
    if (p.isFinished && !row.isFinished) {
      row.finishedAt = asDbDate(p.finishedAt) ?? toDbDate()
      extra.progress = 1
      delete p.finishedAt
    } else if (!p.isFinished && row.isFinished) {
      row.finishedAt = null
      extra.progress = 0
      row.currentTime = 0
      delete p.finishedAt
      delete p.currentTime
    }
  } else if (!Number.isNaN(Number(p.progress)) && p.progress !== undefined && p.progress !== null && Number(p.progress) !== progressOf()) {
    extra.progress = Math.min(1, Math.max(0, Number(p.progress)))
  }

  const before = row.currentTime
  if (p.duration !== undefined) row.duration = p.duration === null ? null : Number(p.duration)
  if (p.currentTime !== undefined) row.currentTime = p.currentTime === null ? null : Number(p.currentTime)
  if (p.isFinished !== undefined) row.isFinished = p.isFinished ? 1 : 0
  if (p.hideFromContinueListening !== undefined) row.hideFromContinueListening = p.hideFromContinueListening ? 1 : 0
  if (p.ebookLocation !== undefined) row.ebookLocation = (p.ebookLocation as string | null) ?? null
  if (p.ebookProgress !== undefined) row.ebookProgress = p.ebookProgress === null ? null : Number(p.ebookProgress)
  if (p.finishedAt !== undefined) row.finishedAt = asDbDate(p.finishedAt)
  const currentTimeChanged = row.currentTime !== before

  if (currentTimeChanged && !p.hideFromContinueListening) row.hideFromContinueListening = 0

  let shouldMarkAsFinished = false
  if (row.duration) {
    if (!isNullOrNaN(p.markAsFinishedPercentComplete) && Number(p.markAsFinishedPercentComplete) > 0) {
      shouldMarkAsFinished = Number(p.markAsFinishedPercentComplete) / 100 < progressOf()
    } else {
      const remaining = isNullOrNaN(p.markAsFinishedTimeRemaining) ? 10 : Number(p.markAsFinishedTimeRemaining)
      shouldMarkAsFinished = row.duration - (row.currentTime ?? 0) < remaining
    }
  }
  if (!row.isFinished && shouldMarkAsFinished) {
    row.isFinished = 1
    row.finishedAt = row.finishedAt || toDbDate()
    extra.progress = 1
  } else if (row.isFinished && currentTimeChanged && !shouldMarkAsFinished) {
    row.isFinished = 0
    row.finishedAt = null
  }

  row.extraData = JSON.stringify(extra)
  const fields = ['duration', 'currentTime', 'isFinished', 'hideFromContinueListening', 'ebookLocation', 'ebookProgress', 'finishedAt'] as const
  const changed = fields.some((f) => row[f] !== current[f]) || JSON.stringify(extra) !== JSON.stringify(parseJson(current.extraData, {}))
  // Sequelize skips the save (and the updatedAt bump) when nothing changed.
  if (changed) row.updatedAt = toDbDate()
  // Local syncs carry the time the progress was made on the device.
  if (p.lastUpdate) {
    const at = asDbDate(p.lastUpdate)
    if (at) row.updatedAt = at
  }
  if (!changed && row.updatedAt === current.updatedAt) return row
  db.prepare(
    `UPDATE mediaProgresses SET duration = @duration, currentTime = @currentTime, isFinished = @isFinished,
       hideFromContinueListening = @hideFromContinueListening, ebookLocation = @ebookLocation, ebookProgress = @ebookProgress,
       finishedAt = @finishedAt, extraData = @extraData, updatedAt = @updatedAt WHERE id = @id`
  ).run(row)
  return row
}
