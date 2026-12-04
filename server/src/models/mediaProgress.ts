import type { Db } from '../db/index.js'
import { dbDateMs, parseJson } from '../db/values.js'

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
