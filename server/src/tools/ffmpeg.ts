// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's ffmpegHelpers (mergeAudioFiles, addCoverAndMetadataToFile, the ffmetadata file) and
// TrackProgressMonitor (https://github.com/advplyr/audiobookshelf), GPL-3.0. Changes: ffmpeg is spawned directly, with
// the arguments fluent-ffmpeg builds, in place of fluent-ffmpeg.
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { bookAuthorName, type LoadedBook } from '../models/media.js'
import { spawnTool } from '../scanner/mediaFiles.js'

/** An ffmpeg run that can be killed; rejects with FFMPEG_CANCELED when it was. */
export interface FfmpegRun {
  promise: Promise<void>
  kill(): void
}

const toSeconds = (mark: string) => {
  const [h, m, s] = mark.split(':').map(Number)
  return (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0)
}

/**
 * Runs ffmpeg. onProgress gets fluent-ffmpeg's progress: the timemark in seconds and, once the first input's duration
 * is known from ffmpeg's banner, a percent of it.
 */
export function runFfmpeg(ffmpegPath: string, args: string[], onProgress?: (p: { seconds: number; percent: number | null }) => void): FfmpegRun {
  const proc = spawnTool(ffmpegPath, ['-y', ...args])
  let killed = false
  const promise = new Promise<void>((resolve, reject) => {
    let stderr = ''
    let duration: number | null = null
    proc.stderr?.on('data', (d: Buffer) => {
      const text = d.toString('utf8')
      stderr = (stderr + text).slice(-20000)
      if (duration === null) {
        const m = /Duration: (\d+:\d\d:\d\d(?:\.\d+)?)/.exec(stderr)
        if (m) duration = toSeconds(m[1]!)
      }
      const marks = [...text.matchAll(/time=\s*(\d+:\d\d:\d\d(?:\.\d+)?)/g)]
      const last = marks.at(-1)
      if (last && onProgress) {
        const seconds = toSeconds(last[1]!)
        onProgress({ seconds, percent: duration ? (seconds / duration) * 100 : null })
      }
    })
    proc.on('error', reject)
    proc.on('close', (code, signal) => {
      if (killed || signal === 'SIGKILL') return reject(new Error('FFMPEG_CANCELED'))
      if (code === 0) return resolve()
      reject(new Error(`ffmpeg exited with code ${code}: ${stderr.split('\n').slice(-6).join('\n')}`))
    })
  })
  return {
    promise,
    kill() {
      killed = true
      proc.kill('SIGKILL')
    }
  }
}

/** Copies over an existing file's content, keeping the file itself (and so its owner and permissions). */
export async function copyToExisting(src: string, dest: string) {
  await pipeline(fs.createReadStream(src), fs.createWriteStream(dest, { flags: 'w' }))
}

