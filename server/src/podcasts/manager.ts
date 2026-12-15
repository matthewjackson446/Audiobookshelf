// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's managers/PodcastManager.js, objects/PodcastEpisodeDownload.js,
// ffmpegHelpers.downloadPodcastEpisode, CronManager's podcast crons, Podcast.createFromRequest and
// PodcastEpisode.createFromRssPodcastEpisode (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript and raw SQL; ffmpeg runs directly instead of through fluent-ffmpeg.
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import { downloadCoverFromUrl } from '../covers.js'
import { dbDateMs, parseJson, toDbDate } from '../db/values.js'
import { emitItem, fileTimestampsWithIno, removeMediaItemsFromPlaylists } from '../models/itemWrites.js'
import { episodeToOldJSONExpanded, itemToOldJSONExpanded, loadItem, type EpisodeRow, type LibraryItemRow, type PodcastRow } from '../models/media.js'
import { downloadFile, openUrl } from '../net/download.js'
import { AudioFile, LibraryFile, fileUtils, globals } from '../scanner/abs.js'
import type { TaskString } from '../scanner/tasks.js'
import { getTitlePrefixAtEnd } from '../util/text.js'
import { maxFailedEpisodeChecks, podcastDownloadTimeout, podcastUtils, prober, sanitizeFilename, type RssEpisode } from './abs.js'

const require = createRequire(import.meta.url)
const ScheduledTask = require('../vendor/abs/nodeCron/scheduled-task.cjs') as new (expression: string, fn: () => void) => { stop(): void }
const cronValidate = require('../vendor/abs/nodeCron/pattern-validation.cjs') as (expression: string) => void
const validCron = (expression: string) => {
  try {
    cronValidate(expression)
    return true
  } catch {
    return false
  }
}

/** The podcast a download is for, as it was when queued. */
interface PodcastItem {
  id: string
  path: string
  libraryId: string
  podcast: PodcastRow
}

function loadPodcastItem(ctx: Ctx, itemId: string): PodcastItem | null {
  const row = ctx.db.prepare("SELECT * FROM libraryItems WHERE id = ? AND mediaType = 'podcast'").get(itemId) as LibraryItemRow | undefined
  if (!row) return null
  const podcast = ctx.db.prepare('SELECT * FROM podcasts WHERE id = ?').get(row.mediaId) as PodcastRow | undefined
  if (!podcast) return null
  return { id: row.id, path: row.path ?? '', libraryId: row.libraryId ?? '', podcast }
}

/** One episode download: queued, running or done. */
export class EpisodeDownload {
  readonly id = randomUUID()
  readonly url: string
  isFinished = false
  failed = false
  appendRandomId = false
  targetFilename: string
  // Upstream never sets startedAt.
  startedAt: number | null = null
  readonly createdAt = Date.now()
  finishedAt: number | null = null

  constructor(
    readonly rssPodcastEpisode: RssEpisode,
    readonly item: PodcastItem,
    readonly isAutoDownload: boolean,
    readonly libraryId: string
  ) {
    const url = rssPodcastEpisode.enclosure.url
    let decoded = url
    try {
      decoded = decodeURIComponent(url)
    } catch {
      /* a lone % : encode as upstream would fail to; leave as is */
    }
    this.url = decoded !== url ? url : encodeURI(url)
    this.targetFilename = this.sanitizedFilename(rssPodcastEpisode.title || '')
  }

  toJSONForClient() {
    const ep = this.rssPodcastEpisode
    return {
      id: this.id,
      episodeDisplayTitle: ep?.title ?? null,
      url: this.url,
      libraryItemId: this.item.id,
      libraryId: this.libraryId || null,
      isFinished: this.isFinished,
      failed: this.failed,
      appendRandomId: this.appendRandomId,
      startedAt: this.startedAt,
      createdAt: this.createdAt,
      finishedAt: this.finishedAt,
      podcastTitle: this.item.podcast.title ?? null,
      podcastExplicit: !!this.item.podcast.explicit,
      season: ep?.season ?? null,
      episode: ep?.episode ?? null,
      episodeType: ep?.episodeType ?? 'full',
      publishedAt: ep?.publishedAt ?? null,
      guid: ep?.guid ?? null
    }
  }

  get fileExtension() {
    const ext = path.extname(this.url.split('?')[0]!).substring(1).toLowerCase()
    return globals.SupportedAudioTypes.includes(ext) ? ext : 'mp3'
  }
  get targetPath() {
    return fileUtils.filePathToPOSIX(path.join(this.item.path, this.targetFilename))
  }
  get pubYear() {
    return this.rssPodcastEpisode.publishedAt ? new Date(this.rssPodcastEpisode.publishedAt).getFullYear() : null
  }
  private sanitizedFilename(title: string) {
    const appendage = this.appendRandomId ? ` (${this.id})` : ''
    return sanitizeFilename(`${title.trim()}${appendage}.${this.fileExtension}`) || ''
  }
  setAppendRandomId(value: boolean) {
    this.appendRandomId = value
    this.targetFilename = this.sanitizedFilename(this.rssPodcastEpisode.title || '')
  }
  setFinished(success: boolean) {
    this.finishedAt = Date.now()
    this.isFinished = true
    this.failed = !success
  }
}

