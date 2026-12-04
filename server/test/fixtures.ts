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
  }) {
    const bookId = randomUUID()
    const itemId = randomUUID()
    const now = this.tick()
    const audioFiles = [{ index: 1, ino: '1', metadata: { filename: '01.mp3', ext: '.mp3', path: '/x/01.mp3', relPath: '01.mp3', size: o.size ?? 1000, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 }, duration: o.duration ?? 60, exclude: false }]
    this.db
      .prepare(
        `INSERT INTO books (id, title, titleIgnorePrefix, explicit, abridged, coverPath, duration, narrators, audioFiles, ebookFile, chapters, tags, genres, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, '[]', ?, ?, ?, ?)`
      )
      .run(bookId, o.title, o.title, o.explicit ? 1 : 0, o.coverPath ?? null, o.duration ?? 60, JSON.stringify(o.narrators ?? []), JSON.stringify(audioFiles), JSON.stringify(o.tags ?? []), JSON.stringify(o.genres ?? []), now, now)
    this.db
      .prepare(
        `INSERT INTO libraryItems (id, ino, path, relPath, mediaId, mediaType, isFile, isMissing, isInvalid, mtime, ctime, birthtime, size, libraryFiles, extraData, title, titleIgnorePrefix, createdAt, updatedAt, libraryId, libraryFolderId)
         VALUES (?, ?, ?, ?, ?, 'book', 0, 0, 0, ?, ?, ?, ?, '[]', '{}', ?, ?, ?, ?, ?, ?)`
      )
      .run(itemId, itemId.slice(0, 6), `/media/${o.title}`, o.title, bookId, now, now, now, o.size ?? 1000, o.title, o.title, now, now, this.libraryId, this.folderId)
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
