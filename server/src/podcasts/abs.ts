import { createRequire } from 'node:module'
import type { Ctx } from '../context.js'
import { fetchBytes } from '../net/download.js'

/**
 * The official server's podcast helpers, copied into vendor/abs/podcast: RSS parsing (podcastUtils), episode
 * matching (Fuse.js), OPML in and out, and the iTunes search. Their HTTP goes through our SSRF-guarded fetch.
 */
const require = createRequire(import.meta.url)
const load = (name: string) => require(`../vendor/abs/podcast/${name}.cjs`)

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface RssEpisode {
  title: string
  subtitle: string
  description: string
  descriptionPlain: string
  pubDate: string
  episodeType: string
  season: string
  episode: string
  author: string
  duration: string
  durationSeconds: number | null
  explicit: string
  publishedAt: number | null
  enclosure: { url: string; type?: string; length?: string }
  guid: string | null
  chaptersUrl: string | null
  chaptersType: string | null
  chapters: { id: number; title: string; start: number; end: number }[]
}
export interface RssPodcast {
  metadata: {
    title: string | null
    language: string | null
    explicit: string | null
    author: string | null
    pubDate: string | null
    link: string | null
    image: string | null
    categories: string[]
    feedUrl: string | null
    description: string | null
    descriptionPlain: string | null
    type: string | null
  }
  episodes?: RssEpisode[]
  numEpisodes?: number
}

const runtime = load('runtime') as {
  fetchBytes: typeof fetchBytes | null
  fetchJson: ((url: string, timeoutMs: number) => Promise<any>) | null
  podcastDownloadTimeout: number
}
export const podcastUtils = load('podcastUtils') as {
  getPodcastFeed(url: string, excludeEpisodeMetadata?: boolean): Promise<RssPodcast | null>
  parsePodcastRssFeedXml(xml: string, excludeEpisodeMetadata?: boolean, includeRaw?: boolean): Promise<{ podcast: RssPodcast } | null>
  findMatchingEpisodes(feedUrl: string, title: string): Promise<{ episode: RssEpisode }[] | null>
  findMatchingEpisodesInFeed(feed: RssPodcast | null, title: string, threshold?: number): { episode: RssEpisode }[] | null
}
export const opmlParser = load('parseOPML') as { parse(text: string): { title: string; feedUrl: string }[] }
export const opmlGenerator = load('opmlGenerator') as {
  generate(podcasts: { title: string | null; feedURL: string | null; description: string | null; itunesPageUrl?: string | null; language: string | null }[], indent?: boolean): string
}
const ITunes = load('iTunes') as new () => { searchPodcasts(term: string, options?: Record<string, unknown>): Promise<any[]> }
export const iTunes = new ITunes()
export const misc = load('misc') as { levenshteinDistance(a: string, b: string, caseSensitive?: boolean): number }
export const prober = require('../vendor/abs/scan/prober.cjs') as { probe(path: string): Promise<any> }
export const sanitizeFilename = (require('../vendor/abs/scan/fileUtils.cjs') as { sanitizeFilename(name: string): string | false }).sanitizeFilename

/** Upstream's global.PodcastDownloadTimeout and MaxFailedEpisodeChecks, from the same environment variables. */
const toNumber = (v: string | undefined, fallback: number) => (v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : fallback)
export const podcastDownloadTimeout = () => toNumber(process.env.PODCAST_DOWNLOAD_TIMEOUT, 30000)
export const maxFailedEpisodeChecks = () => toNumber(process.env.MAX_FAILED_EPISODE_CHECKS, 24)

export function configurePodcastRuntime(_ctx: Ctx) {
  runtime.podcastDownloadTimeout = podcastDownloadTimeout()
  runtime.fetchBytes = fetchBytes
  runtime.fetchJson = async (url, timeoutMs) => JSON.parse((await fetchBytes(url, { timeoutMs })).data.toString('utf8'))
}