/** Fields of POST /api/podcasts (and an OPML import) that make the podcast row. */
export interface PodcastPayload {
  metadata: Record<string, any>
  autoDownloadEpisodes?: unknown
  autoDownloadSchedule?: unknown
  tags?: unknown
}

export class PodcastManager {
  downloadQueue: EpisodeDownload[] = []
  currentDownload: EpisodeDownload | null = null
  private failedCheckMap: Record<string, number> = {}
  readonly crons: PodcastCrons

  constructor(private readonly ctx: Ctx) {
    this.crons = new PodcastCrons(ctx, this)
  }

  getEpisodeDownloadsInQueue(itemId: string) {
    return this.downloadQueue.filter((d) => d.item.id === itemId)
  }

  clearDownloadQueue(itemId: string | null = null) {
    if (!this.downloadQueue.length) return
    if (!itemId) {
      this.ctx.log.info(`[PodcastManager] Clearing all downloads in queue (${this.downloadQueue.length})`)
      this.downloadQueue = []
    } else {
      this.ctx.log.info(`[PodcastManager] Clearing downloads in queue for item "${itemId}" (${this.getEpisodeDownloadsInQueue(itemId).length})`)
      this.downloadQueue = this.downloadQueue.filter((d) => d.item.id !== itemId)
      this.ctx.sockets.emitter('episode_download_queue_cleared', itemId)
    }
  }

  getDownloadQueueDetails(libraryId: string | null = null) {
    let current = this.currentDownload
    if (libraryId && current?.libraryId !== libraryId) current = null
    return {
      currentDownload: current?.toJSONForClient(),
      queue: this.downloadQueue.filter((d) => !libraryId || d.libraryId === libraryId).map((d) => d.toJSONForClient())
    }
  }

  /** Queues downloads; they run one at a time in the background. */
  downloadPodcastEpisodes(itemId: string, episodes: RssEpisode[], isAutoDownload = false) {
    const item = loadPodcastItem(this.ctx, itemId)
    if (!item) return
    for (const ep of episodes) {
      if (!ep?.enclosure?.url || typeof ep.enclosure.url !== 'string') {
        this.ctx.log.error('[PodcastManager] Episode to download has no enclosure url')
        continue
      }
      void this.startPodcastEpisodeDownload(new EpisodeDownload(ep, item, isAutoDownload, item.libraryId))
    }
  }

  private async startPodcastEpisodeDownload(dl: EpisodeDownload): Promise<void> {
    const { ctx } = this
    if (this.currentDownload) {
      // The same URL may be downloaded into different podcasts (e.g. the same feed in two libraries), not twice into one.
      if (this.downloadQueue.some((d) => d.url === dl.url && d.item.id === dl.item.id)) {
        ctx.log.warn(`[PodcastManager] Episode already in queue: "${this.currentDownload.rssPodcastEpisode.title}"`)
        return
      } else if (this.currentDownload.url === dl.url && this.currentDownload.item.id === dl.item.id) {
        ctx.log.warn(`[PodcastManager] Episode download already in progress for "${dl.rssPodcastEpisode.title}"`)
        return
      }
      this.downloadQueue.push(dl)
      ctx.sockets.emitter('episode_download_queued', dl.toJSONForClient())
      return
    }

    const task = ctx.tasks.createAndAddTask(
      'download-podcast-episode',
      { text: 'Downloading episode', key: 'MessageDownloadingEpisode' },
      { text: `Downloading episode "${dl.rssPodcastEpisode.title}".`, key: 'MessageTaskDownloadingEpisodeDescription', subs: [dl.rssPodcastEpisode.title] },
      false,
      { libraryId: dl.libraryId, libraryItemId: dl.item.id }
    )
    ctx.sockets.emitter('episode_download_started', dl.toJSONForClient())
    this.currentDownload = dl

    // Every episode titled the same (e.g. a daily show): "Title (<download id>).mp3".
    if (fs.existsSync(dl.targetPath)) dl.setAppendRandomId(true)

    ctx.watcher.addIgnoreDir(dl.item.path)
    ctx.watcher.ignoreFilePathsDownloading.add(dl.targetPath)
    if (!fs.existsSync(dl.item.path)) {
      ctx.log.warn(`[PodcastManager] Podcast episode download: Podcast folder no longer exists at "${dl.item.path}" - Creating it`)
      fs.mkdirSync(dl.item.path, { recursive: true })
    }

    let success = false
    try {
      const response = await this.downloadAndTag(dl)
      success = response.success
      if (success) {
        success = await this.scanAddPodcastEpisodeAudioFile(dl)
        if (!success) {
          ctx.log.error('[PodcastManager] Failed to scan and add podcast episode audio file - removing file')
          fs.rmSync(dl.targetPath, { force: true })
        }
      }
      // ffmpeg or ffprobe failed (a wrong extension, or no audio stream ffmpeg can copy): retry without tagging.
      if (!success && !response.isRequestError) {
        ctx.log.info('[PodcastManager] Retrying episode download without tagging')
        success = await downloadFile(dl.url, dl.targetPath, { timeoutMs: podcastDownloadTimeout() })
          .then(() => true)
          .catch((err) => {
            ctx.log.error({ err }, '[PodcastManager] Podcast Episode download failed')
            return false
          })
        if (success) {
          success = await this.scanAddPodcastEpisodeAudioFile(dl)
          if (!success) {
            ctx.log.error('[PodcastManager] Failed to scan and add podcast episode audio file - removing file')
            fs.rmSync(dl.targetPath, { force: true })
          }
        }
      }
    } catch (err) {
      ctx.log.error({ err }, '[PodcastManager] Podcast Episode download failed')
      success = false
    }

    if (success) {
      ctx.log.info(`[PodcastManager] Successfully downloaded podcast episode "${dl.rssPodcastEpisode.title}"`)
      dl.setFinished(true)
      task.setFinished()
    } else {
      task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
      dl.setFinished(false)
    }
    ctx.tasks.taskFinished(task)
    ctx.sockets.emitter('episode_download_finished', dl.toJSONForClient())
    ctx.watcher.removeIgnoreDir(dl.item.path)
    ctx.watcher.ignoreFilePathsDownloading.delete(dl.targetPath)
    this.currentDownload = null
    const next = this.downloadQueue.shift()
    if (next) void this.startPodcastEpisodeDownload(next)
  }

