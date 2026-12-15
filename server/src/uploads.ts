// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's utils/uploadPath.js and fileUtils.sanitizeFilename/isSameOrSubPath/isStrictSubPath
// (https://github.com/advplyr/audiobookshelf, after v2.38.0: uploads never overwrite or escape the library folder),
// GPL-3.0. Changes: synchronous fs calls and raw SQL in place of fs-extra and Sequelize.
import fs from 'node:fs'
import path from 'node:path'
import type { Db } from './db/index.js'
import { toPosix } from './covers.js'

export const UPLOAD_ERROR_CODE = {
  pathExists: 'UPLOAD_PATH_EXISTS',
  libraryItemExists: 'UPLOAD_LIBRARY_ITEM_EXISTS',
  duplicateFileName: 'UPLOAD_DUPLICATE_FILENAME',
  folderNotWritable: 'UPLOAD_FOLDER_NOT_WRITABLE'
}
const PATH_EXISTS = 'File already exists'
export const INVALID_PATH = 'Invalid upload path'
const INVALID_FILENAME = 'Invalid file name'
export const PLAIN_TEXT_UPLOAD_ERRORS = [INVALID_PATH, INVALID_FILENAME]

export class UploadError extends Error {
  statusCode: number
  body: Record<string, unknown> | null
  constructor(statusCode: number, message: string, code: string | null = null, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'UploadError'
    this.statusCode = statusCode
    this.body = code ? { code, error: message, ...details } : null
  }
}

/** Upstream's sanitizeFilename: strips characters no file system allows and trims to 255 UTF-16 bytes. */
export function sanitizeFilename(filename: unknown, colonReplacement = ' - '): string | false {
  if (typeof filename !== 'string') return false
  filename = filename.normalize('NFC')
  const MAX = 255
  let sanitized = (filename as string)
    .replace(':', colonReplacement)
    .replace(/[/?<>\\:*|"]/g, '')
    .replace(/[\x00-\x1f\x80-\x9f]/g, '')
    .replace(/^\.+$/, '')
    .replace(/[\n\r]/g, '')
    .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, '')
    .replace(/[. ]+$/, '')
    .replace(/\s+/g, ' ')
  const ext = path.extname(sanitized)
  const base = path.basename(sanitized, ext)
  const extBytes = Buffer.byteLength(ext, 'utf16le')
  if (Buffer.byteLength(base, 'utf16le') + extBytes > MAX) {
    let total = 0
    let trimmed = ''
    for (const ch of base) {
      total += Buffer.byteLength(ch, 'utf16le')
      if (total > MAX - extBytes) break
      trimmed += ch
    }
    sanitized = trimmed.trim() + ext
  }
  return sanitized
}

function checkSubPath(parent: string, child: string, allowSame: boolean) {
  parent = path.toNamespacedPath(parent)
  child = path.toNamespacedPath(child)
  if (parent === child) return allowSame
  const rel = path.relative(parent, child)
  if (rel === '') return allowSame
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}
export const isSameOrSubPath = (parent: string, child: string) => checkSubPath(parent, child, true)
export const isStrictSubPath = (parent: string, child: string) => checkSubPath(parent, child, false)

/** Library item folders the upload would land inside: up to two levels above it. */
function parentItemPaths(folderPath: string, outputDirectory: string): string[] {
  const rel = toPosix(path.relative(folderPath, outputDirectory))
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || !rel.includes('/')) return []
  const parent = path.posix.dirname(rel)
  const paths = [toPosix(path.join(folderPath, parent))]
  if (parent.includes('/')) paths.push(toPosix(path.join(folderPath, path.posix.dirname(parent))))
  return paths
}

/** Windows and macOS match paths that differ only in case. */
function itemsAtPaths(db: Db, paths: string[]) {
  const ph = paths.map(() => '?').join(', ')
  const caseless = process.platform === 'win32' || process.platform === 'darwin'
  const sql = caseless ? `SELECT * FROM libraryItems WHERE lower(path) IN (${paths.map(() => 'lower(?)').join(', ')}) LIMIT 1` : `SELECT * FROM libraryItems WHERE path IN (${ph}) LIMIT 1`
  return db.prepare(sql).get(...paths) as { id: string; title: string | null; libraryId: string } | undefined
}

/** POST /api/filesystem/pathexists and the upload share this. */
export function lookupUploadDirectory(db: Db, folderPath: string, outputDirectory: string): { exists: boolean; libraryItemTitle?: string } {
  if (!isSameOrSubPath(folderPath, outputDirectory)) throw new UploadError(400, INVALID_PATH)
  if (fs.existsSync(outputDirectory)) return { exists: true }
  const paths = parentItemPaths(folderPath, outputDirectory)
  const item = paths.length ? itemsAtPaths(db, paths) : undefined
  if (item) return { exists: true, libraryItemTitle: item.title || '' }
  return { exists: false }
}

