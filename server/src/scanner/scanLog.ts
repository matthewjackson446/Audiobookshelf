// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's scanner/ScanLogger.js and scanner/LibraryScan.js and utils/index.js
// secondsToTimestamp/elapsedPretty (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript; logs go to the server's logger.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyBaseLogger } from 'fastify'
import { LogLevel } from './abs.js'

const LEVEL_NAMES = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL', 'NOTE']

export function secondsToTimestamp(seconds: number) {
  let s = seconds
  let minutes = Math.floor(seconds / 60)
  s -= minutes * 60
  const hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  s = Math.floor(s)
  if (!hours) return `${minutes}:${s.toString().padStart(2, '0')}`
  return `${hours}:${minutes.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
}

export function elapsedPretty(seconds: number) {
  if (seconds > 0 && seconds < 1) return `${Math.floor(seconds * 1000)} ms`
  if (seconds < 60) return `${Math.floor(seconds)} sec`
  let minutes = Math.floor(seconds / 60)
  if (minutes < 70) return `${minutes} min`
  let hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  const days = Math.floor(hours / 24)
  hours -= days * 24
  const parts: string[] = []
  if (days) parts.push(`${days} d`)
  if (hours || (days && minutes)) parts.push(`${hours} hr`)
  if (minutes) parts.push(`${minutes} min`)
  return parts.join(' ')
}

interface LogLine {
  timestamp: string
  message: string
  levelName: string
  level: number
}

/** What a scan of one item collects: its log, and the authors and series it unlinked (cleaned up afterwards). */
export class ScanLogger {
  id = randomUUID()
  startedAt = Date.now()
  finishedAt: number | null = null
  elapsed: number | null = null
  authorsRemovedFromBooks: string[] = []
  authorsNumBooksChangedIds = new Set<string>()
  seriesRemovedFromBooks: string[] = []
  logs: LogLine[] = []

  constructor(
    protected readonly log: FastifyBaseLogger,
    readonly name: string
  ) {}

  addLog(level: number, ...args: unknown[]) {
    const message = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')
    this.logs.push({ timestamp: new Date().toISOString(), message, levelName: LEVEL_NAMES[level] ?? 'UNKNOWN', level })
    const fn = level >= LogLevel.ERROR ? 'error' : level === LogLevel.WARN ? 'warn' : level === LogLevel.INFO ? 'info' : 'debug'
    this.log[fn](`[Scan] "${this.name}": ${message}`)
  }

  setComplete() {
    this.finishedAt = Date.now()
    this.elapsed = this.finishedAt - this.startedAt
  }
}

/** A whole-library scan: counts, a result summary for the task, and a log saved under metadata/logs/scans. */
export class LibraryScan extends ScanLogger {
  type = 'scan'
  resultsMissing = 0
  resultsAdded = 0
  resultsUpdated = 0
  /** The item being scanned, so an error can name it. */
  failureItem: string | null = null

  constructor(
    log: FastifyBaseLogger,
    readonly library: { id: string; name: string; mediaType: string; [k: string]: unknown }
  ) {
    super(log, library.name)
  }

  get resultStats() {
    return `${this.resultsAdded} Added | ${this.resultsUpdated} Updated | ${this.resultsMissing} Missing`
  }
  get elapsedTimestamp() {
    return secondsToTimestamp((this.elapsed ?? 0) / 1000)
  }
  get scanResultsString() {
    const strs: string[] = []
    if (this.resultsAdded) strs.push(`${this.resultsAdded} added`)
    if (this.resultsUpdated) strs.push(`${this.resultsUpdated} updated`)
    if (this.resultsMissing) strs.push(`${this.resultsMissing} missing`)
    return `${strs.length ? strs.join(', ') : 'No changes needed'} (${elapsedPretty((this.elapsed ?? 0) / 1000)})`
  }
  get scanResults() {
    return { added: this.resultsAdded, updated: this.resultsUpdated, missing: this.resultsMissing, elapsed: this.elapsed, text: this.scanResultsString }
  }

  toJSON() {
    return {
      id: this.id,
      type: this.type,
      library: this.library,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      elapsed: this.elapsed,
      resultsAdded: this.resultsAdded,
      resultsUpdated: this.resultsUpdated,
      resultsMissing: this.resultsMissing
    }
  }

  saveLog(metadataPath: string) {
    const dir = path.join(metadataPath, 'logs', 'scans')
    fs.mkdirSync(dir, { recursive: true })
    const d = new Date()
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const lines = [JSON.stringify(this.toJSON()), ...this.logs.map((l) => JSON.stringify(l))]
    fs.writeFileSync(path.join(dir, `${day}_${this.id}.txt`), lines.join('\n') + '\n')
  }
}