  /** Streams the enclosure through ffmpeg, copying the audio and writing the podcast's and episode's tags. */
  private async downloadAndTag(dl: EpisodeDownload): Promise<{ success: boolean; isRequestError?: boolean }> {
    const { ctx } = this
    // Some hosts need the iTMS user agent, some refuse it.
    const userAgents = ['audiobookshelf (+https://audiobookshelf.org; like iTMS)', 'audiobookshelf (+https://audiobookshelf.org)']
    let response: Awaited<ReturnType<typeof openUrl>> | null = null
    for (const ua of userAgents) {
      try {
        response = await openUrl(dl.url, { headers: { Accept: '*/*', 'User-Agent': ua }, timeoutMs: podcastDownloadTimeout() })
        break
      } catch (err) {
        ctx.log.warn(`[ffmpegHelpers] Failed to download podcast episode with User-Agent "${ua}" for url "${dl.url}" ${(err as Error).message}`)
      }
    }
    if (!response) return { success: false, isRequestError: true }

    const podcast = dl.item.podcast
    const ep = dl.rssPodcastEpisode
    const genres = parseJson<string[]>(podcast.genres, [])
    const taggings: Record<string, unknown> = {
      album: podcast.title,
      'album-sort': podcast.title,
      artist: podcast.author,
      'artist-sort': podcast.author,
      comment: ep.description,
      subtitle: ep.subtitle,
      disc: ep.season,
      genre: genres.length ? genres.join(';') : null,
      language: podcast.language,
      MVNM: podcast.title,
      MVIN: ep.episode,
      track: ep.episode,
      'series-part': ep.episode,
      title: ep.title,
      'title-sort': ep.title,
      year: dl.pubYear,
      date: ep.pubDate,
      releasedate: ep.pubDate,
      'itunes-id': podcast.itunesId,
      'podcast-type': podcast.podcastType,
      'episode-type': ep.episodeType
    }
    // fluent-ffmpeg's order: input, -y, then the output options.
    const args = ['-i', 'pipe:0', '-y', '-loglevel', 'debug', '-c:a', 'copy', '-map', '0:a', '-metadata', 'podcast=1']
    for (const tag in taggings) {
      let value = taggings[tag]
      if (!value) continue
      if (typeof value === 'string' && value.length > 10000) {
        ctx.log.warn(`[ffmpegHelpers] Episode download tag "${tag}" is too long (${value.length} characters) - trimming it down`)
        value = value.slice(0, 10000)
      }
      args.push('-metadata', `${tag}=${value}`)
    }
    args.push(dl.targetPath)

    const bin = ctx.config.ffmpegPath
    const viaNode = /\.m?js$/i.test(bin)
    return new Promise((resolve) => {
      const proc = spawn(viaNode ? process.execPath : bin, viaNode ? [bin, ...args] : args, { stdio: ['pipe', 'ignore', 'pipe'] })
      const stderr: string[] = []
      proc.stderr.on('data', (d) => {
        stderr.push(String(d))
        if (stderr.length > 2000) stderr.splice(0, 1000)
      })
      proc.stdin.on('error', () => {}) // ffmpeg may exit before reading everything
      response!.on('error', () => proc.stdin.destroy())
      response!.pipe(proc.stdin)
      proc.on('error', (err) => {
        ctx.log.error(`[FfmpegHelpers] downloadPodcastEpisode: Error ${err}`)
        resolve({ success: false })
      })
      proc.on('close', (code) => {
        response!.destroy()
        if (code !== 0) {
          ctx.log.error(`[FfmpegHelpers] downloadPodcastEpisode: Error ffmpeg exited with code ${code}`)
          ctx.log.error(`Full stderr dump for episode url "${dl.url}": ${stderr.join('').split('\n').slice(-40).join('\n')}`)
        }
        resolve({ success: code === 0 })
      })
    })
  }

