// Ported from Audiobookshelf (server/objects/Stream.js, utils/generators/hlsPlaylistGenerator.js,
// utils/ffmpegHelpers.js writeConcatFile), GPL-3.0. Runs ffmpeg directly instead of through fluent-ffmpeg.
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FastifyBaseLogger } from 'fastify'
import type { Track } from '../models/media.js'

export const AudioMimeType: Record<string, string> = {
  MP3: 'audio/mpeg',
  M4B: 'audio/mp4',
  M4A: 'audio/mp4',
  MP4: 'audio/mp4',
  OGG: 'audio/ogg',
  OGA: 'audio/ogg',
  OPUS: 'audio/ogg',
  AAC: 'audio/aac',
  FLAC: 'audio/flac',
  WMA: 'audio/x-ms-wma',
  AIFF: 'audio/x-aiff',
  AIF: 'audio/x-aiff',
  WEBM: 'audio/webm',
  WEBMA: 'audio/webm',
  MKA: 'audio/x-matroska',
  AWB: 'audio/amr-wb',
  CAF: 'audio/x-caf',
  MPEG: 'audio/mpeg',
  MPG: 'audio/mpeg'
}

export function audioMimeTypeFromExt(ext: string): string | null {
  if (!ext) return null
  return AudioMimeType[ext.slice(1).toUpperCase()] ?? null
}

const FORCE_AAC_MIME = ['audio/flac', 'audio/ogg', 'audio/x-ms-wma', 'audio/x-aiff', 'audio/webm', 'audio/amr-wb', 'audio/x-caf']
const FORCE_AAC_CODECS = ['alac', 'ac3', 'eac3', 'opus']

export function hlsPlaylist(segmentName: string, duration: number, segmentLength: number): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-ALLOW-CACHE:NO', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD']
  const numSegments = Math.floor(duration / segmentLength)
  const lastSegment = duration - numSegments * segmentLength
  for (let i = 0; i < numSegments; i++) lines.push('#EXTINF:6,', `${segmentName}-${i}.ts`)
  if (lastSegment > 0) lines.push(`#EXTINF:${lastSegment},`, `${segmentName}-${numSegments}.ts`)
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n')
}

const toPosix = (p: string) => (process.platform !== 'win32' ? p : p.startsWith('\\\\') ? '\\\\' + p.slice(2).replace(/\\/g, '/') : p.replace(/\\/g, '/'))

/** Writes ffmpeg's concat list from the track containing `startTime` on. Returns that track's start time. */
export async function writeConcatFile(tracks: Track[], outputPath: string, startTime = 0): Promise<number | null> {
  let startIndex = 0
  let firstTrackStartTime = 0
  if (startTime > 0) {
    let end = 0
    const starting = tracks.find((t) => {
      end += t.duration
      return startTime < end
    })
    if (starting) {
      firstTrackStartTime = end - starting.duration
      startIndex = starting.index ?? 0
    }
  }
  const lines = tracks
    .filter((t) => (t.index ?? 0) >= startIndex)
    .map((t) => `file '${toPosix(t.metadata.path).replace(/'/g, "'\\''")}'\nduration ${t.duration}`)
  try {
    await fs.writeFile(outputPath, lines.join('\n\n'))
    return firstTrackStartTime
  } catch {
    return null
  }
}

export interface StreamOptions {
  id: string
  streamsPath: string
  userId: string
  ffmpegPath: string
  title: string | null
  duration: number
  tracks: Track[]
  startTime: number
  log: FastifyBaseLogger
  /** Sends a socket event to the stream's user. */
  emit(event: string, data?: unknown): void
  /** The JSON stream_open carries (upstream's Stream.toJSON). */
  describe(stream: Stream): unknown
}

/**
 * An HLS transcode for one playback session: ffmpeg writes 6-second segments into metadata/streams/<session id>,
 * clients fetch them through /hls. Seeking far outside what's been transcoded restarts ffmpeg there.
 */
export class Stream extends EventEmitter {
  readonly id: string
  readonly segmentLength = 6
  readonly maxSeekBackTime = 30
  readonly streamPath: string
  startTime: number
  isResetting = false
  isTranscodeComplete = false
  private isClientInitialized = false
  private ffmpeg: ChildProcess | null = null
  private loop: NodeJS.Timeout | null = null
  private segmentsCreated = new Set<number>()
  private furthestSegmentCreated = 0
  private forceAAC = false
  private closed = false

