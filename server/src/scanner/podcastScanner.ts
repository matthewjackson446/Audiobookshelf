// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's scanner/PodcastScanner.js and AbsMetadataFileScanner.scanPodcastMetadataFile
// (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0. Changes: TypeScript and raw SQL.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import type { Db } from '../db/index.js'
import { dbDateMs, parseJson, toDbBool, toDbDate } from '../db/values.js'
import { removeMediaItemsFromPlaylists } from '../models/itemWrites.js'
import type { EpisodeRow, PodcastRow } from '../models/media.js'
import { getTitleParts } from '../util/text.js'
import { sanitizeHtml } from '../vendor/abs.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import { AudioFile, LogLevel, abmetadataGenerator, audioFileScanner, fileUtils, type AudioFileObj } from './abs.js'
import { saveEmbeddedCoverArt, saveScannedMetadataFile } from './mediaFiles.js'
import { ItemRecord, type LibraryItemScanData } from './scanData.js'
import type { ScanLogger } from './scanLog.js'
import type { LibrarySettings } from './bookScanner.js'

interface PodcastMetadata {
  title: string
  titleIgnorePrefix?: string
  author?: string
  releaseDate?: string
  feedURL?: string
  imageURL?: string
  description?: string
  itunesPageURL?: string
  itunesId?: string
  itunesArtistId?: string
  language?: string
  podcastType?: string
  explicit?: boolean
  tags: string[]
  genres: string[]
  coverPath?: string | null
  [k: string]: unknown
}

/** An episode as upstream's model exposes it while scanning (dates as ms, JSON parsed). */
interface EpisodeState {
  id?: string
  title: string | null
  subtitle: string | null
  season: string | null
  episode: string | null
  episodeType: string | null
  pubDate: string | null
  publishedAt: number | null
  description: string | null
  audioFile: any
  chapters: any[]
  [k: string]: unknown
}

const EPISODE_COLUMNS = ['title', 'subtitle', 'season', 'episode', 'episodeType', 'pubDate', 'publishedAt', 'description', 'audioFile', 'chapters'] as const
function episodeColumns(ep: EpisodeState): Record<string, string | number | null> {
  const cols: Record<string, string | number | null> = {}
  for (const k of EPISODE_COLUMNS) {
    const v = ep[k]
    if (k === 'publishedAt') cols[k] = v === null || v === undefined ? null : toDbDate(v as number)
    else if (k === 'audioFile' || k === 'chapters') cols[k] = v === null || v === undefined ? null : JSON.stringify(v)
    else cols[k] = (v as string | null) ?? null
  }
  return cols
}

function insertEpisode(db: Db, podcastId: string, ep: EpisodeState) {
  const id = randomUUID()
  const cols = episodeColumns(ep)
  const now = toDbDate()
  const keys = Object.keys(cols)
  db.prepare(`INSERT INTO podcastEpisodes (id, ${keys.map((k) => `"${k}"`).join(', ')}, createdAt, updatedAt, podcastId) VALUES (?, ${keys.map(() => '?').join(', ')}, ?, ?, ?)`).run(
    id,
    ...keys.map((k) => cols[k]),
    now,
    now,
    podcastId
  )
  return id
}

const PODCAST_SCALARS = ['title', 'titleIgnorePrefix', 'author', 'releaseDate', 'feedURL', 'imageURL', 'description', 'itunesPageURL', 'itunesId', 'itunesArtistId', 'language', 'podcastType', 'coverPath'] as const

export class PodcastScanner {
  constructor(private readonly ctx: Ctx) {}

