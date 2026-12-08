import { createRequire } from 'node:module'
import type { Ctx } from '../context.js'
import { axiosGet } from './http.js'

/**
 * The official server's metadata providers and finders, copied into vendor/abs/metadata: Google Books, Open
 * Library, iTunes, Audible (through Audnexus), FantLab, AudiobookCovers and custom providers, with BookFinder's
 * fuzzy search and match confidence. Their HTTP goes through metadata/http.ts, which behaves like the axios they
 * were written for.
 */
const require = createRequire(import.meta.url)
const load = (name: string) => require(`../vendor/abs/metadata/${name}.cjs`)

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface BookMatch {
  title?: string
  subtitle?: string | null
  author?: string | string[] | null
  narrator?: string | null
  publisher?: string | null
  publishedYear?: string | null
  description?: string | null
  descriptionPlain?: string
  cover?: string | null
  covers?: string[]
  isbn?: string | null
  asin?: string | null
  genres?: string[] | string | null
  tags?: string[] | string | null
  series?: { series: string; sequence?: string }[] | string | null
  sequence?: string
  language?: string | null
  explicit?: boolean
  abridged?: boolean
  duration?: number
  matchConfidence?: number
  [key: string]: unknown
}
export interface PodcastSearchResult {
  id: number | string
  artistId: number | string | null
  title: string
  artistName: string
  description: string
  descriptionPlain: string
  releaseDate: string
  genres: string[]
  cover: string | null
  trackCount: number
  feedUrl: string
  pageUrl: string
  explicit: boolean
}
export interface AuthorSearchResult {
  asin: string
  description: string
  image: string | null
  name: string
}

/** The libraryItem argument BookFinder reads: only the duration, for Audible's match confidence and sort. */
export interface FinderItem {
  media: { duration?: number | null }
}

export const bookFinder = load('BookFinder') as {
  providers: string[]
  search(
    libraryItem: FinderItem | null,
    provider: string,
    title: string,
    author: string,
    isbn?: string | null,
    asin?: string | null,
    options?: { titleDistance?: number; authorDistance?: number; maxFuzzySearches?: number }
  ): Promise<BookMatch[]>
  findCovers(provider: string, title: string, author: string, options?: Record<string, unknown>): Promise<string[]>
  findChapters(asin: string, region: string): Promise<any>
}
export const podcastFinder = load('PodcastFinder') as {
  search(term: string, options?: { country?: string }): Promise<PodcastSearchResult[] | null>
  findCovers(term: string): Promise<string[] | null>
}
const Audnexus = load('Audnexus') as new () => {
  findAuthorByASIN(asin: string, region: string): Promise<AuthorSearchResult | null>
  findAuthorByName(name: string, region: string, maxLevenshtein?: number): Promise<AuthorSearchResult | null>
}
const ITunes = load('iTunes') as new () => { searchPodcasts(term: string, options?: Record<string, unknown>): Promise<PodcastSearchResult[]> }
export const iTunes = new ITunes()
export const { isValidASIN } = load('utils') as { isValidASIN(s: unknown): boolean }

/** Upstream's AuthorFinder, less saveAuthorImage (see routes/api/authors). */
export const authorFinder = {
  audnexus: new Audnexus(),
  findAuthorByASIN(asin: string, region: string) {
    if (!asin) return null
    return this.audnexus.findAuthorByASIN(asin, region)
  },
  async findAuthorByName(name: string, region?: string, options: { maxLevenshtein?: number } = {}) {
    if (!name) return null
    const maxLevenshtein = !isNaN(options.maxLevenshtein as number) ? Number(options.maxLevenshtein) : 3
    const author = await this.audnexus.findAuthorByName(name, region as string, maxLevenshtein)
    if (!author?.name) return null
    return author
  }
}

/** Display names for the provider list (upstream's SearchController providerMap). */
export const providerNames: Record<string, string> = {
  all: 'All',
  best: 'Best',
  google: 'Google Books',
  itunes: 'iTunes',
  openlibrary: 'Open Library',
  fantlab: 'FantLab.ru',
  audiobookcovers: 'AudiobookCovers.com',
  audible: 'Audible.com',
  'audible.ca': 'Audible.ca',
  'audible.uk': 'Audible.co.uk',
  'audible.au': 'Audible.com.au',
  'audible.fr': 'Audible.fr',
  'audible.de': 'Audible.de',
  'audible.jp': 'Audible.co.jp',
  'audible.it': 'Audible.it',
  'audible.in': 'Audible.in',
  'audible.es': 'Audible.es',
  audnexus: 'Audnexus'
}

const runtime = load('runtime') as {
  request: typeof axiosGet | null
  findCustomProvider: ((id: string) => { url: string; authHeaderValue: string | null } | null) | null
}

export function configureMetadataRuntime(ctx: Ctx) {
  runtime.request = axiosGet
  runtime.findCustomProvider = (id) =>
    (ctx.db.prepare('SELECT url, authHeaderValue FROM customMetadataProviders WHERE id = ?').get(id) as { url: string; authHeaderValue: string | null } | undefined) ?? null
}
