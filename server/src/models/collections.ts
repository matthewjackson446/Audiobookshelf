import type { Db } from '../db/index.js'
import { dbDateMs } from '../db/values.js'
import { episodeToOldJSONExpanded, itemToOldJSONExpanded, itemToOldJSONMinified, loadItems, type EpisodeRow, type SerialiseOpts } from './media.js'
import { canAccessItemWithTags, type User } from './user.js'

/** Collections and playlists, read side. Ported from upstream's Collection and Playlist models (GPL-3.0). */

export interface CollectionRow {
  id: string
  name: string | null
  description: string | null
  libraryId: string | null
  createdAt: string
  updatedAt: string
}

export interface PlaylistRow extends CollectionRow {
  userId: string
}

export const collections = {
  byId: (db: Db, id: string) => db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as CollectionRow | undefined,
  /** Upstream orders by nothing but the books' order; SQLite then gives insertion order. */
  all: (db: Db, libraryId?: string) =>
    (libraryId
      ? db.prepare('SELECT * FROM collections WHERE libraryId = ? ORDER BY rowid').all(libraryId)
      : db.prepare('SELECT * FROM collections ORDER BY rowid').all()) as CollectionRow[]
}

export const playlists = {
  byId: (db: Db, id: string) => db.prepare('SELECT * FROM playlists WHERE id = ?').get(id) as PlaylistRow | undefined,
  /** Sorted by name, as upstream's getOldPlaylistsForUserAndLibrary. */
  forUser: (db: Db, userId: string, libraryId?: string) => {
    const rows = (
      libraryId
        ? db.prepare('SELECT * FROM playlists WHERE userId = ? AND libraryId = ? ORDER BY rowid').all(userId, libraryId)
        : db.prepare('SELECT * FROM playlists WHERE userId = ? ORDER BY rowid').all(userId)
    ) as PlaylistRow[]
    return rows.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
  }
}

export function collectionToOldJSON(c: CollectionRow, libraryItemIds: string[] = []) {
  return {
    id: c.id,
    libraryId: c.libraryId,
    name: c.name,
    description: c.description,
    books: [...libraryItemIds],
    lastUpdate: dbDateMs(c.updatedAt),
    createdAt: dbDateMs(c.createdAt)
  }
}

/**
 * A collection with its books expanded, or null when the user can't see any of its books (upstream hides those
 * collections). Books the user can't see are left out.
 */
export function collectionToOldJSONExpanded(db: Db, c: CollectionRow, user: User | null, o: SerialiseOpts) {
  const ids = db
    .prepare('SELECT li.id FROM collectionBooks cb JOIN libraryItems li ON li.mediaId = cb.bookId WHERE cb.collectionId = ? ORDER BY cb."order" ASC, cb.rowid')
    .pluck()
    .all(c.id) as string[]
  const all = loadItems(db, ids)
  let items = all
  if (user) {
    const canExplicit = !!user.permissions?.accessExplicitContent && user.isActive
    items = all.filter((item) => {
      if (item.media.tags.length && !canAccessItemWithTags(user, item.media.tags)) return false
      if (item.media.row.explicit && !canExplicit) return false
      return true
    })
    if (!items.length && all.length) return null
  }
  const json: Record<string, unknown> = collectionToOldJSON(c)
  json.books = items.map((item) => itemToOldJSONExpanded(item, o))
  return json
}

export function playlistToOldJSON(p: PlaylistRow) {
  return {
    id: p.id,
    name: p.name,
    libraryId: p.libraryId,
    userId: p.userId,
    description: p.description,
    lastUpdate: dbDateMs(p.updatedAt),
    createdAt: dbDateMs(p.createdAt)
  }
}

export function playlistToOldJSONExpanded(db: Db, p: PlaylistRow, o: SerialiseOpts) {
  const rows = db
    .prepare(
      `SELECT pmi.mediaItemId, pmi.mediaItemType, li.id AS itemId FROM playlistMediaItems pmi
       LEFT JOIN podcastEpisodes pe ON pmi.mediaItemType = 'podcastEpisode' AND pe.id = pmi.mediaItemId
       LEFT JOIN libraryItems li ON li.mediaId = (CASE WHEN pmi.mediaItemType = 'book' THEN pmi.mediaItemId ELSE pe.podcastId END)
       WHERE pmi.playlistId = ? ORDER BY pmi."order" ASC, pmi.rowid`
    )
    .all(p.id) as { mediaItemId: string; mediaItemType: string; itemId: string | null }[]
  const present = rows.filter((r) => r.itemId)
  const items = new Map(loadItems(db, [...new Set(present.filter((r) => r.mediaItemType === 'book').map((r) => r.itemId!))]).map((i) => [i.row.id, i]))
  const podcastItems = new Map(
    loadItems(db, [...new Set(present.filter((r) => r.mediaItemType !== 'book').map((r) => r.itemId!))], { episodes: false }).map((i) => [i.row.id, i])
  )
  const episodes = new Map(
    (
      db
        .prepare(`SELECT * FROM podcastEpisodes WHERE id IN (${present.map(() => '?').join(', ') || "''"})`)
        .all(...present.map((r) => r.mediaItemId)) as EpisodeRow[]
    ).map((e) => [e.id, e])
  )
  const json: Record<string, unknown> = playlistToOldJSON(p)
  json.items = present
    .map((r) => {
      if (r.mediaItemType === 'book') {
        const item = items.get(r.itemId!)
        return item ? { libraryItemId: item.row.id, libraryItem: itemToOldJSONExpanded(item, o) } : null
      }
      const item = podcastItems.get(r.itemId!)
      const ep = episodes.get(r.mediaItemId)
      if (!item || !ep) return null
      return { episodeId: r.mediaItemId, episode: episodeToOldJSONExpanded(ep, item.row.id), libraryItemId: item.row.id, libraryItem: itemToOldJSONMinified(item, o) }
    })
    .filter((x) => x)
  return json
}
