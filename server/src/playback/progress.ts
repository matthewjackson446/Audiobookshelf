// Ported from Audiobookshelf (server/models/User.js createUpdateMediaProgressFromPayload), GPL-3.0.
import type { Db } from '../db/index.js'
import { canAccessItem, loadItem } from '../models/media.js'
import { applyProgressUpdate, createMediaProgress, mediaProgressFor, type MediaProgressRow, type ProgressPayload } from '../models/mediaProgress.js'
import type { User } from '../models/user.js'

export type ProgressResult = { mediaProgress: MediaProgressRow } | { error: string; statusCode: number }

/** Creates or updates the user's progress for a book (libraryItemId) or podcast episode (episodeId). */
export function createUpdateMediaProgress(db: Db, user: User, payload: ProgressPayload): ProgressResult {
  let mediaItemId: string
  let podcastId: string | null = null
  if (payload.episodeId) {
    const ep = db.prepare('SELECT id, podcastId FROM podcastEpisodes WHERE id = ?').get(payload.episodeId) as { id: string; podcastId: string } | undefined
    if (!ep) return { error: 'Episode not found', statusCode: 404 }
    const li = db.prepare("SELECT id FROM libraryItems WHERE mediaId = ? AND mediaType = 'podcast'").get(ep.podcastId) as { id: string } | undefined
    const item = li ? loadItem(db, li.id, { episodes: false }) : null
    if (!item) return { error: 'Library item not found', statusCode: 404 }
    if (payload.libraryItemId && item.row.id !== payload.libraryItemId) return { error: 'Episode does not belong to library item', statusCode: 400 }
    if (!canAccessItem(user, item)) return { error: 'User does not have access to this library item', statusCode: 403 }
    mediaItemId = ep.id
    podcastId = ep.podcastId
  } else {
    const item = typeof payload.libraryItemId === 'string' ? loadItem(db, payload.libraryItemId, { episodes: false }) : null
    if (!item) return { error: 'Library item not found', statusCode: 404 }
    if (item.row.mediaType !== 'book') return { error: 'Library item is not a book', statusCode: 400 }
    if (!canAccessItem(user, item)) return { error: 'User does not have access to this library item', statusCode: 403 }
    mediaItemId = item.media.row.id
  }

  const existing = mediaProgressFor(db, user.id, mediaItemId)
  const mediaProgress = existing ? applyProgressUpdate(db, existing, payload) : createMediaProgress(db, user.id, mediaItemId, podcastId, payload)
  return { mediaProgress }
}