  constructor(private readonly o: StreamOptions) {
    super()
    this.id = o.id
    this.streamPath = path.join(o.streamsPath, o.id)
    this.startTime = o.startTime
  }

  get clientPlaylistUri() {
    return `/hls/${this.id}/output.m3u8`
  }
  get playlistPath() {
    return path.join(this.streamPath, 'output.m3u8')
  }
  get segmentStartNumber() {
    if (!this.startTime) return 0
    return Math.floor(Math.max(this.startTime - this.maxSeekBackTime, 0) / this.segmentLength)
  }
  get numSegments() {
    let n = Math.floor(this.o.duration / this.segmentLength)
    if (this.o.duration - n * this.segmentLength > 0) n++
    return n
  }
  private get firstTrack() {
    return this.o.tracks[0]
  }
  private get isAACEncodable() {
    return ['mp4', 'm4a', 'm4b'].includes(this.firstTrack?.metadata.ext.slice(1) ?? '')
  }

  /** The single track a transcode session hands the client. */
  audioTrack() {
    return {
      index: 1,
      startOffset: 0,
      duration: this.o.duration,
      title: this.o.title,
      contentUrl: this.clientPlaylistUri,
      mimeType: 'application/vnd.apple.mpegurl',
      codec: null,
      metadata: null
    }
  }

  async generatePlaylist() {
    await fs.mkdir(this.streamPath, { recursive: true })
    await fs.writeFile(this.playlistPath, hlsPlaylist('output', this.o.duration, this.segmentLength))
  }

  /** Returns the time to restart at when a requested segment is far from what's been transcoded, else false. */
  async checkSegmentNumberRequest(segNum: number): Promise<number | false> {
    const segStartTime = segNum * this.segmentLength
    if (this.segmentStartNumber > segNum) {
      await this.reset(segStartTime - this.segmentLength * 5)
      return segStartTime
    }
    if (this.isTranscodeComplete) return false
    if (this.furthestSegmentCreated && segNum - this.furthestSegmentCreated > 10) {
      await this.reset(segStartTime - this.segmentLength * 5)
      return segStartTime
    }
    return false
  }

  private async checkFiles() {
    try {
      for (const file of await fs.readdir(this.streamPath)) {
        if (path.extname(file) === '.ts') this.segmentsCreated.add(Number(path.basename(file, '.ts').split('-')[1]))
      }
      if (!this.segmentsCreated.size) return
      if (this.segmentsCreated.size > 6 && !this.isClientInitialized) {
        this.isClientInitialized = true
        this.o.emit('stream_open', this.o.describe(this))
      }
      const segments = [...this.segmentsCreated].sort((a, b) => a - b)
      const last = segments[segments.length - 1]!
      if (last > this.furthestSegmentCreated) this.furthestSegmentCreated = last
      const chunks: (number | string)[] = []
      let current: number[] = []
      const flush = () => {
        if (current.length === 1) chunks.push(current[0]!)
        else if (current.length) chunks.push(`${current[0]}-${current[current.length - 1]}`)
      }
      for (const seg of segments) {
        if (!current.length || current[current.length - 1]! + 1 === seg) current.push(seg)
        else {
          flush()
          current = [seg]
        }
      }
      flush()
      const percent = ((this.segmentsCreated.size * 100) / this.numSegments).toFixed(2) + '%'
      this.o.emit('stream_progress', { stream: this.id, percent, chunks, numSegments: this.numSegments })
    } catch (err) {
      this.o.log.error({ err }, `[Stream] ${this.id} failed checking files`)
    }
  }

  private startLoop() {
    this.o.emit('stream_progress', { stream: this.id, chunks: [], numSegments: 0, percent: '0%' })
    if (this.loop) clearInterval(this.loop)
    this.loop = setInterval(() => {
      if (!this.isTranscodeComplete) void this.checkFiles()
      else {
        this.o.emit('stream_ready')
        if (this.loop) clearInterval(this.loop)
      }
    }, 2000)
  }

