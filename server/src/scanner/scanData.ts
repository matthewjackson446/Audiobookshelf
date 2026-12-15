// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's scanner/LibraryItemScanData.js (https://github.com/advplyr/audiobookshelf, v2.38.0),
// GPL-3.0. Changes: TypeScript; the item is a row saved with raw SQL (ItemRecord) instead of a Sequelize model.
import type { Db } from '../db/index.js'
import { dbDateMs, parseJson, toDbDate } from '../db/values.js'
import type { LibraryItemRow } from '../models/media.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import { LogLevel, globals, type FilenameMetadata, type LibraryFileJSON, type LibraryFileObj } from './abs.js'
import type { ScanLogger } from './scanLog.js'

const extOf = (lf: { metadata: { ext?: string } }) => lf.metadata.ext?.slice(1).toLowerCase() || ''
const isAudio = (lf: { metadata: { ext?: string } }) => globals.SupportedAudioTypes.includes(extOf(lf))
const isImage = (lf: { metadata: { ext?: string } }) => globals.SupportedImageTypes.includes(extOf(lf))
const isEbook = (lf: { metadata: { ext?: string } }) => globals.SupportedEbookTypes.includes(extOf(lf))

type RowKey = keyof LibraryItemRow
/** A library item row being scanned: change fields with set(), then save() writes only what changed. */
export class ItemRecord {
  readonly dirty = new Set<RowKey | 'libraryFiles'>()
  libraryFiles: LibraryFileJSON[]

  constructor(readonly row: LibraryItemRow) {
    this.libraryFiles = parseJson<LibraryFileJSON[]>(row.libraryFiles, [])
  }

  static load(db: Db, id: string): ItemRecord | null {
    const row = db.prepare('SELECT * FROM libraryItems WHERE id = ?').get(id) as LibraryItemRow | undefined
    return row ? new ItemRecord(row) : null
  }

  get id() {
    return this.row.id
  }
  get path() {
    return this.row.path ?? ''
  }
  get relPath() {
    return this.row.relPath ?? ''
  }
  get isFile() {
    return !!this.row.isFile
  }
  get isMissing() {
    return !!this.row.isMissing
  }

  set<K extends RowKey>(key: K, value: LibraryItemRow[K]) {
    if (this.row[key] === value) return
    this.row[key] = value
    this.dirty.add(key)
  }
  setBool(key: 'isFile' | 'isMissing' | 'isInvalid', value: boolean) {
    this.set(key, value ? 1 : 0)
  }
  setDate(key: 'mtime' | 'ctime' | 'birthtime' | 'lastScan', ms: number) {
    if (dbDateMs(this.row[key]) === ms) return
    this.row[key] = toDbDate(ms)
    this.dirty.add(key)
  }
  markFilesChanged() {
    this.dirty.add('libraryFiles')
  }