  /** Probes the downloaded file and adds the episode; an auto-download beyond maxEpisodesToKeep removes the oldest. */
  private async scanAddPodcastEpisodeAudioFile(dl: EpisodeDownload): Promise<boolean> {
    const { ctx } = this
    const { db } = ctx
    const libraryFile = new LibraryFile()
    await libraryFile.setDataFromPath(dl.targetPath, dl.targetFilename)
    const probe = await prober.probe(libraryFile.metadata.path)
    if (probe.error) {
      ctx.log.error(`[PodcastManager] Podcast Episode downloaded but failed to probe "${libraryFile.metadata.path}" ${probe.error}`)
      return false
    }
    const audioFile = new AudioFile()
    audioFile.setDataFromProbe(libraryFile, probe)
    audioFile.index = 1

    const itemRow = db.prepare('SELECT * FROM libraryItems WHERE id = ?').get(dl.item.id) as LibraryItemRow | undefined
    const podcast = itemRow && (db.prepare('SELECT * FROM podcasts WHERE id = ?').get(itemRow.mediaId) as PodcastRow | undefined)
    if (!itemRow || !podcast) {
      ctx.log.error(`[PodcastManager] Podcast Episode finished but library item was not found ${dl.item.id}`)
      return false
    }

    const ep = dl.rssPodcastEpisode
    const audioJson = audioFile.toJSON()
    const chapters = audioJson.chapters?.length ? audioJson.chapters.map((ch: object) => ({ ...ch })) : ep.chapters?.length ? ep.chapters.map((ch) => ({ ...ch })) : []
    const episodeId = randomUUID()
    const now = toDbDate()
    db.prepare(
      `INSERT INTO podcastEpisodes (id, "index", season, episode, episodeType, title, subtitle, description, pubDate, enclosureURL, enclosureSize,
        enclosureType, publishedAt, audioFile, chapters, extraData, createdAt, updatedAt, podcastId)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      episodeId,
      ep.season ?? null,
      ep.episode ?? null,
      ep.episodeType ?? null,
      ep.title ?? null,
      ep.subtitle ?? null,
      ep.description ?? null,
      ep.pubDate ?? null,
      ep.enclosure?.url || null,
      ep.enclosure?.length || null,
      ep.enclosure?.type || null,
      typeof ep.publishedAt === 'number' ? toDbDate(ep.publishedAt) : null,
      JSON.stringify(audioJson),
      JSON.stringify(chapters),
      JSON.stringify(ep.guid ? { guid: ep.guid } : {}),
      now,
      now,
      podcast.id
    )

    let libraryFiles = parseJson<any[]>(itemRow.libraryFiles, [])
    libraryFiles.push(libraryFile.toJSON())
    let episodes = db.prepare('SELECT * FROM podcastEpisodes WHERE podcastId = ?').all(podcast.id) as EpisodeRow[]

    if (dl.isAutoDownload) {
      const withPubDate = episodes.filter((e) => !!e.publishedAt).length
      if (podcast.maxEpisodesToKeep && withPubDate > podcast.maxEpisodesToKeep) {
        ctx.log.info(`[PodcastManager] # of episodes (${withPubDate}) exceeds max episodes to keep (${podcast.maxEpisodesToKeep})`)
        const toRemove = this.removeOldestEpisodeFile(episodes, episodeId)
        if (toRemove) {
          removeMediaItemsFromPlaylists(ctx, [toRemove.id])
          db.prepare('DELETE FROM mediaProgresses WHERE mediaItemId = ?').run(toRemove.id)
          db.prepare('DELETE FROM podcastEpisodes WHERE id = ?').run(toRemove.id)
          episodes = episodes.filter((e) => e.id !== toRemove.id)
          const ino = parseJson<{ ino?: string } | null>(toRemove.audioFile, null)?.ino
          libraryFiles = libraryFiles.filter((lf) => lf.ino !== ino)
        }
      }
    }

    // Recalculated in full: podcasts from v2.20.0 and below can have a wrong size.
    const size = libraryFiles.reduce((n, lf) => n + (lf.metadata?.size && !isNaN(lf.metadata.size) ? Number(lf.metadata.size) : 0), 0)
    db.prepare('UPDATE libraryItems SET libraryFiles = ?, size = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(libraryFiles), size, toDbDate(), itemRow.id)
    if (podcast.numEpisodes !== episodes.length) db.prepare('UPDATE podcasts SET numEpisodes = ?, updatedAt = ? WHERE id = ?').run(episodes.length, toDbDate(), podcast.id)

    emitItem(ctx, 'item_updated', itemRow.id)
    const item = loadItem(db, itemRow.id)!
    const episodeRow = db.prepare('SELECT * FROM podcastEpisodes WHERE id = ?').get(episodeId) as EpisodeRow
    ctx.sockets.emitter('episode_added', {
      ...episodeToOldJSONExpanded(episodeRow, itemRow.id),
      libraryItem: itemToOldJSONExpanded(item, { sortingPrefixes: ctx.settings().sortingPrefixes })
    })
    // Notifications only for auto-downloaded episodes.
    if (dl.isAutoDownload) ctx.notifications.onPodcastEpisodeDownloaded(itemRow, { ...podcast, tags: parseJson(podcast.tags, []), genres: parseJson(podcast.genres, []) }, episodeRow)
    return true
  }