  async start() {
    if (this.closed) return
    this.furthestSegmentCreated = 0
    const adjustedStartTime = Math.max(this.startTime - this.maxSeekBackTime, 0)
    const concatPath = path.join(this.streamPath, 'files.txt')
    const trackStartTime = await writeConcatFile(this.o.tracks, concatPath, adjustedStartTime)
    if (trackStartTime == null) {
      await this.close('Failed to write stream concat file')
      return
    }

    const args = ['-seek_timestamp', '1', '-f', 'concat', '-safe', '0']
    if (adjustedStartTime > 0) {
      // Fractional seconds like 29.49814 cause trouble, so round to 0.1s as upstream.
      args.push('-ss', `${Math.round((adjustedStartTime - trackStartTime) * 10) / 10}s`, '-noaccurate_seek')
    }
    args.push('-i', concatPath, '-y')
    const codec = this.firstTrack?.codec as string | undefined
    const audioCodec = this.forceAAC || FORCE_AAC_MIME.includes(this.firstTrack?.mimeType ?? '') || FORCE_AAC_CODECS.includes(codec ?? '') ? 'aac' : 'copy'
    args.push('-loglevel', process.env.NODE_ENV === 'production' ? 'error' : 'warning', '-map', '0:a', '-c:a', audioCodec)
    const t0 = this.firstTrack as (Track & { bitRate?: number; channels?: number }) | undefined
    if ((codec === 'ac3' || codec === 'eac3') && t0?.bitRate && t0.channels) args.push('-b:a', String(t0.bitRate), '-ac', String(t0.channels))
    args.push(
      '-f', 'hls',
      '-copyts',
      '-avoid_negative_ts', 'make_non_negative',
      '-max_delay', '5000000',
      '-max_muxing_queue_size', '2048',
      '-hls_time', '6',
      '-hls_segment_type', 'mpegts',
      '-start_number', String(this.segmentStartNumber),
      '-hls_playlist_type', 'vod',
      '-hls_list_size', '0',
      '-hls_allow_cache', '0',
      '-hls_segment_filename', path.join(this.streamPath, 'output-%d.ts'),
      path.join(this.streamPath, 'final-output.m3u8')
    )

    this.o.log.info(`[Stream] ${this.id} transcoding from ${adjustedStartTime}s with ${audioCodec}`)
    const proc = spawn(this.o.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    this.ffmpeg = proc
    let stderr = ''
    proc.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000)
    })
    if (this.isResetting) {
      setTimeout(() => {
        this.isResetting = false
        this.startLoop()
      }, this.forceAAC ? 3000 : 500)
    } else this.startLoop()

    proc.on('error', (err) => {
      if (this.ffmpeg === proc) this.ffmpeg = null
      void this.close(err.message)
    })
    proc.on('close', (code, signal) => {
      if (this.ffmpeg === proc) this.ffmpeg = null
      if (signal) {
        if (this.loop) clearInterval(this.loop)
        return
      }
      if (code === 0) {
        if (!this.isClientInitialized) {
          this.isClientInitialized = true
          this.o.emit('stream_open', this.o.describe(this))
        }
        this.isTranscodeComplete = true
        if (this.loop) clearInterval(this.loop)
        return
      }
      const message = `ffmpeg exited with code ${code}: ${stderr.trim()}`
      this.o.log.error(`[Stream] ${this.id} ${message}`)
      // Copying some m4b/m4a audio into MPEG-TS fails; re-encoding to AAC works (upstream issues #172, #2157).
      if (audioCodec === 'copy' && this.isAACEncodable && !message.includes('No such file or directory')) {
        this.forceAAC = true
        void this.reset(this.startTime)
      } else void this.close(message)
    })
  }

  private async waitForExit() {
    for (let i = 0; i < 20 && this.ffmpeg; i++) await new Promise((r) => setTimeout(r, 500))
  }

  async reset(time: number) {
    if (this.isResetting || this.closed) return
    this.isResetting = true
    if (this.ffmpeg) {
      if (this.loop) clearInterval(this.loop)
      this.ffmpeg.kill('SIGKILL')
      await this.waitForExit()
    }
    this.isTranscodeComplete = false
    this.startTime = Math.max(0, time)
    await this.start()
  }

  async close(errorMessage: string | null = null) {
    if (this.closed) return
    this.closed = true
    if (this.loop) clearInterval(this.loop)
    if (this.ffmpeg) {
      this.ffmpeg.kill('SIGKILL')
      await this.waitForExit()
    }
    await fs.rm(this.streamPath, { recursive: true, force: true }).catch((err) => this.o.log.error({ err }, `[Stream] failed to delete ${this.streamPath}`))
    if (errorMessage) this.o.emit('stream_error', { id: this.id, error: errorMessage.trim() })
    else this.o.emit('stream_closed', this.id)
    this.emit('closed')
  }
}
