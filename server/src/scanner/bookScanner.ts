// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's scanner/BookScanner.js and the metadata file scanners (OpfFileScanner,
// NfoFileScanner, AbsMetadataFileScanner) (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript and raw SQL in place of Sequelize; no in-memory filter-data cache (lookups go to the
// database); finding covers online waits for the metadata providers (milestone 7).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import type { Db } from '../db/index.js'
import { parseJson, toDbBool, toDbDate } from '../db/values.js'
import { authorToOldJSON, loadItem, type BookRow, type LoadedBook } from '../models/media.js'
import { getTitleParts } from '../util/text.js'
import { dedupeNames, nameToLastFirst, parseNameString, sanitizeHtml } from '../vendor/abs.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import {
  AudioFile,
  EBookFile,
  LogLevel,
  abmetadataGenerator,
  areEquivalent,
  audioFileScanner,
  fileUtils,
  globals,
  parseEbookMetadata,
  parseNfoMetadata,
  parseOpfMetadata,
  type AudioFileObj,
  type EbookScanData
} from './abs.js'
import { saveEbookCoverArt, saveEmbeddedCoverArt, saveScannedMetadataFile, searchForCover } from './mediaFiles.js'
import { ItemRecord, type LibraryItemScanData } from './scanData.js'
import type { ScanLogger } from './scanLog.js'

export const DEFAULT_METADATA_PRECEDENCE = ['folderStructure', 'audioMetatags', 'nfoFile', 'txtFiles', 'opfFile', 'absMetadata']

export interface LibrarySettings {
  audiobooksOnly?: boolean
  metadataPrecedence?: string[]
  [k: string]: unknown
}

/** Metadata gathered from files, in precedence order. Undefined means "not found". */
export interface BookMetadata {
  title: string
  titleIgnorePrefix?: string
  subtitle?: string
  publishedYear?: string
  publishedDate?: string
  publisher?: string
  description?: string
  isbn?: string
  asin?: string
  language?: string
  narrators: string[]
  genres: string[]
  tags: string[]
  authors: string[]
  series: { name: string; sequence: string | null }[]
  chapters: any[]
  explicit?: boolean
  abridged?: boolean
  coverPath?: string | null
}

/** Upstream's Database.getAuthorIdByName during a scan: an exact name match in the library. */
const authorIdByName = (db: Db, libraryId: string, name: string) =>
  (db.prepare('SELECT id FROM authors WHERE libraryId = ? AND name = ? LIMIT 1').pluck().get(libraryId, name) as string | undefined) ?? null
const seriesIdByName = (db: Db, libraryId: string, name: string) =>
  (db.prepare('SELECT id FROM series WHERE libraryId = ? AND name = ? LIMIT 1').pluck().get(libraryId, name) as string | undefined) ?? null

function createAuthor(db: Db, libraryId: string, name: string) {
  const now = toDbDate()
  const id = randomUUID()
  db.prepare('INSERT INTO authors (id, name, lastFirst, asin, description, imagePath, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?)').run(
    id,
    name,
    nameToLastFirst(name),
    now,
    now,
    libraryId
  )
  return db.prepare('SELECT * FROM authors WHERE id = ?').get(id) as import('../models/media.js').AuthorRow
}

/** Creates a series, or finds the one a concurrent insert made (the unique index is on name and library). */
function findOrCreateSeriesForScan(db: Db, libraryId: string, name: string, prefixes: string[]) {
  const now = toDbDate()
  const id = randomUUID()
  try {
    db.prepare('INSERT INTO series (id, name, nameIgnorePrefix, description, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, NULL, ?, ?, ?)').run(
      id,
      name,
      getTitleParts(name, prefixes)[0],
      now,
      now,
      libraryId
    )
    return { id, created: true }
  } catch (err) {
    const existing = seriesIdByName(db, libraryId, name)
    if (!existing) throw err
    return { id: existing, created: false }
  }
}