  /** Writes the changed columns, with a new updatedAt, as Sequelize's save() does. */
  save(db: Db): boolean {
    if (!this.dirty.size) return false
    const keys = [...this.dirty]
    const values = keys.map((k) => (k === 'libraryFiles' ? JSON.stringify(this.libraryFiles) : this.row[k as RowKey]))
    const now = toDbDate()
    db.prepare(`UPDATE libraryItems SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...values, now, this.row.id)
    this.row.libraryFiles = JSON.stringify(this.libraryFiles)
    this.row.updatedAt = now
    this.dirty.clear()
    return true
  }
}

interface ModifiedFile {
  old: LibraryFileJSON
  new: LibraryFileJSON
}

export interface ScanDataInit {
  libraryFolderId: string
  libraryId: string
  mediaType: 'book' | 'podcast'
  ino: string
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  path: string
  relPath: string
  isFile: boolean
  mediaMetadata: FilenameMetadata | null
  libraryFiles: LibraryFileObj[]
}

/** One library item as found on disk, and how it differs from the stored item. */
export class LibraryItemScanData {
  libraryFolderId: string
  libraryId: string
  mediaType: 'book' | 'podcast'
  ino: string
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  path: string
  relPath: string
  isFile: boolean
  mediaMetadata: FilenameMetadata
  libraryFiles: LibraryFileObj[]

  hasChanges = false
  hasPathChange = false
  libraryFilesRemoved: LibraryFileJSON[] = []
  libraryFilesAdded: LibraryFileObj[] = []
  libraryFilesModified: ModifiedFile[] = []

  constructor(d: ScanDataInit) {
    this.libraryFolderId = d.libraryFolderId
    this.libraryId = d.libraryId
    this.mediaType = d.mediaType
    this.ino = d.ino
    this.mtimeMs = d.mtimeMs
    this.ctimeMs = d.ctimeMs
    this.birthtimeMs = d.birthtimeMs
    this.path = d.path
    this.relPath = d.relPath
    this.isFile = d.isFile
    this.mediaMetadata = d.mediaMetadata as FilenameMetadata
    this.libraryFiles = d.libraryFiles
  }

  /** The columns of a new library item. */
  get libraryItemObject() {
    let size = 0
    this.libraryFiles.forEach((lf) => (size += !isNaN(lf.metadata.size) ? Number(lf.metadata.size) : 0))
    return {
      ino: this.ino,
      path: this.path,
      relPath: this.relPath,
      mediaType: this.mediaType,
      isFile: this.isFile,
      mtime: this.mtimeMs,
      ctime: this.ctimeMs,
      birthtime: this.birthtimeMs,
      lastScan: Date.now(),
      lastScanVersion: COMPAT_SERVER_VERSION,
      libraryFiles: this.libraryFiles.map((lf) => lf.toJSON()),
      libraryId: this.libraryId,
      libraryFolderId: this.libraryFolderId,
      size
    }
  }

  get hasLibraryFileChanges() {
    return this.libraryFilesRemoved.length + this.libraryFilesModified.length + this.libraryFilesAdded.length > 0
  }
  get hasAudioFileChanges() {
    return this.audioLibraryFilesRemoved.length + this.audioLibraryFilesAdded.length + this.audioLibraryFilesModified.length > 0
  }
  get audioLibraryFilesModified() {
    return this.libraryFilesModified.filter((lf) => isAudio(lf.old))
  }
  get audioLibraryFilesRemoved() {
    return this.libraryFilesRemoved.filter(isAudio)
  }
  get audioLibraryFilesAdded() {
    return this.libraryFilesAdded.filter(isAudio)
  }
  get audioLibraryFiles() {
    return this.libraryFiles.filter(isAudio)
  }
  get imageLibraryFilesModified() {
    return this.libraryFilesModified.filter((lf) => isImage(lf.old))
  }
  get imageLibraryFilesRemoved() {
    return this.libraryFilesRemoved.filter(isImage)
  }
  get imageLibraryFiles() {
    return this.libraryFiles.filter(isImage)
  }
  get ebookLibraryFilesModified() {
    return this.libraryFilesModified.filter((lf) => isEbook(lf.old))
  }
  get ebookLibraryFiles() {
    return this.libraryFiles.filter(isEbook)
  }
  get descTxtLibraryFile() {
    return this.libraryFiles.find((lf) => lf.metadata.filename === 'desc.txt')
  }
  get readerTxtLibraryFile() {
    return this.libraryFiles.find((lf) => lf.metadata.filename === 'reader.txt')
  }
  get metadataJsonLibraryFile() {
    return this.libraryFiles.find((lf) => lf.metadata.filename === 'metadata.json')
  }
  get metadataOpfLibraryFile() {
    return this.libraryFiles.find((lf) => lf.metadata.ext.toLowerCase() === '.opf')
  }
  get metadataNfoLibraryFile() {
    return this.libraryFiles.find((lf) => lf.metadata.ext.toLowerCase() === '.nfo')
  }

  /** Updates the stored item from what's on disk and saves it. True when anything changed. */
  checkLibraryItemData(db: Db, existing: ItemRecord, log: ScanLogger): boolean {
    this.hasChanges = false
    this.hasPathChange = false
    const row = existing.row
    const compare: [RowKey, unknown][] = [
      ['libraryFolderId', this.libraryFolderId],
      ['ino', this.ino],
      ['path', this.path],
      ['relPath', this.relPath],
      ['isFile', this.isFile]
    ]
    for (const [key, value] of compare) {
      const current = key === 'isFile' ? !!row.isFile : row[key]
      if (current !== value) {
        log.addLog(LogLevel.DEBUG, `Library item "${row.relPath}" key "${key}" changed from "${current}" to "${value}"`)
        if (key === 'isFile') existing.setBool('isFile', value as boolean)
        else existing.set(key, value as never)
        this.hasChanges = true
        if (key === 'relPath' || key === 'path') this.hasPathChange = true
      }
    }
    for (const [key, ms] of [
      ['mtime', this.mtimeMs],
      ['birthtime', this.birthtimeMs],
      ['ctime', this.ctimeMs]
    ] as const) {
      if (dbDateMs(row[key]) !== ms) {
        log.addLog(LogLevel.DEBUG, `Library item "${row.relPath}" key "${key}" changed from "${dbDateMs(row[key])}" to "${ms}"`)
        existing.setDate(key, ms)
        this.hasChanges = true
      }
    }
    if (existing.isMissing) {
      log.addLog(LogLevel.DEBUG, `Library item "${row.relPath}" was missing but now found`)
      existing.setBool('isMissing', false)
      this.hasChanges = true
    }

    this.libraryFilesRemoved = []
    this.libraryFilesModified = []
    let added = [...this.libraryFiles]
    for (const existingFile of [...existing.libraryFiles]) {
      let match = this.libraryFiles.find((lf) => lf.metadata.path === existingFile.metadata.path)
      if (!match) {
        match = this.libraryFiles.find((lf) => lf.ino === existingFile.ino)
        if (match) {
          log.addLog(LogLevel.INFO, `Library file with path "${existingFile.metadata.path}" not found, but found file with matching inode value "${existingFile.ino}" at path "${match.metadata.path}"`)
        }
      }
      if (!match) {
        log.addLog(LogLevel.INFO, `Library file "${existingFile.metadata.path}" was removed from library item "${row.relPath}"`)
        this.libraryFilesRemoved.push(existingFile)
        existing.libraryFiles = existing.libraryFiles.filter((lf) => lf !== existingFile)
        this.hasChanges = true
      } else {
        added = added.filter((lf) => lf !== match)
        const before = structuredClone(existingFile)
        if (this.compareUpdateLibraryFile(row.path ?? '', existingFile, match, log)) {
          this.libraryFilesModified.push({ old: before, new: existingFile })
          this.hasChanges = true
        }
      }
    }
    if (added.length) {
      this.hasChanges = true
      for (const libraryFile of added) {
        log.addLog(LogLevel.INFO, `New library file found with path "${libraryFile.metadata.path}" for library item "${row.relPath}"`)
        if (libraryFile.isEBookFile) libraryFile.isSupplementary = true
        existing.libraryFiles.push(libraryFile.toJSON())
      }
    }
    this.libraryFilesAdded = added

    if (!this.hasChanges) return false
    existing.set('size', existing.libraryFiles.reduce((n, lf) => n + lf.metadata.size, 0))
    existing.setDate('lastScan', Date.now())
    existing.set('lastScanVersion', COMPAT_SERVER_VERSION)
    if (this.hasLibraryFileChanges) existing.markFilesChanged()
    existing.save(db)
    return true
  }

  /** Copies changed metadata from the scanned file onto the stored one. False when nothing changed. */
  compareUpdateLibraryFile(itemPath: string, existingFile: LibraryFileJSON, scanned: LibraryFileObj, log: ScanLogger): boolean {
    let hasChanges = false
    if (existingFile.ino !== scanned.ino) {
      existingFile.ino = scanned.ino
      hasChanges = true
    }
    const meta = existingFile.metadata as unknown as Record<string, unknown>
    const scannedMeta = scanned.metadata as unknown as Record<string, unknown>
    for (const key in meta) {
      if (meta[key] !== scannedMeta[key]) {
        if (key !== 'path' && key !== 'relPath') {
          log.addLog(LogLevel.DEBUG, `Library file "${existingFile.metadata.relPath}" for library item "${itemPath}" key "${key}" changed from "${meta[key]}" to "${scannedMeta[key]}"`)
        } else {
          log.addLog(LogLevel.DEBUG, `Library file for library item "${itemPath}" key "${key}" changed from "${meta[key]}" to "${scannedMeta[key]}"`)
        }
        meta[key] = scannedMeta[key]
        hasChanges = true
      }
    }
    if (hasChanges) existingFile.updatedAt = Date.now()
    return hasChanges
  }

  /** True if the book's audio file was among the files removed (by path, then inode). */
  checkAudioFileRemoved(audioFile: { ino: string; metadata: { path: string } }) {
    if (!this.audioLibraryFilesRemoved.length) return false
    if (this.audioLibraryFilesRemoved.some((af) => af.metadata.path === audioFile.metadata.path)) return true
    return this.audioLibraryFilesRemoved.some((af) => af.ino === audioFile.ino)
  }

  /** True if the book's ebook file is gone. */
  checkEbookFileRemoved(ebookFile: { ino: string; metadata: { path: string } }) {
    if (!this.ebookLibraryFiles.length) return true
    if (this.ebookLibraryFiles.some((lf) => lf.metadata.path === ebookFile.metadata.path)) return false
    return !this.ebookLibraryFiles.some((lf) => lf.ino === ebookFile.ino)
  }

  /** Metadata parsed from the folder names. */
  setBookMetadataFromFilenames(bookMetadata: Record<string, any>) {
    const keysToMap = ['title', 'subtitle', 'publishedYear', 'asin']
    const md = this.mediaMetadata as unknown as Record<string, any>
    for (const key in md) {
      if (keysToMap.includes(key) && md[key]) bookMetadata[key] = md[key]
    }
    if (md.authors?.length) bookMetadata.authors = md.authors
    if (md.narrators?.length) bookMetadata.narrators = md.narrators
    if (md.seriesName) bookMetadata.series = [{ name: md.seriesName, sequence: md.seriesSequence || null }]
  }
}
