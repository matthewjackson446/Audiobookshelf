import type { Db } from '../db/index.js'
import type { User } from '../models/user.js'
import { mediaPermissionWhere } from './permissions.js'

/** Filtering and sorting a podcast library. Ported from upstream's libraryItemsPodcastFilters (GPL-3.0). */

export interface PodcastQuery {
  libraryId: string
  user: User
  filterGroup: string | null
  filterValue: string | null
  sortBy?: string | null
  sortDesc?: boolean
  limit?: number
  offset?: number
  sortingIgnorePrefix: boolean
}

const SIXTY_DAYS = 60 * 24 * 60 * 60 * 1000
const sqliteDate = (d: Date) => `${d.toISOString().replace('T', ' ').replace('Z', '')} +00:00`

export function queryPodcasts(db: Db, q: PodcastQuery): { rows: { itemId: string; podcastId: string }[]; count: number } {
  const where: string[] = []
  const params: unknown[] = []
  const { filterGroup: group, filterValue: value } = q

  if (group === 'feed-open') where.push("EXISTS (SELECT 1 FROM feeds f WHERE f.entityId = li.id AND f.entityType = 'libraryItem')")
  else if (group === 'issues') where.push('(li.isMissing = 1 OR li.isInvalid = 1)')
  else if (group === 'recent') {
    where.push('li.createdAt >= ?')
    params.push(sqliteDate(new Date(Date.now() - SIXTY_DAYS)))
  }

  if (group === 'genres' || group === 'tags') {
    where.push(`(SELECT count(*) FROM json_each(p.${group}) WHERE json_valid(p.${group}) AND json_each.value = ?) >= 1`)
    params.push(value)
  } else if (group === 'languages') {
    where.push('p.language = ?')
    params.push(value)
  } else if (group === 'explicit') {
    where.push('p.explicit = 1')
  }

  const perm = mediaPermissionWhere(q.user, 'p')
  where.push(...perm.sql)
  params.push(...perm.params)

  const dir = q.sortDesc ? 'DESC' : 'ASC'
  const order: string[] = []
  switch (q.sortBy) {
    case 'addedAt':
      order.push(`li.createdAt ${dir}`)
      break
    case 'size':
      order.push(`li.size ${dir}`)
      break
    case 'birthtimeMs':
      order.push(`li.birthtime ${dir}`)
      break
    case 'mtimeMs':
      order.push(`li.mtime ${dir}`)
      break
    case 'media.metadata.author':
      order.push(`p.author COLLATE NOCASE ${q.sortDesc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST'}`)
      break
    case 'media.metadata.title':
      order.push(`${q.sortingIgnorePrefix ? 'li.titleIgnorePrefix' : 'li.title'} COLLATE NOCASE ${dir}`)
      break
    case 'media.numTracks':
      order.push(`p.numEpisodes ${dir}`)
      break
    case 'random':
      order.push('random()')
      break
  }
  order.push(`li.rowid ${q.sortBy && q.sortBy !== 'random' ? dir : 'ASC'}`) // ties: see queries/books.ts

  const from = "podcasts p INNER JOIN libraryItems li ON p.id = li.mediaId AND (li.libraryId = ? AND li.mediaType = 'podcast')"
  const whereSql = ` WHERE ${where.length ? where.join(' AND ') : '1=1'}`
  params.unshift(q.libraryId)
  const count = db.prepare(`SELECT count(DISTINCT p.id) FROM ${from}${whereSql}`).pluck().get(...params) as number
  const sql = `SELECT li.id AS itemId, p.id AS podcastId FROM ${from}${whereSql} ORDER BY ${order.join(', ')} LIMIT ?, ?`
  const pageParams = [...params, q.offset ?? 0, q.limit || 10000000000000]
  return { rows: db.prepare(sql).all(...pageParams) as { itemId: string; podcastId: string }[], count }
}