export async function isWritable(dir: string) {
  try {
    const probe = path.join(dir, 'accessTest')
    await fs.promises.writeFile(probe, '')
    await fs.promises.rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

/** getFFMetadataObject: the tags written into the files (empty values left out). */
export function ffMetadataObject(media: LoadedBook, audioFilesLength: number): Record<string, string> {
  const b = media.row
  const author = bookAuthorName(media)
  const meta: Record<string, unknown> = {
    title: b.title,
    artist: author,
    album_artist: author,
    album: (b.title || '') + (b.subtitle ? `: ${b.subtitle}` : ''),
    TIT3: b.subtitle, // mp3 only
    genre: media.genres?.join('; '),
    date: b.publishedYear,
    comment: b.description,
    description: b.description,
    composer: (media.narrators || []).join(', '),
    copyright: b.publisher,
    publisher: b.publisher, // mp3 only
    TRACKTOTAL: `${audioFilesLength}`, // mp3 only
    grouping: media.series.map((s) => s.series.name + (s.sequence ? ` #${s.sequence}` : '')).join('; ')
  }
  for (const k of Object.keys(meta)) if (!meta[k]) delete meta[k]
  return meta as Record<string, string>
}

const escapeValue = (v: string) => String(v).replace(/([;=\n\\#])/g, '\\$1')

export function generateFFMetadata(metadata: Record<string, string>, chapters: { start: number; end: number; title?: string }[] | null) {
  let out = ';FFMETADATA1\n'
  for (const key in metadata) if (metadata[key]) out += `${key}=${escapeValue(metadata[key])}\n`
  for (const c of chapters ?? []) {
    out += '\n[CHAPTER]\nTIMEBASE=1/1000\n'
    out += `START=${Math.floor(c.start * 1000)}\nEND=${Math.floor(c.end * 1000)}\n`
    if (c.title) out += `title=${escapeValue(c.title)}\n`
  }
  return out
}

/** Writes the tags and a cover into an audio file, through a temp file beside it. */
export function addCoverAndMetadataToFile(
  ffmpegPath: string,
  o: { audioFilePath: string; coverFilePath: string | null; metadataFilePath: string; track: number | null; mimeType: string | null },
  onProgress?: (percent: number) => void
): FfmpegRun {
  const ext = path.extname(o.audioFilePath)
  const tempFilePath = path.join(path.dirname(o.audioFilePath), `${path.basename(o.audioFilePath, ext)}.tmp${ext}`).replace(/\\/g, '/')
  const args = ['-i', o.audioFilePath, '-i', o.metadataFilePath]
  if (o.coverFilePath) args.push('-i', o.coverFilePath)
  args.push('-map', '0:a', '-map_metadata', '1', '-map_metadata', '0', '-map_chapters', '1', '-c', 'copy')
  if (o.track && !isNaN(o.track)) args.push('-metadata', 'track=' + o.track)
  if (o.mimeType === 'audio/mp4') args.push('-f', 'mp4')
  else if (o.mimeType === 'audio/mpeg') args.push('-id3v2_version', '3')
  if (o.coverFilePath) {
    args.push('-map', '2:v', '-disposition:v:0', 'attached_pic', '-metadata:s:v', 'title=Cover', '-metadata:s:v', 'comment=Cover')
    if (path.extname(o.coverFilePath).toLowerCase() === '.webp') args.push('-c:v', 'mjpeg')
  } else args.push('-map', '0:v?')
  args.push(tempFilePath)
  const run = runFfmpeg(ffmpegPath, args, (p) => p.percent && onProgress?.(p.percent))
  return {
    kill: run.kill,
    promise: run.promise.then(async () => {
      await copyToExisting(tempFilePath, o.audioFilePath)
      await fs.promises.rm(tempFilePath, { force: true })
    })
  }
}

/** One line per track, as upstream's writeConcatFile. */
function concatList(tracks: { metadata: { path: string }; duration: number }[]) {
  return tracks.map((t) => `file '${t.metadata.path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${t.duration}`).join('\n\n')
}

/** Encodes the tracks into one mp4 (AAC by default). */
export function mergeAudioFiles(
  ffmpegPath: string,
  tracks: { metadata: { path: string; ext: string }; duration: number }[],
  duration: number,
  itemCachePath: string,
  outputFilePath: string,
  options: { codec?: string; channels?: string | number; bitrate?: string },
  onProgress?: (percent: number) => void
): FfmpegRun {
  const args: string[] = []
  let concatFilePath: string | null = null
  if (tracks.length > 1) {
    concatFilePath = path.join(itemCachePath, 'files.txt')
    fs.writeFileSync(concatFilePath, concatList(tracks))
    args.push('-safe', '0', '-f', 'concat', '-i', concatFilePath)
  } else {
    if (tracks[0]!.metadata.ext.toLowerCase() === '.m4b') args.push('-f', 'mp4')
    args.push('-i', tracks[0]!.metadata.path)
  }
  args.push('-f', 'mp4', '-map', '0:a', '-acodec', String(options.codec || 'aac'), '-ac', String(options.channels || 2), '-b:a', String(options.bitrate || '128k'), outputFilePath)
  // Percent from the timemark: ffmpeg's own duration is wrong for a concat list.
  const run = runFfmpeg(ffmpegPath, args, (p) => duration && onProgress?.((p.seconds / duration) * 100))
  const cleanup = () => (concatFilePath ? fs.promises.rm(concatFilePath, { force: true }) : Promise.resolve())
  return {
    kill: run.kill,
    promise: run.promise.then(cleanup, async (err) => {
      await cleanup()
      throw err
    })
  }
}

/** Splits a run's overall progress into per-track start, progress and finish callbacks. */
export class TrackProgressMonitor {
  private readonly total: number
  private index = -1
  private cumulative = 0
  private trackPercent = 0
  private trackProgress = 0
  private finished = false

  constructor(
    private readonly durations: number[],
    private readonly started: (i: number) => void,
    private readonly progress: (i: number, inTrack: number, total: number) => void,
    private readonly ended: (i: number) => void
  ) {
    this.total = durations.reduce((t, d) => t + d, 0)
    this.next()
  }

  private outside(p: number) {
    this.trackProgress = p - this.cumulative
    return this.trackProgress >= this.trackPercent
  }

  private next() {
    if (this.index >= 0) this.ended(this.index)
    this.index++
    this.cumulative += this.trackPercent
    if (this.index >= this.durations.length) {
      this.finished = true
      return
    }
    this.trackPercent = (this.durations[this.index]! / this.total) * 100
    this.started(this.index)
  }

  update(p: number) {
    while (this.outside(p) && !this.finished) this.next()
    if (!this.finished) this.progress(this.index, (this.trackProgress / this.trackPercent) * 100, p)
  }

  finish() {
    this.update(101)
  }
}
