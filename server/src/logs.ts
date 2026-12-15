// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's Logger (socket listeners), LogManager and DailyLog (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Changes: the lines come from pino (Fastify's logger), through this stream, instead of a Logger of its own.
import fs from 'node:fs'
import path from 'node:path'

/** Upstream's LogLevel. */
export const LogLevel = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5, NOTE: 6 } as const
const LEVEL_NAMES = Object.fromEntries(Object.entries(LogLevel).map(([k, v]) => [v, k])) as Record<number, string>
const PINO_LEVELS: Record<number, string> = { 0: 'trace', 1: 'debug', 2: 'info', 3: 'warn', 4: 'error', 5: 'fatal', 6: 'fatal' }

/** pino's numeric level as upstream's. */
const fromPino = (n: number) => (n >= 60 ? LogLevel.FATAL : n >= 50 ? LogLevel.ERROR : n >= 40 ? LogLevel.WARN : n >= 30 ? LogLevel.INFO : n >= 20 ? LogLevel.DEBUG : LogLevel.TRACE)

export interface LogObject {
  timestamp: string
  source: string
  message: string
  levelName: string
  level: number
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
/** 'YYYY-MM-DD' and 'YYYY-MM-DD HH:mm:ss.SSS' in local time. */
const dateString = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const timestamp = (d = new Date()) => `${dateString(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`

interface Listener {
  id: string
  socket: { emit(event: string, data: unknown): void }
  level: number
}

class DailyLog {
  readonly id = dateString()
  readonly filename = this.id + '.txt'
  readonly fullPath: string
  logs: LogObject[] = []

  constructor(dir: string) {
    this.fullPath = path.join(dir, this.filename)
  }

  append(o: LogObject) {
    this.logs.push(o)
    // Synchronous appends keep lines in order; a log line is small.
    try {
      fs.appendFileSync(this.fullPath, JSON.stringify(o) + '\n')
    } catch (err) {
      console.log('[DailyLog] Append log failed', err)
    }
  }

  load() {
    if (!fs.existsSync(this.fullPath)) return
    for (const line of fs.readFileSync(this.fullPath, 'utf8').split('\n')) {
      if (!line) continue
      try {
        this.logs.push(JSON.parse(line))
      } catch {
        /* a partial line */
      }
    }
  }
}

/**
 * The server's log: every line pino writes goes to stdout, to today's file in metadata/logs/daily (at the server's log
 * level), and to admin sockets listening for it (set_log_listener). The daily files rotate, keeping
 * loggerDailyLogsToKeep.
 */
export class LogManager {
  private readonly dailyLogPath: string
  private current: DailyLog | null = null
  private buffer: LogObject[] = []
  private dailyLogFiles: string[] = []
  private listeners: Listener[] = []
  /** The server's log level (upstream's): lines below it are dropped everywhere. */
  logLevel: number = LogLevel.INFO
  dailyLogsToKeep = 7
  /** Called with pino's level name when the log level changes. */
  onLevelChange: (pinoLevel: string) => void = () => {}

  constructor(metadataPath: string) {
    this.dailyLogPath = path.join(metadataPath, 'logs', 'daily')
  }

  /** The destination stream to give pino. */
  readonly stream = {
    write: (line: string) => {
      process.stdout.write(line)
      let o: { level: number; time?: number; msg?: string; err?: { message?: string; stack?: string }; name?: string }
      try {
        o = JSON.parse(line)
      } catch {
        return
      }
      const level = fromPino(o.level)
      let message = o.msg ?? ''
      if (o.err) message += (message ? ' ' : '') + (o.err.stack || o.err.message || '')
      this.log({ timestamp: timestamp(o.time ? new Date(o.time) : new Date()), source: o.name || 'Server', message, levelName: LEVEL_NAMES[level]!, level })
    }
  }

  get pinoLevel() {
    return PINO_LEVELS[this.logLevel] ?? 'info'
  }

  setLogLevel(level: number) {
    if (!Number.isInteger(level) || LEVEL_NAMES[level] === undefined || level === this.logLevel) return
    this.logLevel = level
    this.onLevelChange(this.pinoLevel)
  }

  init(dailyLogsToKeep: number) {
    this.dailyLogsToKeep = dailyLogsToKeep || 7
    fs.mkdirSync(this.dailyLogPath, { recursive: true })
    this.dailyLogFiles = fs
      .readdirSync(this.dailyLogPath)
      .filter((f) => path.extname(f) === '.txt')
      .sort()
    while (this.dailyLogFiles.length > this.dailyLogsToKeep) this.removeLogFile(this.dailyLogFiles[0]!)
    this.current = new DailyLog(this.dailyLogPath)
    if (this.dailyLogFiles.includes(this.current.filename)) this.current.load()
    else this.dailyLogFiles.push(this.current.filename)
    for (const o of this.buffer) this.current.append(o)
    this.buffer = []
  }

  private removeLogFile(filename: string) {
    try {
      fs.rmSync(path.join(this.dailyLogPath, filename), { force: true })
    } catch {
      /* left for next time */
    }
    this.dailyLogFiles = this.dailyLogFiles.filter((f) => f !== filename)
  }

  private log(o: LogObject) {
    if (o.level < LogLevel.FATAL && o.level < this.logLevel) return
    for (const l of this.listeners) if (o.level >= LogLevel.FATAL || o.level >= l.level) l.socket.emit('log', o)
    if (!this.current) {
      this.buffer.push(o)
      return
    }
    if (this.current.id !== dateString()) {
      this.current = new DailyLog(this.dailyLogPath)
      this.dailyLogFiles.push(this.current.filename)
      if (this.dailyLogFiles.length > this.dailyLogsToKeep) this.removeLogFile(this.dailyLogFiles[0]!)
    }
    this.current.append(o)
  }

  addSocketListener(socket: Listener['socket'] & { id: string }, level: number) {
    const entry = { id: socket.id, socket, level }
    const i = this.listeners.findIndex((s) => s.id === socket.id)
    if (i >= 0) this.listeners.splice(i, 1, entry)
    else this.listeners.push(entry)
  }

  removeSocketListener(socketId: string) {
    this.listeners = this.listeners.filter((s) => s.id !== socketId)
  }

  /** GET /api/logger-data: the last 5000 lines of today's log. */
  getMostRecentCurrentDailyLogs() {
    return this.current?.logs.slice(-5000) || ''
  }

  static isValidLevel(level: unknown): level is number {
    return Number.isInteger(level) && Object.values(LogLevel).includes(level as 0)
  }
}
