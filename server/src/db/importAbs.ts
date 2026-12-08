import fs from 'node:fs'
import Database from 'better-sqlite3'
import type { Db } from './index.js'
import { writeSetting } from './settings.js'
import { toDbDate } from './values.js'
import { COMPAT_SERVER_VERSION } from '../version.js'

/**
 * Copies an official server's database (absdatabase.sqlite) into ours. Our schema starts as upstream's, so rows
 * copy across unchanged: users keep their password hashes, the token secret comes with server-settings (so
 * existing app sign-ins keep working), and progress, bookmarks, sessions, collections and playlists keep their ids.
 *
 * libraryItems goes after bookAuthors so the author-name triggers find nothing to rewrite.
 */
export const IMPORT_TABLES = [
  'settings',
  'users',
  'sessions',
  'apiKeys',
  'libraries',
  'libraryFolders',
  'books',
  'podcasts',
  'podcastEpisodes',
  'authors',
  'series',
  'bookAuthors',
  'bookSeries',
  'libraryItems',
  'mediaProgresses',
  'devices',
  'playbackSessions',
  'collections',
  'collectionBooks',
  'playlists',
  'playlistMediaItems',
  'feeds',
  'feedEpisodes',
  'customMetadataProviders',
  'mediaItemShares'
] as const

export interface ImportResult {
  sourceVersion: string | null
  counts: Record<string, number>
  /** Columns upstream has that we don't: their values were left behind. */
  skippedColumns: Record<string, string[]>
  /** Rows that point at something missing (upstream allows some of these). */
  foreignKeyIssues: number
  warnings: string[]
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

const columnsOf = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${quote(table)})`).all() as { name: string }[]).map((c) => c.name)

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

export function importAbsDatabase(target: Db, sourcePath: string, opts: { force?: boolean } = {}): ImportResult {
  if (!fs.existsSync(sourcePath)) throw new Error(`No database at ${sourcePath}`)
  const existingUsers = target.prepare('SELECT count(*) FROM users').pluck().get() as number
  if (existingUsers > 0 && !opts.force) {
    throw new Error('This server already has users. Pass --force to replace all of its data with the import.')
  }

  const source = new Database(sourcePath, { readonly: true, fileMustExist: true })
  const warnings: string[] = []
  const counts: Record<string, number> = {}
  const skippedColumns: Record<string, string[]> = {}

  try {
    const hasMeta = source.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migrationsMeta'").get()
    const sourceVersion = hasMeta
      ? ((source.prepare("SELECT value FROM migrationsMeta WHERE key = 'version'").pluck().get() as string | undefined) ?? null)
      : null
    if (!sourceVersion) warnings.push('Could not read the source server version; it may be older than v2.15.')
    else if (compareVersions(sourceVersion, COMPAT_SERVER_VERSION) > 0)
      warnings.push(`Source is v${sourceVersion}, newer than the v${COMPAT_SERVER_VERSION} this server matches. Check the skipped columns.`)

    const sourceTables = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[])

    // One read transaction on the source, so a running official server can't change it halfway through.
    source.exec('BEGIN')
    target.pragma('foreign_keys = OFF')
    try {
      target.transaction(() => {
        for (const table of [...IMPORT_TABLES].reverse()) target.exec(`DELETE FROM ${quote(table)}`)

        for (const table of IMPORT_TABLES) {
          if (!sourceTables.has(table)) {
            warnings.push(`Source has no ${table} table.`)
            counts[table] = 0
            continue
          }
          const ours = new Set(columnsOf(target, table))
          const theirs = columnsOf(source, table)
          const shared = theirs.filter((c) => ours.has(c))
          const extra = theirs.filter((c) => !ours.has(c))
          if (extra.length) skippedColumns[table] = extra

          const cols = shared.map(quote).join(', ')
          const insert = target.prepare(`INSERT INTO ${quote(table)} (${cols}) VALUES (${shared.map(() => '?').join(', ')})`)
          let n = 0
          for (const row of source.prepare(`SELECT ${cols} FROM ${quote(table)}`).raw().iterate()) {
            insert.run(row as unknown[])
            n++
          }
          counts[table] = n
        }

        writeSetting(target, 'shelf-import', {
          source: sourcePath,
          sourceVersion,
          importedAt: toDbDate(),
          counts
        })
      })()
    } finally {
      target.pragma('foreign_keys = ON')
      source.exec('COMMIT')
    }

    const foreignKeyIssues = (target.prepare('PRAGMA foreign_key_check').all() as unknown[]).length
    if (foreignKeyIssues) warnings.push(`${foreignKeyIssues} rows point at missing rows (copied as they were).`)
    return { sourceVersion, counts, skippedColumns, foreignKeyIssues, warnings }
  } finally {
    source.close()
  }
}