const NOT_WRITABLE = ['EACCES', 'EPERM', 'EROFS']
export function notWritableUploadError(err: unknown): UploadError | null {
  if (!err || !NOT_WRITABLE.includes((err as NodeJS.ErrnoException).code ?? '')) return null
  return new UploadError(403, 'Cannot write to this library folder', UPLOAD_ERROR_CODE.folderNotWritable)
}

/**
 * Throws when the upload must not be written: outside the folder, duplicate names, inside another item, or onto
 * existing files (unless overwriting). Adding files to an existing folder needs update permission.
 */
export function assertUploadDestination(
  db: Db,
  folderPath: string,
  outputDirectory: string,
  filenames: (string | false)[],
  user: { canUpdate: boolean; canAccessItem: (itemId: string) => boolean },
  overwrite: boolean
): { directoryExists: boolean; existingFiles: Set<string> } {
  if (!isStrictSubPath(folderPath, outputDirectory)) throw new UploadError(400, INVALID_PATH)
  const seen = new Set<string>()
  for (const name of filenames) {
    if (!name) throw new UploadError(400, INVALID_FILENAME)
    const key = name.toLowerCase()
    if (seen.has(key)) throw new UploadError(409, 'Duplicate file name in upload', UPLOAD_ERROR_CODE.duplicateFileName)
    seen.add(key)
  }
  const paths = parentItemPaths(folderPath, outputDirectory)
  const parentItem = paths.length ? itemsAtPaths(db, paths) : undefined
  if (parentItem) {
    const libraryItemTitle = parentItem.title || ''
    throw new UploadError(409, `Library item exists: ${libraryItemTitle}`, UPLOAD_ERROR_CODE.libraryItemExists, { libraryItemTitle })
  }
  let dirStat: fs.Stats | null = null
  try {
    dirStat = fs.lstatSync(outputDirectory)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOTDIR') throw new UploadError(409, PATH_EXISTS, UPLOAD_ERROR_CODE.pathExists)
    if (code !== 'ENOENT') throw notWritableUploadError(err) ?? err
  }
  if (!dirStat) return { directoryExists: false, existingFiles: new Set() }
  if (!dirStat.isDirectory()) throw new UploadError(409, PATH_EXISTS, UPLOAD_ERROR_CODE.pathExists)
  if (!user.canUpdate) throw new UploadError(403, 'Forbidden')
  const existingItem = itemsAtPaths(db, [toPosix(outputDirectory)])
  if (existingItem && !user.canAccessItem(existingItem.id)) throw new UploadError(403, 'Forbidden')
  const existingFiles = new Set<string>()
  for (const name of filenames as string[]) {
    let st: fs.Stats
    try {
      st = fs.lstatSync(path.join(outputDirectory, name))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw notWritableUploadError(err) ?? err
    }
    if (st.isDirectory() || st.isSymbolicLink() || !overwrite) throw new UploadError(409, PATH_EXISTS, UPLOAD_ERROR_CODE.pathExists)
    existingFiles.add(name)
  }
  return { directoryExists: true, existingFiles }
}

/** Makes the upload folder; returns the first parent this call created. The leaf itself must be new. */
export function createUploadDirectory(outputDirectory: string): string | null {
  let first: string | null = null
  try {
    first = fs.mkdirSync(path.dirname(outputDirectory), { recursive: true }) ?? null
    fs.mkdirSync(outputDirectory)
  } catch (err) {
    if (first) removeEmptyCreatedDirectories(path.dirname(outputDirectory), first)
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'ENOTDIR') throw new UploadError(409, PATH_EXISTS, UPLOAD_ERROR_CODE.pathExists)
    throw notWritableUploadError(err) ?? err
  }
  return first
}

function removeEmptyCreatedDirectories(deepest: string, firstCreated: string) {
  let current = deepest
  while (isSameOrSubPath(firstCreated, current)) {
    try {
      if (fs.readdirSync(current).length) return
      fs.rmdirSync(current)
    } catch {
      return
    }
    current = path.dirname(current)
  }
}

/** Creates the destination file exclusively, so two uploads can't write the same path. */
export function reserveUploadFile(target: string) {
  try {
    fs.closeSync(fs.openSync(target, 'wx'))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'EISDIR') throw new UploadError(409, PATH_EXISTS, UPLOAD_ERROR_CODE.pathExists)
    throw notWritableUploadError(err) ?? err
  }
}

/** Undoes a failed upload without touching anything that was there before. */
export function rollbackFailedUpload(outputDirectory: string, firstCreated: string | null, createdOutputDirectory: boolean, createdFiles: string[]) {
  if (createdOutputDirectory) {
    fs.rmSync(outputDirectory, { recursive: true, force: true })
    if (firstCreated) removeEmptyCreatedDirectories(path.dirname(outputDirectory), firstCreated)
    return
  }
  for (const f of createdFiles) fs.rmSync(f, { force: true })
}
