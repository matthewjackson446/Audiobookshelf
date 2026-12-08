import type { Db } from '../db/index.js'
import { dbDateMs, parseJson } from '../db/values.js'
import { naturalSortAsc } from '../util/text.js'

/** Libraries, their folders, stats and filter data. Ported from upstream's Library model and libraryFilters (GPL-3.0). */

export interface LibraryRow {
  id: string
  name: string | null
  displayOrder: number | null
  icon: string | null
  mediaType: 'book' | 'podcast'
  provider: string | null
  lastScan: string | null
  lastScanVersion: string | null
  settings: string | null
  extraData: string | null
  createdAt: string
  updatedAt: string
}

interface FolderRow {
  id: string
  path: string
  libraryId: string
  createdAt: string
}

export const libraries = {
  byId: (db: Db, id: string) => db.prepare('SELECT * FROM libraries WHERE id = ?').get(id) as LibraryRow | undefined,
  all: (db: Db) => db.prepare('SELECT * FROM libraries ORDER BY displayOrder ASC').all() as LibraryRow[]
}

export function libraryToOldJSON(db: Db, l: LibraryRow) {
  const folders = db.prepare('SELECT * FROM libraryFolders WHERE libraryId = ? ORDER BY rowid').all(l.id) as FolderRow[]
  return {
    id: l.id,
    name: l.name,
    folders: folders.map((f) => ({ id: f.id, fullPath: f.path, libraryId: f.libraryId, addedAt: dbDateMs(f.createdAt) })),
    displayOrder: l.displayOrder,
    icon: l.icon,
    mediaType: l.mediaType,
    provider: l.provider,
    settings: parseJson<Record<string, unknown>>(l.settings, {}),
    lastScan: dbDateMs(l.lastScan) || null,
    lastScanVersion: l.lastScanVersion,
    createdAt: dbDateMs(l.createdAt),
    lastUpdate: dbDateMs(l.updatedAt)
  }
}

export function librarySettings(l: LibraryRow) {
  return parseJson<Record<string, unknown>>(l.settings, {})
}

export function libraryStats(db: Db, l: LibraryRow) {
  if (l.mediaType === 'podcast') {
    const size = db.prepare("SELECT SUM(li.size) FROM libraryItems li WHERE li.mediaType = 'podcast' AND li.libraryId = ?").pluck().get(l.id) as number | null
    const s = db
      .prepare(
        `SELECT SUM(json_extract(pe.audioFile, '$.duration')) AS totalDuration, COUNT(DISTINCT(li.id)) AS totalItems, COUNT(pe.id) AS numAudioFiles
         FROM libraryItems li, podcasts p LEFT OUTER JOIN podcastEpisodes pe ON pe.podcastId = p.id WHERE p.id = li.mediaId AND li.libraryId = ?`
      )
      .get(l.id) as Record<string, number | null>
    return { totalDuration: s.totalDuration || 0, numAudioFiles: s.numAudioFiles || 0, totalItems: s.totalItems || 0, totalSize: size || 0 }
  }
  const s = db
    .prepare(
      `SELECT SUM(li.size) AS totalSize, SUM(b.duration) AS totalDuration, SUM(json_array_length(b.audioFiles)) AS numAudioFiles, COUNT(*) AS totalItems
       FROM libraryItems li, books b WHERE b.id = li.mediaId AND li.libraryId = ?`
    )
    .get(l.id) as Record<string, number | null>
  return { totalSize: s.totalSize || 0, totalDuration: s.totalDuration || 0, numAudioFiles: s.numAudioFiles || 0, totalItems: s.totalItems || 0 }
}

/**
 * The filter menus' data. Upstream caches this for 30 minutes and so serves stale menus after edits; we compute it
 * on each request (a few indexed queries), so `loadedAt` is always now.
 */
export function libraryFilterData(db: Db, l: LibraryRow) {
  const genres = new Set<string>()
  const tags = new Set<string>()
  const narrators = new Set<string>()
  const languages = new Set<string>()
  const publishers = new Set<string>()
  const publishedDecades = new Set<string>()
  let series: { id: string; name: string }[] = []
  let authors: { id: string; name: string | null }[] = []
  let bookCount = 0
  let authorCount = 0
  let seriesCount = 0
  let podcastCount = 0
  let numIssues = 0
  const addAll = (set: Set<string>, json: string | null) => {
    for (const v of parseJson<string[]>(json, []) ?? []) set.add(v)
  }

  if (l.mediaType === 'podcast') {
    const rows = db
      .prepare('SELECT p.tags, p.genres, p.language FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id WHERE li.libraryId = ?')
      .all(l.id) as { tags: string | null; genres: string | null; language: string | null }[]
    for (const p of rows) {
      addAll(tags, p.tags)
      addAll(genres, p.genres)
      if (p.language) languages.add(p.language)
    }
    podcastCount = rows.length
  } else {
    const rows = db
      .prepare(
        `SELECT b.tags, b.genres, b.publisher, b.publishedYear, b.narrators, b.language, li.isMissing, li.isInvalid
         FROM books b JOIN libraryItems li ON li.mediaId = b.id WHERE li.libraryId = ?`
      )
      .all(l.id) as Record<string, string | number | null>[]
    for (const b of rows) {
      if (b.isMissing || b.isInvalid) numIssues++
      addAll(tags, b.tags as string | null)
      addAll(genres, b.genres as string | null)
      addAll(narrators, b.narrators as string | null)
      if (b.publisher) publishers.add(String(b.publisher))
      const year = Number(b.publishedYear)
      if (b.publishedYear && !Number.isNaN(year) && year > 0 && year < 3000) publishedDecades.add(String(Math.floor(year / 10) * 10))
      if (b.language) languages.add(String(b.language))
    }
    bookCount = rows.length
    series = (db.prepare('SELECT id, name FROM series WHERE libraryId = ? ORDER BY rowid').all(l.id) as { id: string; name: string | null }[]).map((s) => ({
      id: s.id,
      name: s.name || 'No Title'
    }))
    authors = db.prepare('SELECT id, name FROM authors WHERE libraryId = ? ORDER BY rowid').all(l.id) as { id: string; name: string | null }[]
    seriesCount = series.length
    authorCount = authors.length
  }

  return {
    authors: naturalSortAsc(authors, (a) => a.name),
    genres: naturalSortAsc([...genres]),
    tags: naturalSortAsc([...tags]),
    series: naturalSortAsc(series, (s) => s.name),
    narrators: naturalSortAsc([...narrators]),
    languages: naturalSortAsc([...languages]),
    publishers: naturalSortAsc([...publishers]),
    publishedDecades: naturalSortAsc([...publishedDecades]),
    bookCount,
    authorCount,
    seriesCount,
    podcastCount,
    numIssues,
    loadedAt: Date.now()
  }
}