  /** The episode with the oldest publishedAt (not the one just downloaded), with its file deleted. */
  private removeOldestEpisodeFile(episodes: EpisodeRow[], justDownloadedId: string): EpisodeRow | null {
    let oldest: EpisodeRow | null = null
    let smallest = 0
    for (const ep of episodes) {
      const at = dbDateMs(ep.publishedAt)
      if (ep.id === justDownloadedId || !at) continue
      if (!smallest || at < smallest) {
        smallest = at
        oldest = ep
      }
    }
    const audio = oldest && parseJson<{ metadata?: { path?: string } } | null>(oldest.audioFile, null)
    if (!oldest || !audio?.metadata?.path) return null
    this.ctx.log.info(`[PodcastManager] Deleting oldest episode "${oldest.title}"`)
    try {
      fs.rmSync(audio.metadata.path)
      return oldest
    } catch {
      this.ctx.log.warn(`[PodcastManager] Failed to remove oldest episode "${oldest.title}"`)
      return null
    }
  }

  /** New episodes in the feed: published after `after` and not already in the podcast (by guid or URL). */
  async checkPodcastForNewEpisodes(itemId: string, after: number, maxNewEpisodes = 3): Promise<RssEpisode[] | null> {
    const item = loadPodcastItem(this.ctx, itemId)
    if (!item) return null
    const feedUrl = item.podcast.feedURL
    if (!feedUrl) {
      this.ctx.log.error(`[PodcastManager] checkPodcastForNewEpisodes no feed url for ${item.podcast.title} (ID: ${itemId})`)
      return null
    }
    const feed = await podcastUtils.getPodcastFeed(feedUrl).catch(() => null)
    if (!feed?.episodes) {
      this.ctx.log.error(`[PodcastManager] checkPodcastForNewEpisodes invalid feed payload for ${item.podcast.title} (ID: ${itemId})`)
      return null
    }
    const existing = this.ctx.db.prepare('SELECT enclosureURL, extraData FROM podcastEpisodes WHERE podcastId = ?').all(item.podcast.id) as { enclosureURL: string | null; extraData: string | null }[]
    const has = (ep: RssEpisode) =>
      existing.some((e) => {
        const guid = parseJson<{ guid?: string }>(e.extraData, {}).guid
        return (!!guid && guid === ep.guid) || (!!e.enclosureURL && e.enclosureURL === ep.enclosure.url)
      })
    let found = feed.episodes.filter((ep) => (ep.publishedAt ?? 0) > after && !has(ep))
    if (maxNewEpisodes > 0) found = found.slice(0, maxNewEpisodes)
    return found
  }

  private touchEpisodeCheck(itemId: string, podcastId: string, extra: Record<string, unknown> = {}) {
    const now = toDbDate()
    const keys = Object.keys(extra)
    this.ctx.db
      .prepare(`UPDATE podcasts SET lastEpisodeCheck = ?, ${keys.map((k) => `${k} = ?, `).join('')}updatedAt = ? WHERE id = ?`)
      .run(now, ...Object.values(extra), now, podcastId)
    this.ctx.db.prepare('UPDATE libraryItems SET updatedAt = ? WHERE id = ?').run(now, itemId)
    emitItem(this.ctx, 'item_updated', itemId)
  }

  /** GET /api/podcasts/:id/checknew: episodes since the last check, downloaded straight away. */
  async checkAndDownloadNewEpisodes(itemId: string, maxEpisodesToDownload: number) {
    const item = loadPodcastItem(this.ctx, itemId)
    if (!item) return []
    const last = dbDateMs(item.podcast.lastEpisodeCheck) || 0
    this.ctx.log.info(`[PodcastManager] checkAndDownloadNewEpisodes for "${item.podcast.title}" - Last episode check: ${last > 0 ? new Date(last).toISOString() : 'Never'}`)
    const found = await this.checkPodcastForNewEpisodes(itemId, last, maxEpisodesToDownload)
    if (found?.length) {
      this.ctx.log.info(`[PodcastManager] Found ${found.length} new episodes for podcast "${item.podcast.title}" - starting download`)
      this.downloadPodcastEpisodes(itemId, found, false)
    } else {
      this.ctx.log.info(`[PodcastManager] No new episodes found for podcast "${item.podcast.title}"`)
    }
    this.touchEpisodeCheck(itemId, item.podcast.id)
    return found || []
  }