/** True when the insert hit a unique index (upstream catches SequelizeUniqueConstraintError the same way). */
const isUniqueError = (err: unknown) => (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE'

const BOOK_SCALARS = ['title', 'titleIgnorePrefix', 'subtitle', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language', 'coverPath'] as const
const BOOK_ARRAYS = ['narrators', 'genres', 'tags', 'chapters'] as const

/** A book row being rescanned: fields as upstream's model exposes them, saved with only the changed columns. */
class BookState {
  title: string | null
  titleIgnorePrefix: string | null
  subtitle: string | null
  publishedYear: string | null
  publishedDate: string | null
  publisher: string | null
  description: string | null
  isbn: string | null
  asin: string | null
  language: string | null
  coverPath: string | null
  explicit: boolean
  abridged: boolean
  duration: number
  narrators: string[]
  genres: string[]
  tags: string[]
  chapters: any[]
  audioFiles: any[]
  ebookFile: any
  private readonly original: Record<string, string | number | null>

  constructor(readonly row: BookRow) {
    this.title = row.title
    this.titleIgnorePrefix = row.titleIgnorePrefix
    this.subtitle = row.subtitle
    this.publishedYear = row.publishedYear
    this.publishedDate = row.publishedDate
    this.publisher = row.publisher
    this.description = row.description
    this.isbn = row.isbn
    this.asin = row.asin
    this.language = row.language
    this.coverPath = row.coverPath
    this.explicit = !!row.explicit
    this.abridged = !!row.abridged
    this.duration = row.duration ?? 0
    this.narrators = parseJson<string[]>(row.narrators, [])
    this.genres = parseJson<string[]>(row.genres, [])
    this.tags = parseJson<string[]>(row.tags, [])
    this.chapters = parseJson<any[]>(row.chapters, [])
    this.audioFiles = parseJson<any[]>(row.audioFiles, [])
    this.ebookFile = parseJson<any>(row.ebookFile, null)
    this.original = this.columns()
  }

  get id() {
    return this.row.id
  }

  private columns(): Record<string, string | number | null> {
    const cols: Record<string, string | number | null> = {}
    for (const k of BOOK_SCALARS) cols[k] = this[k]
    for (const k of BOOK_ARRAYS) cols[k] = JSON.stringify(this[k])
    cols.explicit = toDbBool(this.explicit)
    cols.abridged = toDbBool(this.abridged)
    cols.duration = this.duration
    cols.audioFiles = JSON.stringify(this.audioFiles)
    cols.ebookFile = this.ebookFile ? JSON.stringify(this.ebookFile) : null
    return cols
  }

  save(db: Db) {
    const now = this.columns()
    const changed = Object.keys(now).filter((k) => now[k] !== this.original[k])
    if (!changed.length) return false
    db.prepare(`UPDATE books SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => now[k]), toDbDate(), this.id)
    for (const k of changed) this.original[k] = now[k] ?? null
    return true
  }
}

export class BookScanner {
  constructor(private readonly ctx: Ctx) {}

  private get db() {
    return this.ctx.db
  }

  /** Rescans an existing book item from scan data. */
  async rescanExistingBookLibraryItem(existing: ItemRecord, data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLogger) {
    const { db } = this
    const loaded = loadItem(db, existing.id)
    if (!loaded || loaded.media.kind !== 'book') return { wasUpdated: false }
    const book = loaded.media as LoadedBook
    const media = new BookState(book.row)
    let authors = book.authors
    let series = book.series

    let hasMediaChanges = data.hasAudioFileChanges || data.audioLibraryFiles.length !== media.audioFiles.length
    if (hasMediaChanges) {
      media.audioFiles = media.audioFiles.filter((af) => !data.checkAudioFileRemoved(af))

      if (data.audioLibraryFilesModified.length) {
        let scanned = await audioFileScanner.executeMediaFileScans('book', data, data.audioLibraryFilesModified.map((lf) => lf.new))
        media.audioFiles = media.audioFiles.map((obj) => {
          let match = scanned.find((saf) => saf.metadata.path === obj.metadata.path)
          if (!match) match = scanned.find((saf) => saf.ino === obj.ino)
          if (match) {
            scanned = scanned.filter((saf) => saf !== match)
            const audioFile = new AudioFile(obj)
            audioFile.updateFromScan(match)
            return audioFile.toJSON()
          }
          return obj
        })
        if (scanned.length) media.audioFiles.push(...scanned)
      }

      if (data.audioLibraryFilesAdded.length) {
        media.audioFiles.push(...(await audioFileScanner.executeMediaFileScans('book', data, data.audioLibraryFilesAdded)))
      }

      // Safety check: audio files on disk that the book doesn't list.
      const toAdd = data.audioLibraryFiles.filter((lf) => {
        if (media.audioFiles.some((af) => af.ino === lf.ino)) return false
        log.addLog(LogLevel.DEBUG, `Existing audio library file "${lf.metadata.relPath}" was not set on book "${media.title}" so setting it now`)
        return true
      })
      if (toAdd.length) media.audioFiles.push(...(await audioFileScanner.executeMediaFileScans('book', data, toAdd)))

      media.audioFiles = audioFileScanner.runSmartTrackOrder(existing.relPath, media.audioFiles)
      media.duration = 0
      media.audioFiles.forEach((af) => {
        if (!isNaN(af.duration)) media.duration += af.duration
      })
    }

    // Cover removed
    if (media.coverPath && data.imageLibraryFilesRemoved.some((lf) => lf.metadata.path === media.coverPath) && !fs.existsSync(media.coverPath)) {
      media.coverPath = null
      hasMediaChanges = true
    }
    // Cover modified (renamed)
    if (media.coverPath && data.imageLibraryFilesModified.length) {
      const match = data.imageLibraryFilesModified.find((f) => f.old.metadata.path === media.coverPath)
      if (match && match.new.metadata.path !== media.coverPath) {
        log.addLog(LogLevel.DEBUG, `Updating book cover "${media.coverPath}" => "${match.new.metadata.path}" for book "${media.title}"`)
        media.coverPath = match.new.metadata.path
        hasMediaChanges = true
      }
    }
    // No cover yet, but images found
    if (!media.coverPath && data.imageLibraryFiles.length) {
      const coverMatch = data.imageLibraryFiles.find((f) => /\/cover\.[^./]*$/.test(f.metadata.path))
      media.coverPath = coverMatch?.metadata.path || data.imageLibraryFiles[0]!.metadata.path
      hasMediaChanges = true
    }

    // Ebook removed
    if (media.ebookFile && (librarySettings.audiobooksOnly || data.checkEbookFileRemoved(media.ebookFile))) {
      media.ebookFile = null
      hasMediaChanges = true
    }
    // Ebook modified
    if (media.ebookFile && data.ebookLibraryFilesModified.length) {
      const match = data.ebookLibraryFilesModified.find((f) => f.old.metadata.path === media.ebookFile.metadata.path)
      if (match) {
        const ebookFile = new EBookFile(match.new)
        ebookFile.ebookFormat = ebookFile.metadata.ext.slice(1).toLowerCase()
        log.addLog(LogLevel.DEBUG, `Updating book ebook file "${media.ebookFile.metadata.path}" => "${ebookFile.metadata.path}" for book "${media.title}"`)
        media.ebookFile = ebookFile.toJSON()
        hasMediaChanges = true
      }
    }
    // No ebook yet, but ebooks found (prefer EPUB)
    if (!media.ebookFile && !librarySettings.audiobooksOnly && data.ebookLibraryFiles.length) {
      const lf = data.ebookLibraryFiles.find((f) => f.metadata.ext.slice(1).toLowerCase() === 'epub') ?? data.ebookLibraryFiles[0]!
      const json: any = lf.toJSON()
      json.ebookFormat = json.metadata.ext.slice(1).toLowerCase()
      media.ebookFile = json
      hasMediaChanges = true
    }

    const ebookScanData = await parseEbookMetadata.parse(media.ebookFile)
    const bookMetadata = await this.getBookMetadataFromScanData(media.audioFiles, ebookScanData, data, log, librarySettings, existing.id)

    let authorsUpdated = false
    const bookAuthorsRemoved: string[] = []
    let seriesUpdated = false
    const bookSeriesRemoved: string[] = []
    const md = bookMetadata as unknown as Record<string, any>
    const m = media as unknown as Record<string, any>

    for (const key in md) {
      if (md[key] === undefined || (Array.isArray(md[key]) && !md[key].length)) continue
      if (key === 'authors') {
        for (const authorName of bookMetadata.authors) {
          if (authors.some((au) => au.name === authorName)) continue
          const existingAuthorId = authorIdByName(db, data.libraryId, authorName)
          if (existingAuthorId) {
            try {
              db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)').run(randomUUID(), toDbDate(), media.id, existingAuthorId)
              log.authorsNumBooksChangedIds.add(existingAuthorId)
              log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" added author "${authorName}"`)
            } catch (err) {
              if (!isUniqueError(err)) throw err
            }
            authorsUpdated = true
          } else {
            const newAuthor = createAuthor(db, data.libraryId, authorName)
            db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)').run(randomUUID(), toDbDate(), media.id, newAuthor.id)
            this.ctx.sockets.emitter('author_added', authorToOldJSON(newAuthor))
            log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" added new author "${authorName}"`)
            authorsUpdated = true
          }
        }
        for (const author of authors) {
          if (bookMetadata.authors.includes(author.name ?? '')) continue
          db.prepare('DELETE FROM bookAuthors WHERE bookId = ? AND authorId = ?').run(media.id, author.id)
          log.authorsNumBooksChangedIds.add(author.id)
          log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" removed author "${author.name}"`)
          authorsUpdated = true
          bookAuthorsRemoved.push(author.id)
        }
      } else if (key === 'series') {
        for (const seriesObj of bookMetadata.series) {
          const existingBookSeries = series.find((se) => se.series.name === seriesObj.name)
          const seq = seriesObj.sequence ? ` with sequence "${seriesObj.sequence}"` : ''
          if (!existingBookSeries) {
            let seriesId = seriesIdByName(db, data.libraryId, seriesObj.name)
            let created = false
            if (!seriesId) {
              const r = findOrCreateSeriesForScan(db, data.libraryId, seriesObj.name, this.ctx.settings().sortingPrefixes)
              seriesId = r.id
              created = r.created
            }
            try {
              db.prepare('INSERT INTO bookSeries (id, sequence, createdAt, bookId, seriesId) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), seriesObj.sequence, toDbDate(), media.id, seriesId)
              log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" added ${created ? 'new ' : ''}series "${seriesObj.name}"${seq}`)
            } catch (err) {
              if (!isUniqueError(err)) throw err
            }
            seriesUpdated = true
          } else if (seriesObj.sequence && existingBookSeries.sequence !== seriesObj.sequence) {
            log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" series "${seriesObj.name}" sequence "${existingBookSeries.sequence || ''}" => "${seriesObj.sequence}"`)
            seriesUpdated = true
            db.prepare('UPDATE bookSeries SET sequence = ? WHERE id = ?').run(seriesObj.sequence, existingBookSeries.bookSeriesId)
            existingBookSeries.sequence = seriesObj.sequence
          }
        }
        for (const s of series) {
          if (bookMetadata.series.some((se) => se.name === s.series.name)) continue
          db.prepare('DELETE FROM bookSeries WHERE id = ?').run(s.bookSeriesId)
          log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" removed series "${s.series.name}"`)
          seriesUpdated = true
          bookSeriesRemoved.push(s.series.id)
        }
      } else if (key === 'genres' || key === 'tags' || key === 'narrators') {
        const current: string[] = m[key] || []
        const next: string[] = md[key]
        if (next.some((v) => !current.includes(v)) || current.some((v) => !next.includes(v))) {
          log.addLog(LogLevel.DEBUG, `Updating book ${key} "${current.join(',')}" => "${next.join(',')}" for book "${bookMetadata.title}"`)
          m[key] = next
          hasMediaChanges = true
        }
      } else if (key === 'chapters') {
        if (!areEquivalent(media.chapters, bookMetadata.chapters)) {
          log.addLog(LogLevel.DEBUG, `Updating book chapters for book "${bookMetadata.title}"`)
          media.chapters = bookMetadata.chapters
          hasMediaChanges = true
        }
      } else if (key === 'coverPath') {
        if (media.coverPath && media.coverPath !== bookMetadata.coverPath && !fs.existsSync(media.coverPath)) {
          log.addLog(LogLevel.DEBUG, `Updating book cover "${media.coverPath}" => "${bookMetadata.coverPath}" for book "${bookMetadata.title}" - original cover path does not exist`)
          media.coverPath = bookMetadata.coverPath ?? null
          hasMediaChanges = true
        } else if (!media.coverPath) {
          log.addLog(LogLevel.DEBUG, `Updating book cover "unset" => "${bookMetadata.coverPath}" for book "${bookMetadata.title}"`)
          media.coverPath = bookMetadata.coverPath ?? null
          hasMediaChanges = true
        }
      } else if (md[key] !== m[key]) {
        log.addLog(LogLevel.DEBUG, `Updating book ${key} "${m[key]}" => "${md[key]}" for book "${bookMetadata.title}"`)
        m[key] = md[key]
        hasMediaChanges = true
      }
    }

    if (authorsUpdated || seriesUpdated) {
      const reloaded = loadItem(db, existing.id)?.media as LoadedBook | undefined
      if (reloaded) {
        authors = reloaded.authors
        series = reloaded.series
      }
    }

    // No cover: try the audio files' embedded art, then the ebook's cover.
    const itemDir = existing.isFile ? null : existing.path
    if (!media.coverPath) {
      let extracted = await saveEmbeddedCoverArt(this.ctx, media.audioFiles, existing.id, itemDir, log)
      if (extracted) {
        log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" extracted embedded cover art from audio file to path "${extracted}"`)
        media.coverPath = extracted
        hasMediaChanges = true
      } else if (ebookScanData?.ebookCoverPath) {
        extracted = await saveEbookCoverArt(this.ctx, ebookScanData, existing.id, itemDir)
        if (extracted) {
          log.addLog(LogLevel.DEBUG, `Updating book "${bookMetadata.title}" extracted embedded cover art from ebook file to path "${extracted}"`)
          media.coverPath = extracted
          hasMediaChanges = true
        }
      }
    }

    // Still no cover: search the cover provider, if the server settings say to.
    if (!media.coverPath && this.ctx.settings().scannerFindCovers) {
      const authorName = authors
        .map((au) => au.name)
        .filter((au) => au)
        .join(', ')
      const coverPath = await searchForCover(this.ctx, existing.id, itemDir, media.title ?? '', authorName, log)
      if (coverPath) {
        media.coverPath = coverPath
        hasMediaChanges = true
      }
    }

    let libraryItemUpdated = false
    if (hasMediaChanges) {
      media.save(db)
      await saveScannedMetadataFile(this.ctx, existing, log)
      libraryItemUpdated = this.ctx.settings().storeMetadataWithItem && !existing.isFile
    }

    // A book with neither audio nor an ebook is missing.
    if (!media.audioFiles.length && !media.ebookFile) {
      if (!existing.isMissing) {
        log.addLog(LogLevel.INFO, `Book "${bookMetadata.title}" has no audio files and no ebook file. Setting library item as missing`)
        existing.setBool('isMissing', true)
        libraryItemUpdated = true
      }
    } else if (existing.isMissing) {
      log.addLog(LogLevel.INFO, `Book "${bookMetadata.title}" was missing but now has media files. Setting library item as NOT missing`)
      existing.setBool('isMissing', false)
      libraryItemUpdated = true
    }

    // Only the book's ebook isn't supplementary.
    for (const lf of existing.libraryFiles) {
      if (!globals.SupportedEbookTypes.includes(lf.metadata.ext.slice(1).toLowerCase())) continue
      const isMain = media.ebookFile && lf.ino === media.ebookFile.ino
      if (isMain ? lf.isSupplementary !== false : lf.isSupplementary !== true) {
        lf.isSupplementary = !isMain
        libraryItemUpdated = true
      }
    }
    if (libraryItemUpdated) {
      existing.markFilesChanged()
      existing.save(db)
    }

    log.seriesRemovedFromBooks.push(...bookSeriesRemoved)
    log.authorsRemovedFromBooks.push(...bookAuthorsRemoved)
    return { wasUpdated: hasMediaChanges || libraryItemUpdated || seriesUpdated || authorsUpdated }
  }

  /** Creates a book item from scan data; null when it has no audio and no ebook. */
  async scanNewBookLibraryItem(data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLogger): Promise<string | null> {
    const { db } = this
    let scannedAudioFiles = await audioFileScanner.executeMediaFileScans('book', data, data.audioLibraryFiles)
    scannedAudioFiles = audioFileScanner.runSmartTrackOrder(data.relPath, scannedAudioFiles)

    const ebookLf = librarySettings.audiobooksOnly ? null : (data.ebookLibraryFiles.find((lf) => lf.metadata.ext.slice(1).toLowerCase() === 'epub') ?? data.ebookLibraryFiles[0])
    if (!ebookLf && !scannedAudioFiles.length) {
      log.addLog(LogLevel.WARN, `Library item at path "${data.relPath}" has no audio files and no ebook file - ignoring`)
      return null
    }

    let ebookFile: any = null
    let ebookScanData: EbookScanData | null = null
    if (ebookLf) {
      ebookFile = ebookLf.toJSON()
      ebookFile.ebookFormat = ebookFile.metadata.ext.slice(1).toLowerCase()
      ebookScanData = await parseEbookMetadata.parse(ebookFile)
    }

    const bookMetadata = await this.getBookMetadataFromScanData(scannedAudioFiles, ebookScanData, data, log, librarySettings)
    bookMetadata.explicit = !!bookMetadata.explicit
    bookMetadata.abridged = !!bookMetadata.abridged

    let duration = 0
    scannedAudioFiles.forEach((af) => (duration += !isNaN(af.duration) ? Number(af.duration) : 0))

    const createdAt = Date.now()
    const bookAuthors: ({ authorId: string } | { name: string; createdAt: number })[] = []
    for (const authorName of bookMetadata.authors) {
      const authorId = authorIdByName(db, data.libraryId, authorName)
      if (authorId) {
        bookAuthors.push({ authorId })
        log.authorsNumBooksChangedIds.add(authorId)
      } else {
        bookAuthors.push({ name: authorName, createdAt: createdAt + bookAuthors.length })
      }
    }
    const bookSeries: { seriesId: string; sequence: string | null }[] = []
    for (const s of bookMetadata.series) {
      if (!s.name) continue
      let seriesId = seriesIdByName(db, data.libraryId, s.name)
      if (!seriesId) seriesId = findOrCreateSeriesForScan(db, data.libraryId, s.name, this.ctx.settings().sortingPrefixes).id
      if (bookSeries.some((bs) => bs.seriesId === seriesId)) continue
      bookSeries.push({ seriesId, sequence: s.sequence })
    }

    const item = data.libraryItemObject
    const itemId = randomUUID()
    for (const lf of item.libraryFiles) {
      if (globals.SupportedEbookTypes.includes(lf.metadata.ext.slice(1).toLowerCase())) lf.isSupplementary = lf.ino !== ebookFile?.ino
    }

    // No cover in the folder: try the audio files' embedded art, then the ebook's cover.
    const itemDir = item.isFile ? null : item.path
    if (!bookMetadata.coverPath) {
      let extracted = await saveEmbeddedCoverArt(this.ctx, scannedAudioFiles, itemId, itemDir, log)
      if (extracted) {
        log.addLog(LogLevel.DEBUG, `Extracted embedded cover from audio file at "${extracted}" for book "${bookMetadata.title}"`)
        bookMetadata.coverPath = extracted
      } else if (ebookScanData?.ebookCoverPath) {
        extracted = await saveEbookCoverArt(this.ctx, ebookScanData, itemId, itemDir)
        if (extracted) {
          log.addLog(LogLevel.DEBUG, `Extracted embedded cover from ebook file at "${extracted}" for book "${bookMetadata.title}"`)
          bookMetadata.coverPath = extracted
        }
      }
    }

    if (!bookMetadata.coverPath && this.ctx.settings().scannerFindCovers) {
      bookMetadata.coverPath = await searchForCover(this.ctx, itemId, itemDir, bookMetadata.title ?? '', bookMetadata.authors.join(', '), log)
    }

    const bookId = randomUUID()
    const newAuthors: import('../models/media.js').AuthorRow[] = []
    db.transaction(() => {
      const now = toDbDate()
      db.prepare(
        `INSERT INTO books (id, title, titleIgnorePrefix, subtitle, publishedYear, publishedDate, publisher, description, isbn, asin, language,
          explicit, abridged, coverPath, duration, narrators, audioFiles, ebookFile, chapters, tags, genres, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        bookId,
        bookMetadata.title ?? null,
        bookMetadata.titleIgnorePrefix ?? null,
        bookMetadata.subtitle ?? null,
        bookMetadata.publishedYear ?? null,
        bookMetadata.publishedDate ?? null,
        bookMetadata.publisher ?? null,
        bookMetadata.description ?? null,
        bookMetadata.isbn ?? null,
        bookMetadata.asin ?? null,
        bookMetadata.language ?? null,
        toDbBool(bookMetadata.explicit),
        toDbBool(bookMetadata.abridged),
        bookMetadata.coverPath ?? null,
        duration,
        JSON.stringify(bookMetadata.narrators),
        JSON.stringify(scannedAudioFiles),
        ebookFile ? JSON.stringify(ebookFile) : null,
        JSON.stringify(bookMetadata.chapters),
        JSON.stringify(bookMetadata.tags),
        JSON.stringify(bookMetadata.genres),
        now,
        now
      )
      const insertBookAuthor = db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)')
      for (const ba of bookAuthors) {
        if ('authorId' in ba) {
          insertBookAuthor.run(randomUUID(), toDbDate(), bookId, ba.authorId)
        } else {
          const author = createAuthor(db, data.libraryId, ba.name)
          newAuthors.push(author)
          insertBookAuthor.run(randomUUID(), toDbDate(ba.createdAt), bookId, author.id)
        }
      }
      const insertBookSeries = db.prepare('INSERT INTO bookSeries (id, sequence, createdAt, bookId, seriesId) VALUES (?, ?, ?, ?, ?)')
      for (const bs of bookSeries) insertBookSeries.run(randomUUID(), bs.sequence, toDbDate(), bookId, bs.seriesId)
      db.prepare(
        `INSERT INTO libraryItems (id, ino, path, relPath, mediaId, mediaType, isFile, isMissing, isInvalid, mtime, ctime, birthtime, size,
          lastScan, lastScanVersion, libraryFiles, extraData, title, titleIgnorePrefix, authorNamesFirstLast, authorNamesLastFirst,
          createdAt, updatedAt, libraryId, libraryFolderId)
         VALUES (?, ?, ?, ?, ?, 'book', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        itemId,
        item.ino,
        item.path,
        item.relPath,
        bookId,
        toDbBool(item.isFile),
        toDbDate(item.mtime),
        toDbDate(item.ctime),
        toDbDate(item.birthtime),
        item.size,
        toDbDate(item.lastScan),
        COMPAT_SERVER_VERSION,
        JSON.stringify(item.libraryFiles),
        bookMetadata.title ?? null,
        bookMetadata.titleIgnorePrefix ?? null,
        bookMetadata.authors.join(', '),
        bookMetadata.authors.map((a) => nameToLastFirst(a)).join(', '),
        now,
        now,
        data.libraryId,
        data.libraryFolderId
      )
    })()
    for (const author of newAuthors) this.ctx.sockets.emitter('author_added', authorToOldJSON(author))

    const record = ItemRecord.load(db, itemId)!
    await saveScannedMetadataFile(this.ctx, record, log)
    if (this.ctx.settings().storeMetadataWithItem && !record.isFile) {
      record.markFilesChanged()
      record.save(db)
    }
    return itemId
  }

  /** Gathers metadata from each source in the library's precedence order; later sources win. */
  async getBookMetadataFromScanData(
    audioFiles: any[],
    ebookScanData: EbookScanData | null,
    data: LibraryItemScanData,
    log: ScanLogger,
    librarySettings: LibrarySettings,
    existingItemId: string | null = null
  ): Promise<BookMetadata> {
    const bookMetadata: BookMetadata = {
      title: data.mediaMetadata.title,
      titleIgnorePrefix: undefined,
      subtitle: undefined,
      publishedYear: undefined,
      publisher: undefined,
      description: undefined,
      isbn: undefined,
      asin: undefined,
      language: undefined,
      narrators: [],
      genres: [],
      tags: [],
      authors: [],
      series: [],
      chapters: [],
      explicit: undefined,
      abridged: undefined,
      coverPath: undefined
    }
    const sources = new MetadataSources(this.ctx, bookMetadata, audioFiles, ebookScanData, data, log, existingItemId)
    const precedence = librarySettings.metadataPrecedence || DEFAULT_METADATA_PRECEDENCE
    log.addLog(LogLevel.DEBUG, `"${bookMetadata.title}" Getting metadata with precedence [${precedence.join(', ')}]`)
    for (const source of precedence) {
      const fn = (sources as unknown as Record<string, unknown>)[source]
      if (typeof fn === 'function' && source !== 'constructor') await (fn as () => Promise<void> | void).call(sources)
      else log.addLog(LogLevel.ERROR, `Invalid metadata source "${source}"`)
    }

    if (data.imageLibraryFiles.length) {
      const coverMatch = data.imageLibraryFiles.find((f) => /\/cover\.[^./]*$/.test(f.metadata.path))
      bookMetadata.coverPath = coverMatch?.metadata.path || data.imageLibraryFiles[0]!.metadata.path
    }
    bookMetadata.titleIgnorePrefix = getTitleParts(bookMetadata.title, this.ctx.settings().sortingPrefixes)[0]
    if (typeof bookMetadata.description === 'string' && bookMetadata.description) bookMetadata.description = sanitizeHtml(bookMetadata.description)

    // One dedupe after every source: a repeated name would insert the same link twice.
    bookMetadata.authors = dedupeNames(bookMetadata.authors)
    const seen = new Set<string>()
    bookMetadata.series = bookMetadata.series.filter((s) => {
      if (!s?.name || seen.has(s.name)) return false
      seen.add(s.name)
      return true
    })
    return bookMetadata
  }
}

