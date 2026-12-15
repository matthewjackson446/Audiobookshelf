// Talevault Server: review queues, a Talevault addition (the official server has none).
// Duplicates: books in a library that look like the same book, and items whose files look like several books.
// Matches: provider matches found for a whole library, held for an admin to approve field by field instead of
// being written straight away. Approving goes through the ordinary item update, so nothing here writes media.
// What the queues keep (found matches, dismissed groups) lives in a file of its own under the metadata folder,
// never in the database, so the database stays exactly the official server's.
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import { loadItems, type LoadedBook, type LoadedItem } from '../models/media.js'
import { bookFinder, type BookMatch } from '../metadata/abs.js'

export type FieldValue = string | string[] | { name: string; sequence: string | null }[] | null

export interface ProposedField {
  key: 'title' | 'subtitle' | 'authors' | 'narrators' | 'series' | 'publishedYear' | 'publisher' | 'description' | 'genres' | 'language' | 'isbn' | 'asin'
  current: FieldValue
  proposed: FieldValue
}

export interface MatchProposal {
  itemId: string
  libraryId: string
  provider: string
  foundAt: number
  title: string
  author: string
  /** 0 to 1, when the provider gives one. */
  confidence: number | null
  /** The match's cover; hasCover says whether the item has one now. */
  cover: string | null
  hasCover: boolean
  fields: ProposedField[]
}

export interface ReviewItem {
  id: string
  title: string
  author: string
  relPath: string
  duration: number
  size: number
  numAudioFiles: number
  hasEbook: boolean
  hasCover: boolean
  addedAt: number
}

export interface DuplicateGroup {
  key: string
  kind: 'duplicate' | 'misgrouped'
  /** Why: for duplicates, what they share; for mis-grouped items, the different albums in their tags. */
  reasons: string[]
  items: ReviewItem[]
}

export interface MatchProgress {
  libraryId: string
  provider: string
  done: number
  total: number
  found: number
  finished: boolean
  error: string | null
}

interface Store {
  matches: MatchProposal[]
  dismissed: string[]
}

const FIELD_ORDER: ProposedField['key'][] = ['title', 'subtitle', 'authors', 'narrators', 'series', 'publishedYear', 'publisher', 'description', 'genres', 'language', 'isbn', 'asin']

const splitList = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : []).map((s) => s.trim()).filter(Boolean)

/** A title or name for comparing: lower case, no edition notes, punctuation or leading article. */
export function normalise(s: string | null | undefined) {
  return (s ?? '')
    .toLowerCase()
    .replace(/[([][^)\]]*\b(un)?abridged\b[^)\]]*[)\]]/g, ' ')
    .replace(/[([][^)\]]*\bdramati[sz]ed\b[^)\]]*[)\]]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '')
}

const same = (a: FieldValue, b: FieldValue) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const empty = (v: FieldValue) => v === null || v === '' || (Array.isArray(v) && !v.length)

export class ReviewQueues {
  private readonly file: string
  private store: Store
  private readonly progress = new Map<string, MatchProgress>()

  constructor(private readonly ctx: Ctx) {
    this.file = path.join(ctx.config.metadataPath, 'shelf', 'review.json')
    this.store = this.read()
  }

