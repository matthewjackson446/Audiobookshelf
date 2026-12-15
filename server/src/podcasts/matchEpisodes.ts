// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's Scanner.quickMatchPodcastEpisodes (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: raw SQL in place of Sequelize.
import type { Ctx } from '../context.js'
import { dbDateMs, toDbDate } from '../db/values.js'
import type { EpisodeRow, LoadedItem, LoadedPodcast } from '../models/media.js'
import { podcastUtils, type RssEpisode } from './abs.js'

export type PodcastItem = LoadedItem & { media: LoadedPodcast & { episodes: EpisodeRow[] } }

/** Scanner.quickMatchPodcastEpisodes: episodes without an enclosure get the best title match from the feed. */
export async function quickMatchPodcastEpisodes(ctx: Ctx, item: PodcastItem, overrideDetails: boolean): Promise<number> {
  const toMatch = item.media.episodes.filter((ep) => !ep.enclosureURL)
  if (!toMatch.length) return 0
  const feed = await podcastUtils.getPodcastFeed(item.media.row.feedURL ?? '')
  if (!feed) {
    ctx.log.error(`[Scanner] quickMatchPodcastEpisodes: Unable to quick match episodes feed not found for "${item.media.row.feedURL}"`)
    return 0
  }
  let updated = 0
  for (const ep of toMatch) {
    const match = podcastUtils.findMatchingEpisodesInFeed(feed, ep.title ?? '', 0.1)?.[0]?.episode
    if (match && updateEpisodeWithMatch(ctx, ep, match, overrideDetails)) updated++
  }
  return updated
}

function updateEpisodeWithMatch(ctx: Ctx, ep: EpisodeRow, m: RssEpisode, overrideDetails: boolean): boolean {
  const transformed: Record<string, unknown> = {
    title: m.title || '',
    subtitle: m.subtitle || '',
    description: m.description || '',
    enclosureURL: m.enclosure?.url || null,
    enclosureSize: m.enclosure?.length || null,
    enclosureType: m.enclosure?.type || null,
    episode: m.episode || '',
    episodeType: m.episodeType || 'full',
    season: m.season || '',
    pubDate: m.pubDate || '',
    publishedAt: m.publishedAt
  }
  const current = (key: string) => (key === 'publishedAt' ? dbDateMs(ep.publishedAt) || null : (ep as unknown as Record<string, unknown>)[key])
  const changes: Record<string, unknown> = {}
  for (const key in transformed) {
    const value = transformed[key]
    if (!value) continue
    const cur = current(key)
    if (String(cur) !== String(value) && (!cur || overrideDetails)) changes[key] = key === 'publishedAt' ? toDbDate(value as number) : value
  }
  if (!Object.keys(changes).length) return false
  const keys = Object.keys(changes)
  ctx.db.prepare(`UPDATE podcastEpisodes SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...Object.values(changes), toDbDate(), ep.id)
  return true
}