/** Upstream's BookScanner.BookMetadataSourceHandler: one method per metadata source. */
class MetadataSources {
  constructor(
    private readonly ctx: Ctx,
    private readonly bookMetadata: BookMetadata,
    private readonly audioFiles: (AudioFileObj | Record<string, any>)[],
    private readonly ebookScanData: EbookScanData | null,
    private readonly data: LibraryItemScanData,
    private readonly log: ScanLogger,
    private readonly existingItemId: string | null
  ) {}

  folderStructure() {
    this.data.setBookMetadataFromFilenames(this.bookMetadata)
  }

  audioMetatags() {
    const md = this.bookMetadata as unknown as Record<string, any>
    if (this.audioFiles.length) {
      const title = this.bookMetadata.title || this.data.mediaMetadata.title
      audioFileScanner.setBookMetadataFromAudioMetaTags(title, this.audioFiles, md, this.log)
    } else if (this.ebookScanData) {
      copyFileMetadata(this.ebookScanData.metadata || {}, md, false)
    }
  }

  async nfoFile() {
    const lf = this.data.metadataNfoLibraryFile
    if (!lf) return
    const text = await fileUtils.readTextFile(lf.metadata.path)
    const nfo = text ? parseNfoMetadata.parseNfoMetadata(text) : null
    if (nfo) copyFileMetadata(nfo, this.bookMetadata as unknown as Record<string, any>, true)
  }