  private read(): Store {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Store>
      return { matches: Array.isArray(s.matches) ? s.matches : [], dismissed: Array.isArray(s.dismissed) ? s.dismissed : [] }
    } catch {
      return { matches: [], dismissed: [] }
    }
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.store))
    fs.renameSync(tmp, this.file)
  }

  private bookItems(libraryId: string): (LoadedItem & { media: LoadedBook })[] {
    const ids = this.ctx.db.prepare("SELECT id FROM libraryItems WHERE libraryId = ? AND mediaType = 'book' ORDER BY rowid").pluck().all(libraryId) as string[]
    return loadItems(this.ctx.db, ids).filter((i): i is LoadedItem & { media: LoadedBook } => i.media.kind === 'book')
  }

  private summary(item: LoadedItem & { media: LoadedBook }): ReviewItem {
    const b = item.media
    const files = b.audioFiles.filter((f) => !f.exclude)
    return {
      id: item.row.id,
      title: b.row.title ?? '',
      author: b.authors.map((a) => a.name).join(', '),
      relPath: item.row.relPath ?? '',
      duration: b.row.duration ?? 0,
      size: Number(item.row.size) || 0,
      numAudioFiles: files.length,
      hasEbook: !!b.ebookFile,
      hasCover: !!b.row.coverPath,
      addedAt: Date.parse(String(item.row.createdAt)) || 0
    }
  }

  // ---------- Duplicates ----------

  duplicates(libraryId: string): DuplicateGroup[] {
    const items = this.bookItems(libraryId)
    const dismissed = new Set(this.store.dismissed)

    // Union-find over what two books can share: title and first author, ASIN or ISBN.
    const parent = new Map<string, string>()
    const find = (x: string): string => {
      const p = parent.get(x) ?? x
      if (p === x) return x
      const r = find(p)
      parent.set(x, r)
      return r
    }
    const union = (a: string, b: string) => parent.set(find(a), find(b))
    const firstByKey = new Map<string, string>()
    const linked = new Set<string>()
    const reasons = new Map<string, Set<string>>()
    const addReason = (id: string, r: string) => (reasons.get(id) ?? reasons.set(id, new Set()).get(id)!).add(r)
    for (const item of items) {
      const b = item.media
      const keys: [string, string][] = []
      const title = normalise(b.row.title)
      if (title) keys.push([`t:${title}|${normalise(b.authors[0]?.name)}`, 'Same title and author'])
      if (b.row.asin?.trim()) keys.push([`asin:${b.row.asin.trim().toUpperCase()}`, 'Same ASIN'])
      if (b.row.isbn?.trim()) keys.push([`isbn:${b.row.isbn.replace(/[^0-9xX]/g, '').toUpperCase()}`, 'Same ISBN'])
      for (const [key, reason] of keys) {
        const first = firstByKey.get(key)
        if (!first) {
          firstByKey.set(key, item.row.id)
          continue
        }
        union(item.row.id, first)
        linked.add(item.row.id).add(first)
        addReason(item.row.id, reason)
        addReason(first, reason)
      }
    }

    const groups = new Map<string, (LoadedItem & { media: LoadedBook })[]>()
    for (const item of items) {
      if (!linked.has(item.row.id)) continue
      const root = find(item.row.id)
      if (!groups.has(root)) groups.set(root, [])
      groups.get(root)!.push(item)
    }

    const out: DuplicateGroup[] = []
    for (const members of groups.values()) {
      if (members.length < 2) continue
      const key = `dup:${members.map((m) => m.row.id).sort().join(',')}`
      if (dismissed.has(key)) continue
      const why = new Set<string>()
      for (const m of members) for (const r of reasons.get(m.row.id) ?? []) why.add(r)
      out.push({ key, kind: 'duplicate', reasons: [...why], items: members.map((m) => this.summary(m)) })
    }

    // Mis-grouped: one item whose audio files are tagged as different albums.
    for (const item of items) {
      const albums = new Map<string, string>()
      for (const f of item.media.audioFiles) {
        if (f.exclude) continue
        const tag = (f.metaTags as { tagAlbum?: string } | undefined)?.tagAlbum?.trim()
        if (tag && !albums.has(normalise(tag))) albums.set(normalise(tag), tag)
      }
      if (albums.size < 2) continue
      const key = `mis:${item.row.id}`
      if (dismissed.has(key)) continue
      out.push({ key, kind: 'misgrouped', reasons: [...albums.values()].slice(0, 6), items: [this.summary(item)] })
    }
    return out
  }

  dismissGroup(key: string) {
    if (!/^(dup|mis):/.test(key)) return false
    if (!this.store.dismissed.includes(key)) this.store.dismissed.push(key)
    this.save()
    return true
  }

  // ---------- Matches ----------

  matches(libraryId?: string) {
    return this.store.matches.filter((m) => !libraryId || m.libraryId === libraryId)
  }

  matchProgress(libraryId: string) {
    return this.progress.get(libraryId) ?? null
  }

  /** Removes a match from the queue: approved (the client has saved the fields it wanted) or rejected. */
  resolveMatch(itemId: string) {
    const before = this.store.matches.length
    this.store.matches = this.store.matches.filter((m) => m.itemId !== itemId)
    if (this.store.matches.length === before) return false
    this.save()
    return true
  }

  /** Looks up every book in the library with the provider, in the background, queueing what would change. */
  startFindingMatches(libraryId: string, provider: string) {
    const running = this.progress.get(libraryId)
    if (running && !running.finished) return running
    const items = this.bookItems(libraryId)
    const p: MatchProgress = { libraryId, provider, done: 0, total: items.length, found: 0, finished: false, error: null }
    this.progress.set(libraryId, p)
    void (async () => {
      try {
        for (const item of items) {
          try {
            const proposal = await this.propose(item, provider)
            this.store.matches = this.store.matches.filter((m) => m.itemId !== item.row.id)
            if (proposal) {
              this.store.matches.push(proposal)
              p.found++
            }
          } catch (err) {
            this.ctx.log.warn({ err }, `[Review] Matching "${item.media.row.title}" failed`)
          }
          p.done++
          if (p.done % 10 === 0) this.save()
        }
      } catch (err) {
        p.error = err instanceof Error ? err.message : String(err)
      } finally {
        p.finished = true
        this.save()
        this.ctx.log.info(`[Review] Found ${p.found} matches to review in ${p.done} books`)
      }
    })()
    return p
  }

  /** The provider's best match for a book, as the fields it would change; null when nothing would. */
  async propose(item: LoadedItem & { media: LoadedBook }, provider: string): Promise<MatchProposal | null> {
    const b = item.media
    const author = b.authors.map((a) => a.name).join(', ')
    const results = (await bookFinder.search({ media: { duration: b.row.duration } }, provider, b.row.title ?? '', author, b.row.isbn, b.row.asin, {
      maxFuzzySearches: 2
    })) as BookMatch[]
    const m = results[0]
    if (!m) return null

    const current: Record<ProposedField['key'], FieldValue> = {
      title: b.row.title ?? null,
      subtitle: b.row.subtitle ?? null,
      authors: b.authors.map((a) => a.name ?? ''),
      narrators: b.narrators,
      series: b.series.map((s) => ({ name: s.series.name ?? '', sequence: s.sequence })),
      publishedYear: b.row.publishedYear ?? null,
      publisher: b.row.publisher ?? null,
      description: b.row.description ?? null,
      genres: b.genres,
      language: b.row.language ?? null,
      isbn: b.row.isbn ?? null,
      asin: b.row.asin ?? null
    }
    const seriesList = Array.isArray(m.series) ? m.series : m.series ? [{ series: m.series, sequence: m.sequence }] : []
    const proposed: Record<ProposedField['key'], FieldValue> = {
      title: m.title || null,
      subtitle: m.subtitle || null,
      authors: splitList(m.author),
      narrators: splitList(m.narrator),
      series: seriesList.map((s) => ({ name: s.series, sequence: s.sequence ?? null })),
      publishedYear: m.publishedYear ? String(m.publishedYear) : null,
      publisher: m.publisher || null,
      description: m.description || null,
      genres: splitList(m.genres),
      language: m.language || null,
      isbn: m.isbn || null,
      asin: m.asin || null
    }
    const fields: ProposedField[] = []
    for (const key of FIELD_ORDER) {
      if (empty(proposed[key]) || same(current[key], proposed[key])) continue
      fields.push({ key, current: current[key], proposed: proposed[key] })
    }
    const cover = m.cover || null
    if (!fields.length && !(cover && !b.row.coverPath)) return null
    return {
      itemId: item.row.id,
      libraryId: item.row.libraryId ?? '',
      provider,
      foundAt: Date.now(),
      title: b.row.title ?? '',
      author,
      confidence: typeof m.matchConfidence === 'number' ? m.matchConfidence : null,
      cover,
      hasCover: !!b.row.coverPath,
      fields
    }
  }
}
