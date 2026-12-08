import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { Db } from '../src/db/index.js'
import { toDbDate } from '../src/db/values.js'

/** Builds small libraries straight into the upstream schema, for tests that need no official server. */
export class LibraryFixture {
  readonly libraryId = randomUUID()
  readonly folderId = randomUUID()
  private clock = Date.parse('2026-11-01T10:00:00Z')

  constructor(
    readonly db: Db,
    readonly mediaType: 'book' | 'podcast' = 'book',
    name = 'Books'
  ) {
    const now = this.tick()
    db.prepare('INSERT INTO libraries (id, name, displayOrder, icon, mediaType, provider, settings, extraData, createdAt, updatedAt) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)').run(
      this.libraryId,
      name,
      'database',
      mediaType,
      'google',
      JSON.stringify({ coverAspectRatio: 1 }),
      '{}',
      now,
      now
    )
    db.prepare('INSERT INTO libraryFolders (id, path, libraryId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(this.folderId, `/media/${name}`, this.libraryId, now, now)
  }

  /** Each row gets a later timestamp than the last, so "recent" orders are predictable. */
  tick() {
    this.clock += 60_000
    return toDbDate(this.clock)
  }

  author(name: string) {
    const id = randomUUID()
    const now = this.tick()
    this.db.prepare('INSERT INTO authors (id, name, lastFirst, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, ?, ?, ?)').run(id, name, name, now, now, this.libraryId)
    return id
  }

  series(name: string) {
    const id = randomUUID()
    const now = this.tick()
    this.db.prepare('INSERT INTO series (id, name, nameIgnorePrefix, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, ?, ?, ?)').run(id, name, name, now, now, this.libraryId)
    return id
  }

  book(o: {
    title: string
    authors?: string[]
    series?: [string, string | null][]
    tags?: string[]
    genres?: string[]
    narrators?: string[]
    explicit?: boolean
    duration?: number
    coverPath?: string
    size?: number
    /** Real audio files for playback tests: each becomes an included track and a library file. */
    files?: { path: string; duration: number; mimeType?: string }[]
  }) {
    const bookId = randomUUID()
    const itemId = randomUUID()
    const now = this.tick()
    const files = o.files ?? [{ path: '/x/01.mp3', duration: o.duration ?? 60, mimeType: undefined }]
    const audioFiles = files.map((f, i) => {
      const filename = f.path.split(/[\/]/).pop()!
      const ext = filename.slice(filename.lastIndexOf('.'))
      const size = o.files ? fs.statSync(f.path).size : (o.size ?? 1000)
      return { index: i + 1, ino: String(i + 1), metadata: { filename, ext, path: f.path, relPath: filename, size, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 }, duration: f.duration, mimeType: f.mimeType, exclude: false }
    })
    const libraryFiles = o.files ? audioFiles.map((af) => ({ ino: af.ino, metadata: af.metadata, isSupplementary: false, addedAt: 0, updatedAt: 0 })) : []
    const duration = o.files ? files.reduce((t, f) => t + f.duration, 0) : (o.duration ?? 60)
    this.db
      .prepare(
        `INSERT INTO books (id, title, titleIgnorePrefix, explicit, abridged, coverPath, duration, narrators, audioFiles, ebookFile, chapters, tags, genres, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, '[]', ?, ?, ?, ?)`
      )
      .run(bookId, o.title, o.title, o.explicit ? 1 : 0, o.coverPath ?? null, duration, JSON.stringify(o.narrators ?? []), JSON.stringify(audioFiles), JSON.stringify(o.tags ?? []), JSON.stringify(o.genres ?? []), now, now)
    this.db
      .prepare(
        `INSERT INTO libraryItems (id, ino, path, relPath, mediaId, mediaType, isFile, isMissing, isInvalid, mtime, ctime, birthtime, size, libraryFiles, extraData, title, titleIgnorePrefix, createdAt, updatedAt, libraryId, libraryFolderId)
         VALUES (?, ?, ?, ?, ?, 'book', 0, 0, 0, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)`
      )
      .run(itemId, itemId.slice(0, 6), `/media/${o.title}`, o.title, bookId, now, now, now, o.size ?? 1000, JSON.stringify(libraryFiles), o.title, o.title, now, now, this.libraryId, this.folderId)
    for (const a of o.authors ?? []) this.db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)').run(randomUUID(), this.tick(), bookId, a)
    for (const [s, seq] of o.series ?? []) this.db.prepare('INSERT INTO bookSeries (id, sequence, createdAt, bookId, seriesId) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), seq, this.tick(), bookId, s)
    return { bookId, itemId }
  }

  progress(userId: string, book: { bookId: string; itemId: string }, o: { currentTime?: number; isFinished?: boolean }) {
    const now = this.tick()
    this.db
      .prepare(
        `INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, duration, currentTime, isFinished, hideFromContinueListening, ebookProgress, finishedAt, extraData, createdAt, updatedAt, userId)
         VALUES (?, ?, 'book', 60, ?, ?, 0, 0, ?, ?, ?, ?, ?)`
      )
      .run(randomUUID(), book.bookId, o.currentTime ?? 0, o.isFinished ? 1 : 0, o.isFinished ? now : null, JSON.stringify({ libraryItemId: book.itemId, progress: 0 }), now, now, userId)
  }
}