  /** The scheduled check. Returns false once auto-download has been turned off after too many failed checks. */
  async runEpisodeCheck(itemId: string): Promise<boolean> {
    const item = loadPodcastItem(this.ctx, itemId)
    if (!item) return false
    const last = dbDateMs(item.podcast.lastEpisodeCheck) || 0
    const latest = (this.ctx.db.prepare('SELECT publishedAt FROM podcastEpisodes WHERE podcastId = ?').pluck().all(item.podcast.id) as (string | null)[]).reduce(
      (max, p) => Math.max(max, dbDateMs(p) || 0),
      0
    )
    // The newest episode's date, or (for a podcast with none) the last check, which is set when it is added.
    const found = await this.checkPodcastForNewEpisodes(itemId, latest || last, item.podcast.maxNewEpisodesToDownload ?? 3)
    let autoDownload = !!item.podcast.autoDownloadEpisodes
    if (!found) {
      const fails = (this.failedCheckMap[itemId] = (this.failedCheckMap[itemId] ?? 0) + 1)
      const max = maxFailedEpisodeChecks()
      if (max !== 0 && fails >= max) {
        this.ctx.log.error(`[PodcastManager] runEpisodeCheck ${fails} failed attempts at checking episodes for "${item.podcast.title}" - disabling auto download`)
        autoDownload = false
        delete this.failedCheckMap[itemId]
        this.ctx.notifications.onRSSFeedDisabled(item.podcast.feedURL, fails, item.podcast.title)
      } else {
        this.ctx.log.warn(`[PodcastManager] runEpisodeCheck ${fails} failed attempts at checking episodes for "${item.podcast.title}"`)
        this.ctx.notifications.onRSSFeedFailed(item.podcast.feedURL, fails, item.podcast.title)
      }
    } else {
      delete this.failedCheckMap[itemId]
      if (found.length) {
        this.ctx.log.info(`[PodcastManager] Found ${found.length} new episodes for podcast "${item.podcast.title}" - starting download`)
        this.downloadPodcastEpisodes(itemId, found, true)
      }
    }
    this.touchEpisodeCheck(itemId, item.podcast.id, autoDownload !== !!item.podcast.autoDownloadEpisodes ? { autoDownloadEpisodes: autoDownload ? 1 : 0 } : {})
    return autoDownload
  }

  /** Makes a podcast item in an existing folder (POST /api/podcasts and OPML imports). Returns its id. */
  async createPodcastItem(payload: PodcastPayload, podcastPath: string, relPath: string, folder: { id: string; libraryId: string }): Promise<string> {
    const { ctx } = this
    const { db } = ctx
    const m = payload.metadata
    for (const key of ['title', 'author', 'releaseDate', 'feedUrl', 'imageUrl', 'description', 'itunesPageUrl', 'itunesId', 'itunesArtistId', 'language', 'type']) {
      if (typeof m[key] === 'number') m[key] = String(m[key])
    }
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    const stringList = (v: unknown) => (Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length) ? (v as string[]) : [])
    const title = str(m.title)
    const rawDescription = str(m.description)
    const stats = fileTimestampsWithIno(podcastPath)
    const podcastId = randomUUID()
    const itemId = randomUUID()
    const now = toDbDate()
    db.transaction(() => {
      db.prepare(
        `INSERT INTO podcasts (id, title, titleIgnorePrefix, author, releaseDate, feedURL, imageURL, description, itunesPageURL, itunesId,
          itunesArtistId, language, podcastType, explicit, autoDownloadEpisodes, autoDownloadSchedule, lastEpisodeCheck, maxEpisodesToKeep,
          maxNewEpisodesToDownload, coverPath, tags, genres, numEpisodes, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 3, NULL, ?, ?, NULL, ?, ?)`
      ).run(
        podcastId,
        title,
        getTitlePrefixAtEnd(title, ctx.settings().sortingPrefixes) ?? null,
        str(m.author),
        str(m.releaseDate),
        str(m.feedUrl),
        str(m.imageUrl),
        rawDescription ? sanitizeHtml(rawDescription) : null,
        str(m.itunesPageUrl),
        str(m.itunesId),
        str(m.itunesArtistId),
        str(m.language),
        str(m.type),
        m.explicit ? 1 : 0,
        payload.autoDownloadEpisodes ? 1 : 0,
        str(payload.autoDownloadSchedule) || ctx.settings().podcastEpisodeSchedule,
        now,
        JSON.stringify(stringList(payload.tags)),
        JSON.stringify(stringList(m.genres)),
        now,
        now
      )
      db.prepare(
        `INSERT INTO libraryItems (id, ino, path, relPath, mediaId, mediaType, isFile, isMissing, isInvalid, mtime, ctime, birthtime, size,
          lastScan, lastScanVersion, libraryFiles, extraData, title, titleIgnorePrefix, authorNamesFirstLast, authorNamesLastFirst,
          createdAt, updatedAt, libraryId, libraryFolderId)
         VALUES (?, ?, ?, ?, ?, 'podcast', 0, 0, 0, ?, ?, ?, 0, NULL, NULL, '[]', '{}', ?, ?, NULL, NULL, ?, ?, ?, ?)`
      ).run(
        itemId,
        stats?.ino ?? null,
        podcastPath,
        relPath,
        podcastId,
        toDbDate(stats?.mtimeMs || 0),
        toDbDate(stats?.ctimeMs || 0),
        toDbDate(stats?.birthtimeMs || 0),
        title,
        getTitlePrefixAtEnd(title, ctx.settings().sortingPrefixes) ?? null,
        now,
        now,
        folder.libraryId,
        folder.id
      )
    })()

