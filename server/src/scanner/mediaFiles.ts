// Shelf Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's BookScanner/PodcastScanner.saveMetadataFile, CoverManager.saveEmbeddedCoverArt/
// saveEbookCoverArt and ffmpegHelpers.extractCoverArt (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript; ffmpeg runs directly instead of through fluent-ffmpeg.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import { fileTimestampsWithIno, metadataFileJson, purgeImageCache } from '../models/itemWrites.js'
import { loadItem } from '../models/media.js'
import { LibraryFile, LogLevel, fileUtils, parseEbookMetadata, type EbookScanData } from './abs.js'
import type { ItemRecord } from './scanData.js'
import type { ScanLogger } from './scanLog.js'

/** Runs a configured binary; a .js/.mjs path runs under Node (the contract tests stand in for ffmpeg that way). */
export function spawnTool(bin: string, args: string[]) {
  const viaNode = /\.m?js$/i.test(bin)
  return spawn(viaNode ? process.execPath : bin, viaNode ? [bin, ...args] : args, { stdio: ['ignore', 'ignore', 'pipe'] })
}

/** Saves the first video stream (the embedded cover) of an audio file as an image. */
export function extractCoverArt(ffmpegPath: string, input: string, output: string, log: ScanLogger): Promise<boolean> {
  fs.mkdirSync(path.dirname(output), { recursive: true })
  return new Promise((resolve) => {
    const proc = spawnTool(ffmpegPath, ['-i', input, '-y', '-map', '0:v:0', '-frames:v', '1', output])
    let stderr = ''
    proc.stderr?.on('data', (d) => (stderr += d))
    proc.on('error', (err) => {
      log.addLog(LogLevel.ERROR, `Extract cover failed: ${err.message}`)
      resolve(false)
    })
    proc.on('close', (code) => {
      if (code !== 0) log.addLog(LogLevel.ERROR, `Extract cover failed (ffmpeg exit ${code}): ${stderr.split('\n').slice(-3).join(' ')}`)
      resolve(code === 0)
    })
  })
}

function coverDirFor(ctx: Ctx, itemId: string, itemPath: string | null) {
  if (ctx.settings().storeCoverWithItem && itemPath) return itemPath
  return path.posix.join(fileUtils.filePathToPOSIX(ctx.config.metadataPath), 'items', itemId)
}

/** Extracts embedded cover art from the first audio file that has some. Returns the cover path, or null. */
export async function saveEmbeddedCoverArt(ctx: Ctx, audioFiles: { embeddedCoverArt?: string | null; metadata: { path: string } }[], itemId: string, itemPath: string | null, log: ScanLogger) {
  const withCover = audioFiles.find((af) => af.embeddedCoverArt)
  if (!withCover) return null
  const dir = coverDirFor(ctx, itemId, itemPath)
  fs.mkdirSync(dir, { recursive: true })
  // POSIX separators on Windows too, as every other stored path.
  const coverPath = fileUtils.filePathToPOSIX(path.join(dir, withCover.embeddedCoverArt === 'png' ? 'cover.png' : 'cover.jpg'))
  if (fs.existsSync(coverPath)) {
    log.addLog(LogLevel.WARN, `Extract embedded cover art but cover already exists for "${coverPath}" - bail`)
    return null
  }
  if (!(await extractCoverArt(ctx.config.ffmpegPath, withCover.metadata.path, coverPath, log))) return null
  purgeImageCache(ctx, itemId, 'covers')
  return coverPath
}

/** Extracts the cover image an EPUB or comic book names. Returns the cover path, or null. */
export async function saveEbookCoverArt(ctx: Ctx, data: EbookScanData | null, itemId: string, itemPath: string | null) {
  if (!data?.ebookCoverPath) return null
  const dir = coverDirFor(ctx, itemId, itemPath)
  fs.mkdirSync(dir, { recursive: true })
  let ext = path.extname(data.ebookCoverPath) || '.jpg'
  if (ext === '.jpeg') ext = '.jpg'
  const coverPath = fileUtils.filePathToPOSIX(path.join(dir, `cover${ext}`))
  if (!(await parseEbookMetadata.extractCoverImage(data, coverPath))) return null
  purgeImageCache(ctx, itemId, 'covers')
  return coverPath
}

/**
 * Writes metadata.json for a scanned item from what's now in the database. When metadata is stored with items, it
 * also lists the file among the item's files and refreshes the folder's times and size on `record`, which the
 * caller saves (as upstream's scanners do).
 */
export async function saveScannedMetadataFile(ctx: Ctx, record: ItemRecord, log: ScanLogger) {
  const item = loadItem(ctx.db, record.id)
  if (!item) return null
  const settings = ctx.settings()
  let dir = path.join(ctx.config.metadataPath, 'items', record.id)
  let withItem = settings.storeMetadataWithItem
  if (withItem && (item.media.kind === 'podcast' || !record.isFile)) dir = record.path
  else {
    withItem = false
    fs.mkdirSync(dir, { recursive: true })
  }
  const filePath = path.join(dir, `metadata.${settings.metadataFileFormat}`)
  try {
    fs.writeFileSync(filePath, JSON.stringify(metadataFileJson(item), null, 2))
  } catch (err) {
    log.addLog(LogLevel.ERROR, `Failed to save json file at "${filePath}"`, err)
    return null
  }
  let metadataFile = record.libraryFiles.find((lf) => lf.metadata.path === fileUtils.filePathToPOSIX(filePath))
  if (withItem) {
    if (!metadataFile) {
      const lf = new LibraryFile()
      await lf.setDataFromPath(filePath, 'metadata.json')
      metadataFile = lf.toJSON()
      record.libraryFiles.push(metadataFile)
    } else {
      const stamp = fileTimestampsWithIno(filePath)
      if (stamp) {
        metadataFile.metadata.mtimeMs = stamp.mtimeMs
        metadataFile.metadata.ctimeMs = stamp.ctimeMs
        metadataFile.metadata.size = stamp.size
        metadataFile.ino = stamp.ino
      }
    }
    const dirStamp = fileTimestampsWithIno(record.path)
    if (dirStamp) {
      record.setDate('mtime', dirStamp.mtimeMs)
      record.setDate('ctime', dirStamp.ctimeMs)
      record.set(
        'size',
        record.libraryFiles.reduce((n, lf) => n + (!isNaN(lf.metadata.size) ? Number(lf.metadata.size) : 0), 0)
      )
    }
  }
  log.addLog(LogLevel.DEBUG, `Success saving abmetadata to "${filePath}"`)
  return metadataFile
}
