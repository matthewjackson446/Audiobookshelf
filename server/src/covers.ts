// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's CoverManager (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: synchronous fs calls and our own image sniffing in place of fs-extra and image-type.
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from './context.js'
import { purgeImageCache } from './models/itemWrites.js'
import type { LibraryItemRow } from './models/media.js'
import { downloadImageFile } from './net/download.js'

export const SUPPORTED_IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp']
const supportedList = SUPPORTED_IMAGE_TYPES.join(',')

export const toPosix = (p: string) => p.replace(/\\/g, '/')

export type CoverResult = { cover: string; updated?: boolean } | { error: string }

/** The image type from a file's first bytes, named as the image-type package names it. */
export function sniffImageType(buf: Buffer): string | null {
  const at = (offset: number, bytes: number[]) => bytes.every((b, i) => buf[offset + i] === b)
  const ascii = (offset: number, s: string) => buf.toString('latin1', offset, offset + s.length) === s
  if (at(0, [0xff, 0xd8, 0xff])) return 'jpg'
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (ascii(0, 'GIF8')) return 'gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp'
  if (ascii(0, 'BM')) return 'bmp'
  if (at(0, [0x49, 0x49, 0x2a, 0x00]) || at(0, [0x4d, 0x4d, 0x00, 0x2a])) return 'tif'
  if (at(0, [0x00, 0x00, 0x01, 0x00])) return 'ico'
  if (ascii(0, '8BPS')) return 'psd'
  if (ascii(4, 'ftyp')) {
    const brand = buf.toString('latin1', 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'avif'
    if (['heic', 'heix', 'mif1', 'msf1', 'hevc', 'hevx'].includes(brand)) return 'heic'
  }
  return null
}

function readHead(file: string, n = 12): Buffer {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    const read = fs.readSync(fd, buf, 0, n, 0)
    return buf.subarray(0, read)
  } finally {
    fs.closeSync(fd)
  }
}

export function checkFileIsValidImage(file: string, removeOnInvalid = false): { ext: string } | { error: string } {
  const ext = sniffImageType(readHead(file))
  const fail = (error: string) => {
    if (removeOnInvalid) fs.rmSync(file, { force: true })
    return { error }
  }
  if (!ext) return fail('Invalid image')
  if (!SUPPORTED_IMAGE_TYPES.includes(ext)) return fail(`Invalid image type ${ext} (Supported: ${supportedList})`)
  return { ext }
}

export function coverDirectory(ctx: Ctx, row: Pick<LibraryItemRow, 'id' | 'isFile' | 'path'>, force = false): string {
  if ((ctx.settings().storeCoverWithItem || force) && !row.isFile && row.path) return row.path
  return path.join(ctx.config.metadataPath, 'items', row.id)
}

/** Removes cover.* images in a folder other than the new one's extension. */
function removeOldCovers(dir: string, newExt: string) {
  let files: string[] = []
  try {
    files = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const f of files) {
    const ext = path.extname(f).toLowerCase()
    if (path.basename(f, path.extname(f)).toLowerCase() === 'cover' && ext !== newExt && ['.jpeg', '.jpg', '.png', '.webp', '.jiff'].includes(ext)) {
      fs.rmSync(path.join(dir, f), { force: true })
    }
  }
}

/** Moves an uploaded file in as the item's cover. */
export function uploadCover(ctx: Ctx, row: LibraryItemRow, tmpFile: string, originalName: string): CoverResult {
  const ext = path.extname(originalName.toLowerCase())
  if (!ext || !SUPPORTED_IMAGE_TYPES.includes(ext.slice(1))) return { error: `Invalid image type ${ext} (Supported: ${supportedList})` }
  const dir = coverDirectory(ctx, row)
  fs.mkdirSync(dir, { recursive: true })
  const dest = path.join(dir, `cover${ext}`)
  try {
    moveFile(tmpFile, dest)
  } catch {
    return { error: 'Failed to move cover into destination' }
  }
  removeOldCovers(dir, ext)
  purgeImageCache(ctx, row.id)
  return { cover: toPosix(dest) }
}

export function moveFile(from: string, to: string) {
  try {
    fs.renameSync(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    fs.copyFileSync(from, to)
    fs.rmSync(from, { force: true })
  }
}

export async function downloadCoverFromUrl(ctx: Ctx, url: string, row: LibraryItemRow, forceItemFolder = false): Promise<CoverResult> {
  try {
    const dir = coverDirectory(ctx, row, forceItemFolder)
    fs.mkdirSync(dir, { recursive: true })
    const temp = path.join(dir, 'cover')
    try {
      await downloadImageFile(url, temp)
    } catch {
      fs.rmSync(temp, { force: true })
      return { error: 'Failed to download image from url' }
    }
    const type = checkFileIsValidImage(temp, true)
    if ('error' in type) return type
    const dest = path.join(dir, `cover.${type.ext}`)
    fs.renameSync(temp, dest)
    removeOldCovers(dir, `.${type.ext}`)
    purgeImageCache(ctx, row.id)
    return { cover: toPosix(dest) }
  } catch {
    return { error: 'Failed to fetch image from url' }
  }
}

/** Upstream's validateCoverPath: the cover must be one of the item's own files; it is copied into the cover folder. */
export function validateCoverPath(ctx: Ctx, coverPath: unknown, row: LibraryItemRow, libraryFiles: { metadata?: { path?: string } }[], currentCover: string | null): CoverResult {
  if (typeof coverPath !== 'string' || !coverPath || coverPath.startsWith('http:') || coverPath.startsWith('https:')) return { error: 'Invalid cover path' }
  coverPath = toPosix(coverPath)
  if (!libraryFiles.some((lf) => lf.metadata?.path != null && toPosix(lf.metadata.path) === coverPath)) return { error: 'Invalid cover path' }
  if (currentCover == coverPath) return { cover: coverPath as string, updated: false }
  if (!fs.existsSync(coverPath as string)) return { error: 'Cover path does not exist' }
  if (!fs.statSync(coverPath as string).isFile()) return { error: 'Cover path is not a file' }
  const type = checkFileIsValidImage(coverPath as string)
  if ('error' in type) return type
  const dir = toPosix(coverDirectory(ctx, row))
  let result = coverPath as string
  if (!result.startsWith(dir)) {
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.posix.join(dir, `cover.${type.ext}`)
    try {
      fs.copyFileSync(result, dest)
    } catch {
      return { error: 'Failed to copy cover to dir' }
    }
    removeOldCovers(dir, `.${type.ext}`)
    result = dest
  }
  purgeImageCache(ctx, row.id)
  return { cover: result, updated: true }
}