    // The cover always goes in the podcast's folder.
    const imageUrl = m.imageUrl
    if (typeof imageUrl === 'string' && imageUrl.startsWith('http')) {
      const row = db.prepare('SELECT * FROM libraryItems WHERE id = ?').get(itemId) as LibraryItemRow
      const result = await downloadCoverFromUrl(ctx, imageUrl, row, true)
      if ('error' in result) {
        ctx.log.error(`[PodcastController] Download cover error from "${imageUrl}": ${result.error}`)
      } else {
        const s = fileTimestampsWithIno(result.cover)
        if (s) {
          // Built by hand upstream: no isSupplementary, and the extension without its dot.
          const lf = {
            ino: s.ino,
            fileType: 'image',
            addedAt: Date.now(),
            updatedAt: Date.now(),
            metadata: {
              filename: path.basename(result.cover),
              ext: path.extname(result.cover).slice(1),
              path: result.cover,
              relPath: path.basename(result.cover),
              size: s.size,
              mtimeMs: s.mtimeMs || 0,
              ctimeMs: s.ctimeMs || 0,
              birthtimeMs: s.birthtimeMs || 0
            }
          }
          db.prepare('UPDATE libraryItems SET libraryFiles = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify([lf]), toDbDate(), itemId)
          db.prepare('UPDATE podcasts SET coverPath = ?, updatedAt = ? WHERE id = ?').run(result.cover, toDbDate(), podcastId)
        }
      }
    }
    emitItem(ctx, 'item_added', itemId)
    return itemId
  }

  /** POST /api/podcasts/opml/create: one podcast per feed, each failure reported as its own failed task. */
  async createPodcastsFromFeedUrls(feedUrls: string[], folder: { id: string; path: string; libraryId: string }, autoDownloadEpisodes: boolean) {
    const { ctx } = this
    const task = ctx.tasks.createAndAddTask(
      'opml-import',
      { text: 'OPML import', key: 'MessageTaskOpmlImport' },
      { text: `Creating podcasts from ${feedUrls.length} RSS feeds`, key: 'MessageTaskOpmlImportDescription', subs: [feedUrls.length] },
      true
    )
    const failed = (description: TaskString, error: string, key: string) =>
      ctx.tasks.createAndEmitFailedTask('opml-import-feed', { text: 'OPML import feed', key: 'MessageTaskOpmlImportFeed' }, description, { text: error, key })
    let added = 0
    for (const feedUrl of feedUrls) {
      const feed = await podcastUtils.getPodcastFeed(feedUrl).catch(() => null)
      if (!feed?.episodes) {
        failed({ text: `Importing RSS feed "${feedUrl}"`, key: 'MessageTaskOpmlImportFeedDescription', subs: [feedUrl] }, 'Failed to get podcast feed', 'MessageTaskOpmlImportFeedFailed')
        ctx.log.error(`[PodcastManager] createPodcastsFromFeedUrls: Failed to get podcast feed for "${feedUrl}"`)
        continue
      }
      const title = feed.metadata.title ?? ''
      const podcastDescription: TaskString = { text: `Creating podcast "${title}"`, key: 'MessageTaskOpmlImportFeedPodcastDescription', subs: [title] }
      const filename = sanitizeFilename(title) || ''
      const podcastPath = fileUtils.filePathToPOSIX(`${folder.path}/${filename}`)
      if (ctx.db.prepare('SELECT 1 FROM libraryItems WHERE path = ?').get(podcastPath)) {
        ctx.log.error(`[PodcastManager] createPodcastsFromFeedUrls: Podcast already exists at path "${podcastPath}"`)
        failed(podcastDescription, 'Podcast already exists at path', 'MessageTaskOpmlImportFeedPodcastExists')
        continue
      }
      try {
        fs.mkdirSync(podcastPath, { recursive: true })
      } catch {
        failed(podcastDescription, 'Failed to create podcast folder', 'MessageTaskOpmlImportFeedPodcastFailed')
        continue
      }
      let itemId: string
      try {
        itemId = await this.createPodcastItem(
          {
            autoDownloadEpisodes,
            metadata: {
              title: feed.metadata.title,
              author: feed.metadata.author,
              description: feed.metadata.description,
              releaseDate: '',
              genres: [...feed.metadata.categories],
              feedUrl: feed.metadata.feedUrl,
              imageUrl: feed.metadata.image,
              itunesPageUrl: '',
              itunesId: '',
              itunesArtistId: '',
              language: '',
              numEpisodes: feed.numEpisodes
            }
          },
          podcastPath,
          filename,
          folder
        )
      } catch (err) {
        ctx.log.error({ err }, `[PodcastManager] createPodcastsFromFeedUrls: Failed to create podcast library item for "${title}"`)
        failed(podcastDescription, 'Failed to create podcast library item', 'MessageTaskOpmlImportFeedPodcastFailed')
        continue
      }
      if (autoDownloadEpisodes) this.crons.checkUpdate(itemId)
      added++
    }
    task.setFinished({ text: `Added ${added} podcasts`, key: 'MessageTaskOpmlImportFinished', subs: [added] })
    ctx.tasks.taskFinished(task)
    ctx.log.info(`[PodcastManager] createPodcastsFromFeedUrls: Finished OPML import. Created ${added} podcasts out of ${feedUrls.length} RSS feed URLs`)
  }