  async txtFiles() {
    if (this.data.descTxtLibraryFile) {
      const description = await fileUtils.readTextFile(this.data.descTxtLibraryFile.metadata.path)
      if (description.trim()) this.bookMetadata.description = description.trim()
    }
    if (this.data.readerTxtLibraryFile) {
      let narrator = await fileUtils.readTextFile(this.data.readerTxtLibraryFile.metadata.path)
      narrator = narrator.split(/\r?\n/)[0]?.trim() || ''
      if (narrator) this.bookMetadata.narrators = parseNameString(narrator)?.names || []
    }
  }

  async opfFile() {
    const lf = this.data.metadataOpfLibraryFile
    if (!lf) return
    const xml = await fileUtils.readTextFile(lf.metadata.path)
    const opf = xml ? await parseOpfMetadata.parseOpfMetadataXML(xml) : null
    if (opf) copyFileMetadata(opf, this.bookMetadata as unknown as Record<string, any>, false)
  }

  /** metadata.json in the item folder, or in /metadata/items/<id> when metadata isn't stored with items. */
  async absMetadata() {
    const lf = this.data.metadataJsonLibraryFile
    let text = lf ? await fileUtils.readTextFile(lf.metadata.path) : null
    let filePath = lf?.metadata.path
    if (!text && this.existingItemId) {
      filePath = path.join(this.ctx.config.metadataPath, 'items', this.existingItemId, 'metadata.json')
      if (fs.existsSync(filePath)) text = await fileUtils.readTextFile(filePath)
    }
    if (!text) return
    this.log.addLog(LogLevel.INFO, `Found metadata file "${filePath}"`)
    const abs = abmetadataGenerator.parseJson(text, 'book') || {}
    const md = this.bookMetadata as unknown as Record<string, any>
    for (const key in abs) {
      if (abs[key] === undefined || abs[key] === null) continue
      if (['authors', 'genres', 'tags', 'chapters'].includes(key) && !abs[key]?.length) continue
      md[key] = abs[key]
    }
  }
}

/**
 * How the OPF, NFO and ebook scanners copy parsed metadata: arrays only when non-empty, other values when set, never
 * `sequence`. An NFO's series is a single name with its own sequence.
 */
function copyFileMetadata(src: Record<string, any>, dest: Record<string, any>, isNfo: boolean) {
  for (const key in src) {
    if (key === 'tags' || key === 'genres') {
      if (src[key].length) dest[key] = src[key]
    } else if (key === 'authors' || key === 'narrators') {
      if (src[key]?.length) dest[key] = src[key]
    } else if (key === 'series') {
      if (isNfo) {
        if (src.series) dest.series = [{ name: src.series, sequence: src.sequence || null }]
      } else if (src.series?.length) dest.series = src.series
    } else if (src[key] && key !== 'sequence') {
      dest[key] = src[key]
    }
  }
}