  async rescanExistingPodcastLibraryItem(existing: ItemRecord, data: LibraryItemScanData, _librarySettings: LibrarySettings, log: ScanLogger) {
    const { db } = this.ctx
    const row = db.prepare('SELECT p.* FROM podcasts p WHERE p.id = ?').get(existing.row.mediaId) as PodcastRow | undefined
    if (!row) return { wasUpdated: false }
    const episodeRows = db.prepare('SELECT * FROM podcastEpisodes WHERE podcastId = ? ORDER BY rowid').all(row.id) as EpisodeRow[]
    let episodes: (EpisodeState & { row?: EpisodeRow })[] = episodeRows.map((r) => ({
      id: r.id,
      row: r,
      title: r.title,
      subtitle: r.subtitle,
      season: r.season,
      episode: r.episode,
      episodeType: r.episodeType,
      pubDate: r.pubDate,
      publishedAt: dbDateMs(r.publishedAt),
      description: r.description,
      audioFile: parseJson(r.audioFile, null),
      chapters: parseJson(r.chapters, [])
    }))
    const newAudioFiles: AudioFileObj[] = []
    let hasEpisodeChanges = false

    if (data.hasAudioFileChanges || data.audioLibraryFiles.length !== episodes.length) {
      const toRemove = episodes.filter((ep) => data.checkAudioFileRemoved(ep.audioFile))
      episodes = episodes.filter((ep) => !toRemove.includes(ep))
      if (toRemove.length) {
        hasEpisodeChanges = true
        const ids = toRemove.map((ep) => ep.id!)
        removeMediaItemsFromPlaylists(this.ctx, ids)
        const ph = ids.map(() => '?').join(', ')
        const removed = db.prepare(`DELETE FROM mediaProgresses WHERE mediaItemId IN (${ph})`).run(...ids).changes
        if (removed) log.addLog(LogLevel.INFO, `Removed ${removed} media progress for episodes`)
        for (const ep of toRemove) {
          db.prepare('DELETE FROM podcastEpisodes WHERE id = ?').run(ep.id)
          log.addLog(LogLevel.INFO, `Podcast episode "${ep.title}" audio file was removed`)
        }
      }

      if (data.audioLibraryFilesModified.length) {
        let scanned = await audioFileScanner.executeMediaFileScans('podcast', data, data.audioLibraryFilesModified.map((lf) => lf.new))
        for (const ep of episodes) {
          let match = scanned.find((saf) => saf.metadata.path === ep.audioFile.metadata.path)
          if (!match) match = scanned.find((saf) => saf.ino === ep.audioFile.ino)
          if (!match) continue
          scanned = scanned.filter((saf) => saf !== match)
          const before = episodeColumns(ep)
          const audioFile = new AudioFile(ep.audioFile)
          audioFile.updateFromScan(match)
          ep.audioFile = audioFile.toJSON()
          audioFileScanner.setPodcastEpisodeMetadataFromAudioMetaTags(ep, log)
          const after = episodeColumns(ep)
          const changed = Object.keys(after).filter((k) => after[k] !== before[k])
          log.addLog(LogLevel.INFO, `Podcast episode "${ep.title}" keys changed [${changed.join(', ')}]`)
          if (changed.length) {
            db.prepare(`UPDATE podcastEpisodes SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => after[k]), toDbDate(), ep.id)
          }
          hasEpisodeChanges = true
        }
        if (scanned.length) newAudioFiles.push(...scanned)
      }

      if (data.audioLibraryFilesAdded.length) {
        newAudioFiles.push(...(await audioFileScanner.executeMediaFileScans('podcast', data, data.audioLibraryFilesAdded)))
      }

      for (const af of newAudioFiles) {
        af.index = 1 // An episode's audio file is always index 1
        const ep: EpisodeState = {
          title: af.metaTags.tagTitle || af.metadata.filenameNoExt,
          subtitle: null,
          season: null,
          episode: null,
          episodeType: null,
          pubDate: null,
          publishedAt: null,
          description: null,
          audioFile: af.toJSON(),
          chapters: af.chapters || []
        }
        audioFileScanner.setPodcastEpisodeMetadataFromAudioMetaTags(ep, log)
        log.addLog(LogLevel.INFO, `New Podcast episode "${ep.title}" added`)
        ep.id = insertEpisode(db, row.id, ep)
        episodes.push(ep)
        hasEpisodeChanges = true
      }
    }

    const media: Record<string, any> = {
      ...Object.fromEntries(PODCAST_SCALARS.map((k) => [k, row[k]])),
      explicit: !!row.explicit,
      numEpisodes: row.numEpisodes,
      tags: parseJson<string[]>(row.tags, []),
      genres: parseJson<string[]>(row.genres, [])
    }
    const original = JSON.stringify(podcastColumns(media))
    let hasMediaChanges = false
    if (episodes.length !== media.numEpisodes) {
      media.numEpisodes = episodes.length
      hasMediaChanges = true
    }
    if (media.coverPath && data.imageLibraryFilesRemoved.some((lf) => lf.metadata.path === media.coverPath)) {
      media.coverPath = null
      hasMediaChanges = true
    }
    if (media.coverPath && data.imageLibraryFilesModified.length) {
      const match = data.imageLibraryFilesModified.find((f) => f.old.metadata.path === media.coverPath)
      if (match && match.new.metadata.path !== media.coverPath) {
        log.addLog(LogLevel.DEBUG, `Updating podcast cover "${media.coverPath}" => "${match.new.metadata.path}" for podcast "${media.title}"`)
        media.coverPath = match.new.metadata.path
        hasMediaChanges = true
      }
    }
    if (!media.coverPath && data.imageLibraryFiles.length) {
      const coverMatch = data.imageLibraryFiles.find((f) => /\/cover\.[^./]*$/.test(f.metadata.path))
      media.coverPath = coverMatch?.metadata.path || data.imageLibraryFiles[0]!.metadata.path
      hasMediaChanges = true
    }

    const podcastMetadata = await this.getPodcastMetadataFromScanData(episodes, data, log, existing.id)
    for (const key in podcastMetadata) {
      const value = podcastMetadata[key]
      if (value === undefined || (Array.isArray(value) && !value.length)) continue
      if (key === 'genres' || key === 'tags') {
        const current: string[] = media[key] || []
        const next = value as string[]
        if (next.some((g) => !current.includes(g)) || current.some((g) => !next.includes(g))) {
          log.addLog(LogLevel.DEBUG, `Updating podcast ${key} "${current.join(',')}" => "${next.join(',')}" for podcast "${podcastMetadata.title}"`)
          media[key] = next
          hasMediaChanges = true
        }
      } else if (value !== media[key]) {
        log.addLog(LogLevel.DEBUG, `Updating podcast ${key} "${media[key]}" => "${value}" for podcast "${podcastMetadata.title}"`)
        media[key] = value
        hasMediaChanges = true
      }
    }

    if (!media.coverPath && episodes.length) {
      const extracted = await saveEmbeddedCoverArt(
        this.ctx,
        episodes.map((ep) => ep.audioFile),
        existing.id,
        existing.path,
        log
      )
      if (extracted) {
        log.addLog(LogLevel.DEBUG, `Updating podcast "${podcastMetadata.title}" extracted embedded cover art from audio file to path "${extracted}"`)
        media.coverPath = extracted
        hasMediaChanges = true
      }
    }

    let libraryItemUpdated = false
    if (hasMediaChanges) {
      const cols = podcastColumns(media)
      const before = JSON.parse(original) as Record<string, unknown>
      const changed = Object.keys(cols).filter((k) => cols[k] !== before[k])
      if (changed.length) {
        db.prepare(`UPDATE podcasts SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => cols[k]), toDbDate(), row.id)
      }
      await saveScannedMetadataFile(this.ctx, existing, log)
      libraryItemUpdated = this.ctx.settings().storeMetadataWithItem
    }
    if (libraryItemUpdated) {
      existing.markFilesChanged()
      existing.save(db)
    }
    return { wasUpdated: hasMediaChanges || libraryItemUpdated || hasEpisodeChanges }
  }

  /** Creates a podcast item from scan data; null when it has no audio files. */
  async scanNewPodcastLibraryItem(data: LibraryItemScanData, _librarySettings: LibrarySettings, log: ScanLogger): Promise<string | null> {
    const { db } = this.ctx
    const scannedAudioFiles = await audioFileScanner.executeMediaFileScans('podcast', data, data.audioLibraryFiles)
    if (!scannedAudioFiles.length) {
      log.addLog(LogLevel.WARN, `Library item at path "${data.relPath}" has no audio files - ignoring`)
      return null
    }
    const episodes: EpisodeState[] = []
    for (const af of scannedAudioFiles) {
      af.index = 1
      const ep: EpisodeState = {
        title: af.metaTags.tagTitle || af.metadata.filenameNoExt,
        subtitle: null,
        season: null,
        episode: null,
        episodeType: null,
        pubDate: null,
        publishedAt: null,
        description: null,
        audioFile: af.toJSON(),
        chapters: af.chapters || []
      }
      audioFileScanner.setPodcastEpisodeMetadataFromAudioMetaTags(ep, log)
      log.addLog(LogLevel.INFO, `New Podcast episode "${ep.title}" found`)
      episodes.push(ep)
    }

    const md = await this.getPodcastMetadataFromScanData(episodes, data, log)
    md.explicit = !!md.explicit
    if (data.imageLibraryFiles.length) {
      const coverMatch = data.imageLibraryFiles.find((f) => /\/cover\.[^./]*$/.test(f.metadata.path))
      md.coverPath = coverMatch?.metadata.path || data.imageLibraryFiles[0]!.metadata.path
    }
    if (!md.podcastType) md.podcastType = 'episodic'

    const item = data.libraryItemObject
    const itemId = randomUUID()
    if (!md.coverPath && scannedAudioFiles.length) {
      md.coverPath = await saveEmbeddedCoverArt(this.ctx, scannedAudioFiles, itemId, item.path, log)
    }

    const podcastId = randomUUID()
    db.transaction(() => {
      const now = toDbDate()
      const cols = podcastColumns(md as Record<string, any>)
      db.prepare(
        `INSERT INTO podcasts (id, ${Object.keys(cols).map((k) => `"${k}"`).join(', ')}, autoDownloadEpisodes, autoDownloadSchedule, lastEpisodeCheck,
          maxEpisodesToKeep, maxNewEpisodesToDownload, numEpisodes, createdAt, updatedAt)
         VALUES (?, ${Object.keys(cols).map(() => '?').join(', ')}, 0, '0 * * * *', ?, 0, 3, ?, ?, ?)`
      ).run(podcastId, ...Object.values(cols), toDbDate(0), episodes.length, now, now)
      for (const ep of episodes) insertEpisode(db, podcastId, ep)
      db.prepare(
        `INSERT INTO libraryItems (id, ino, path, relPath, mediaId, mediaType, isFile, isMissing, isInvalid, mtime, ctime, birthtime, size,
          lastScan, lastScanVersion, libraryFiles, extraData, title, titleIgnorePrefix, authorNamesFirstLast, authorNamesLastFirst,
          createdAt, updatedAt, libraryId, libraryFolderId)
         VALUES (?, ?, ?, ?, ?, 'podcast', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, NULL, NULL, ?, ?, ?, ?)`
      ).run(
        itemId,
        item.ino,
        item.path,
        item.relPath,
        podcastId,
        toDbBool(item.isFile),
        toDbDate(item.mtime),
        toDbDate(item.ctime),
        toDbDate(item.birthtime),
        item.size,
        toDbDate(item.lastScan),
        COMPAT_SERVER_VERSION,
        JSON.stringify(item.libraryFiles),
        md.title ?? null,
        md.titleIgnorePrefix ?? null,
        now,
        now,
        data.libraryId,
        data.libraryFolderId
      )
    })()

    const record = ItemRecord.load(db, itemId)!
    await saveScannedMetadataFile(this.ctx, record, log)
    if (this.ctx.settings().storeMetadataWithItem) {
      record.markFilesChanged()
      record.save(db)
    }
    return itemId
  }

  async getPodcastMetadataFromScanData(episodes: EpisodeState[], data: LibraryItemScanData, log: ScanLogger, existingItemId: string | null = null): Promise<PodcastMetadata> {
    const md: PodcastMetadata = {
      title: data.mediaMetadata.title,
      titleIgnorePrefix: undefined,
      author: undefined,
      releaseDate: undefined,
      feedURL: undefined,
      imageURL: undefined,
      description: undefined,
      itunesPageURL: undefined,
      itunesId: undefined,
      itunesArtistId: undefined,
      language: undefined,
      podcastType: undefined,
      explicit: undefined,
      tags: [],
      genres: []
    }
    if (episodes.length) audioFileScanner.setPodcastMetadataFromAudioMetaTags(episodes[0]!.audioFile, md, log)

    // metadata.json in the item folder, or in /metadata/items/<id>
    const lf = data.metadataJsonLibraryFile
    let text = lf ? await fileUtils.readTextFile(lf.metadata.path) : null
    let filePath = lf?.metadata.path
    if (!text && existingItemId) {
      filePath = path.join(this.ctx.config.metadataPath, 'items', existingItemId, 'metadata.json')
      if (fs.existsSync(filePath)) text = await fileUtils.readTextFile(filePath)
    }
    if (text) {
      log.addLog(LogLevel.INFO, `Found metadata file "${filePath}"`)
      const abs = abmetadataGenerator.parseJson(text, 'podcast') || {}
      for (const key in abs) {
        if (abs[key] === undefined || abs[key] === null) continue
        if (key === 'tags' && !abs.tags?.length) continue
        md[key] = abs[key]
      }
    }

    md.titleIgnorePrefix = getTitleParts(md.title, this.ctx.settings().sortingPrefixes)[0]
    if (typeof md.description === 'string' && md.description) md.description = sanitizeHtml(md.description)
    return md
  }
}

/** The podcasts columns a scan writes, from upstream's model fields (extra keys, such as asin, aren't columns). */
function podcastColumns(m: Record<string, any>): Record<string, string | number | null> {
  const cols: Record<string, string | number | null> = {}
  for (const k of PODCAST_SCALARS) cols[k] = m[k] ?? null
  cols.explicit = toDbBool(m.explicit)
  cols.tags = JSON.stringify(m.tags ?? [])
  cols.genres = JSON.stringify(m.genres ?? [])
  if ('numEpisodes' in m) cols.numEpisodes = m.numEpisodes ?? null
  return cols
}