  close() {
    this.crons.close()
    this.downloadQueue = []
  }
}

const sanitizeHtml = (require('../vendor/abs/htmlSanitizer.cjs') as { sanitize(html: string): string }).sanitize

/** Auto-download schedules: one cron per expression, checking each podcast on it in turn. */
export class PodcastCrons {
  private crons: { expression: string; libraryItemIds: string[]; task: { stop(): void } }[] = []
  private executing = new Set<string>()

  constructor(
    private readonly ctx: Ctx,
    private readonly manager: PodcastManager
  ) {}

  init() {
    const rows = this.ctx.db
      .prepare(
        `SELECT li.id AS itemId, p.autoDownloadSchedule AS expression FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id
         WHERE p.autoDownloadEpisodes = 1 AND p.autoDownloadSchedule IS NOT NULL`
      )
      .all() as { itemId: string; expression: string }[]
    const byExpression = new Map<string, string[]>()
    for (const r of rows) byExpression.set(r.expression, [...(byExpression.get(r.expression) ?? []), r.itemId])
    for (const [expression, ids] of byExpression) this.start(expression, ids)
  }

  private start(expression: string, libraryItemIds: string[]) {
    if (!validCron(expression)) {
      this.ctx.log.error(`[CronManager] Invalid auto download schedule cron expression "${expression}" - not starting podcast episode check cron`)
      return
    }
    this.ctx.log.debug(`[CronManager] Scheduling podcast episode check cron "${expression}" for ${libraryItemIds.length} item(s)`)
    const task = new ScheduledTask(expression, () => {
      if (this.executing.has(expression)) this.ctx.log.warn(`[CronManager] Podcast cron "${expression}" is already executing`)
      else void this.execute(expression)
    })
    this.crons.push({ expression, libraryItemIds, task })
  }

  private async execute(expression: string) {
    const cron = this.crons.find((c) => c.expression === expression)
    if (!cron) return
    this.executing.add(expression)
    try {
      for (const itemId of [...cron.libraryItemIds]) {
        if (!this.ctx.db.prepare("SELECT 1 FROM libraryItems WHERE id = ? AND mediaType = 'podcast'").get(itemId)) {
          this.ctx.log.error(`[CronManager] Library item ${itemId} not found for episode check cron ${expression}`)
          cron.libraryItemIds = cron.libraryItemIds.filter((id) => id !== itemId)
          continue
        }
        const keepGoing = await this.manager.runEpisodeCheck(itemId)
        if (!keepGoing) cron.libraryItemIds = cron.libraryItemIds.filter((id) => id !== itemId)
      }
      if (!cron.libraryItemIds.length) this.remove(cron)
    } finally {
      // Upstream leaves an emptied cron's expression marked as executing; a later cron on it would never run.
      this.executing.delete(expression)
    }
  }

  private remove(cron: (typeof this.crons)[number]) {
    this.ctx.log.info(`[CronManager] Stopping & removing podcast episode cron for ${cron.expression}`)
    cron.task.stop()
    this.crons = this.crons.filter((c) => c !== cron)
  }

  /** After a podcast's auto-download settings change (or it is created): moves it to the right cron. */
  checkUpdate(itemId: string) {
    const existing = this.crons.find((c) => c.libraryItemIds.includes(itemId))
    if (existing) {
      existing.libraryItemIds = existing.libraryItemIds.filter((id) => id !== itemId)
      if (!existing.libraryItemIds.length) this.remove(existing)
    }
    const row = this.ctx.db
      .prepare('SELECT p.autoDownloadEpisodes, p.autoDownloadSchedule FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id WHERE li.id = ?')
      .get(itemId) as { autoDownloadEpisodes: number; autoDownloadSchedule: string | null } | undefined
    if (row?.autoDownloadEpisodes && row.autoDownloadSchedule) {
      const matching = this.crons.find((c) => c.expression === row.autoDownloadSchedule)
      if (matching) matching.libraryItemIds.push(itemId)
      else this.start(row.autoDownloadSchedule, [itemId])
    }
  }

  scheduleFor(itemId: string) {
    return this.crons.find((c) => c.libraryItemIds.includes(itemId))?.expression ?? null
  }

  close() {
    for (const c of this.crons) c.task.stop()
    this.crons = []
  }
}
