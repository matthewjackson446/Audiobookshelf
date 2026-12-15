// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's BackupManager and objects/Backup (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: better-sqlite3's online backup in place of node-sqlite3's; a restore copies the backup's rows into the open
// database (as `talevault-server import --force` does) instead of swapping the file under a reconnecting Sequelize.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import archiver from 'archiver'
import { purgeAllCache } from '../cache.js'
import type { Ctx } from '../context.js'
import { importAbsDatabase } from '../db/importAbs.js'
import { COMPAT_SERVER_VERSION } from '../version.js'

const require = createRequire(import.meta.url)
const ScheduledTask = require('../vendor/abs/nodeCron/scheduled-task.cjs') as new (expression: string, fn: () => void) => { stop(): void }
interface ZipEntry {
  size: number
}
interface AsyncZip {
  entries(): Promise<Record<string, ZipEntry>>
  entryData(name: string): Promise<Buffer>
  extract(entry: string | null, outPath: string): Promise<number | undefined>
  close(): Promise<void>
}
const StreamZip = require('../vendor/abs/scan/nodeStreamZip.cjs') as { async: new (o: { file: string }) => AsyncZip }

const pad = (n: number) => String(n).padStart(2, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 'YYYY-MM-DD[T]HHmm' in local time. */
const backupId = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}`
/** 'ddd, MMM D YYYY HH:mm' in local time. */
const datePretty = (d: Date) => `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`

export class Backup {
  id: string | null = null
  key: string | null = null
  datePretty: string | null = null
  backupDirPath: string | null = null
  filename: string | null = null
  path: string | null = null
  fullPath: string | null = null
  serverVersion: string | null = null
  fileSize: number | null = null
  createdAt: number | null = null

  static fromDetails(details: string[], fullPath: string): Backup {
    const b = new Backup()
    b.id = details[0] as string
    b.key = details[1] as string
    if ((b.key as unknown) == 1) b.key = null // v2.2.23 and below stored '1' here
    b.createdAt = Number(details[2])
    b.serverVersion = details[3] || null
    b.datePretty = datePretty(new Date(b.createdAt))
    b.backupDirPath = path.dirname(fullPath)
    b.filename = path.basename(fullPath)
    b.path = path.posix.join('backups', b.filename)
    b.fullPath = fullPath
    return b
  }

  static create(backupDirPath: string): Backup {
    const b = new Backup()
    const now = new Date()
    b.id = backupId(now)
    b.key = 'sqlite'
    b.datePretty = datePretty(now)
    b.backupDirPath = backupDirPath
    b.filename = b.id + '.audiobookshelf'
    b.path = path.posix.join('backups', b.filename)
    b.fullPath = path.join(backupDirPath, b.filename)
    b.serverVersion = COMPAT_SERVER_VERSION
    b.createdAt = Date.now()
    return b
  }

  get detailsString() {
    return [this.id, this.key, this.createdAt, this.serverVersion].join('\n')
  }

  toJSON() {
    return {
      id: this.id,
      key: this.key,
      backupDirPath: this.backupDirPath,
      datePretty: this.datePretty,
      fullPath: this.fullPath,
      path: this.path,
      filename: this.filename,
      fileSize: this.fileSize,
      createdAt: this.createdAt,
      serverVersion: this.serverVersion
    }
  }
}

/** A failed upload or apply, answered with this status and text. */
export class BackupError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export class BackupManager {
  backups: Backup[] = []
  private scheduleTask: { stop(): void } | null = null
  /** Set by the notification manager. */
  onBackupCompleted: (backup: Backup, totalBackupCount: number, removedOldest: boolean) => void = () => {}
  onBackupFailed: (errorMsg: string) => void = () => {}

  constructor(private readonly ctx: Ctx) {}

  private get itemsMetadataPath() {
    return path.join(this.ctx.config.metadataPath, 'items')
  }
  private get authorsMetadataPath() {
    return path.join(this.ctx.config.metadataPath, 'authors')
  }
  get backupPath() {
    return this.ctx.settings().backupPath
  }
  get backupPathEnvSet() {
    return !!process.env.BACKUP_PATH
  }
  private get backupSchedule() {
    return this.ctx.settings().backupSchedule
  }
  private get backupsToKeep() {
    return this.ctx.settings().backupsToKeep || 2
  }
  private get maxBackupSize() {
    return this.ctx.settings().maxBackupSize || Infinity
  }

  async init() {
    try {
      fs.mkdirSync(this.backupPath, { recursive: true })
    } catch (err) {
      throw new Error(`[BackupManager] Failed to ensure backup directory at "${this.backupPath}"`, { cause: err })
    }
    await this.loadBackups()
    this.scheduleCron()
  }

  /** Reloads after the backup path changed. */
  async reload() {
    this.ctx.log.info(`[BackupManager] Reloading backups with backup path "${this.backupPath}"`)
    this.backups = []
    await this.loadBackups()
    this.updateCronSchedule()
  }

  close() {
    this.scheduleTask?.stop()
    this.scheduleTask = null
  }

  private scheduleCron() {
    if (!this.backupSchedule) {
      this.ctx.log.info('[BackupManager] Auto Backups are disabled')
      return
    }
    try {
      this.scheduleTask = new ScheduledTask(this.backupSchedule as string, () => void this.runBackup())
    } catch (err) {
      this.ctx.log.error({ err }, `[BackupManager] Failed to schedule backup cron ${this.backupSchedule}`)
    }
  }

  updateCronSchedule() {
    if (this.scheduleTask && !this.backupSchedule) {
      this.ctx.log.info('[BackupManager] Disabling backup schedule')
      this.scheduleTask.stop()
      this.scheduleTask = null
    } else if (!this.scheduleTask && this.backupSchedule) {
      this.ctx.log.info(`[BackupManager] Starting backup schedule ${this.backupSchedule}`)
      this.scheduleCron()
    } else if (this.backupSchedule) {
      this.ctx.log.info(`[BackupManager] Restarting backup schedule ${this.backupSchedule}`)
      this.scheduleTask?.stop()
      this.scheduleCron()
    }
  }

  /** Reads a backup's details entry, or null (logged) when the file is no backup. */
  private async readDetails(file: string): Promise<{ details: string[] } | { error: 'zip' | 'details' | 'large' }> {
    let zip: AsyncZip | null = null
    try {
      zip = new StreamZip.async({ file })
      const entries = await zip.entries()
      const entry = entries['details']
      if (!entry) return { error: 'details' }
      if (entry.size > 1024 * 1024) return { error: 'large' }
      const data = await zip.entryData('details')
      return { details: data.toString('utf8').split('\n') }
    } catch {
      return { error: 'zip' }
    } finally {
      await zip?.close().catch(() => {})
    }
  }

  async loadBackups() {
    try {
      const files = await fs.promises.readdir(this.backupPath)
      for (const filename of files) {
        if (!filename.endsWith('.audiobookshelf')) continue
        const fullPath = path.join(this.backupPath, filename)
        const read = await this.readDetails(fullPath)
        if ('error' in read) {
          this.ctx.log.error(`[BackupManager] Backup "${fullPath}" could not be read (${read.error}) - skipping`)
          continue
        }
        const backup = Backup.fromDetails(read.details, fullPath)
        if (!backup.serverVersion) this.ctx.log.error(`[BackupManager] Old unsupported backup was found "${backup.filename}"`)
        else if (!backup.key) this.ctx.log.warn(`[BackupManager] Old unsupported backup was found "${backup.filename}" (pre sqlite migration)`)
        backup.fileSize = fs.statSync(fullPath).size
        if (this.backups.some((b) => b.id === backup.id)) this.ctx.log.warn(`[BackupManager] Backup already loaded with id ${backup.id} - ignoring`)
        else this.backups.push(backup)
      }
      this.ctx.log.info(`[BackupManager] ${this.backups.length} Backups Found`)
    } catch (err) {
      this.ctx.log.error({ err }, '[BackupManager] Failed to load backups')
    }
  }

  /** Moves an uploaded .audiobookshelf file into the backups folder and lists it. */
  async uploadBackup(tmpPath: string, name: string, sanitized: string) {
    if (path.extname(name) !== '.audiobookshelf') {
      this.ctx.log.error(`[BackupManager] Invalid backup file uploaded "${name}"`)
      await fs.promises.rm(tmpPath, { force: true })
      throw new BackupError(500, 'Invalid backup file')
    }
    const dest = path.join(this.backupPath, sanitized)
    try {
      await fs.promises.rename(tmpPath, dest).catch(async () => {
        await fs.promises.copyFile(tmpPath, dest)
        await fs.promises.rm(tmpPath, { force: true })
      })
    } catch (err) {
      this.ctx.log.error({ err }, `[BackupManager] Failed to move backup file ${dest}`)
      throw new BackupError(500, 'Failed to move backup file into backups directory')
    }
    const reject = async (status: number, message: string) => {
      this.ctx.log.error(`[BackupManager] ${message}`)
      await fs.promises.rm(dest, { force: true }).catch(() => {})
      return new BackupError(status, message)
    }
    let entries: Record<string, ZipEntry>
    const zip = new StreamZip.async({ file: dest })
    try {
      entries = await zip.entries()
    } catch {
      await zip.close().catch(() => {})
      throw await reject(400, 'Failed to read backup file - backup might not be a valid .zip file')
    }
    if (!entries['absdatabase.sqlite']) {
      await zip.close().catch(() => {})
      throw await reject(500, 'Invalid backup with no absdatabase.sqlite file - might be a backup created on an old Audiobookshelf server.')
    }
    const detailsEntry = entries['details']
    if (!detailsEntry) {
      await zip.close().catch(() => {})
      throw await reject(400, 'Invalid backup file - missing details entry')
    }
    if (detailsEntry.size > 1024 * 1024) {
      await zip.close().catch(() => {})
      throw await reject(400, 'Invalid backup file - details entry too large')
    }
    const details = (await zip.entryData('details')).toString('utf8').split('\n')
    const backup = Backup.fromDetails(details, dest)
    if (!backup.serverVersion) {
      await zip.close().catch(() => {})
      throw await reject(500, 'Invalid backup. Might be a backup created before version 2.0.0.')
    }
    await zip.close().catch(() => {})
    backup.fileSize = fs.statSync(dest).size
    const existing = this.backups.findIndex((b) => b.id === backup.id)
    if (existing >= 0) {
      this.ctx.log.warn(`[BackupManager] Backup already exists with id ${backup.id} - overwriting`)
      this.backups.splice(existing, 1, backup)
    } else this.backups.push(backup)
  }

  /** Restores a backup: its rows replace ours, its item and author metadata is extracted, and the cache is purged. */
  async applyBackup(backup: Backup) {
    this.ctx.log.info(`[BackupManager] Applying backup at "${backup.fullPath}"`)
    const zip = new StreamZip.async({ file: backup.fullPath! })
    const tempDbPath = path.join(this.ctx.config.configPath, 'absdatabase-temp.sqlite')
    try {
      const entries = await zip.entries()
      if (!Object.keys(entries).includes('absdatabase.sqlite')) {
        this.ctx.log.error(`[BackupManager] Cannot apply old backup ${backup.fullPath}`)
        throw new BackupError(500, 'Invalid backup file. Does not include absdatabase.sqlite. This might be from an older Audiobookshelf server.')
      }
      await zip.extract('absdatabase.sqlite', tempDbPath)
      if (!fs.existsSync(tempDbPath)) throw new BackupError(500, 'Failed to extract sqlite db from backup')
      try {
        importAbsDatabase(this.ctx.db, tempDbPath, { force: true })
      } catch (err) {
        this.ctx.log.error({ err }, '[BackupManager] Unable to restore the backup database')
        throw new BackupError(500, `Failed to overwrite sqlite db: ${(err as Error)?.message || 'Unknown Error'}`)
      }
      this.ctx.log.info('[BackupManager] Restored the backup database')
      fs.mkdirSync(this.itemsMetadataPath, { recursive: true })
      await zip.extract('metadata-items/', this.itemsMetadataPath).catch(() => undefined)
      fs.mkdirSync(this.authorsMetadataPath, { recursive: true })
      await zip.extract('metadata-authors/', this.authorsMetadataPath).catch(() => undefined)
    } finally {
      await zip.close().catch(() => {})
      await fs.promises.rm(tempDbPath, { force: true }).catch(() => {})
    }
    await purgeAllCache(this.ctx)
    // In-memory state built from the database starts again from the restored rows.
    this.ctx.shares.reload()
    this.ctx.notifications.reload()
    this.ctx.libraryCrons.close()
    this.ctx.libraryCrons.init()
    this.ctx.podcasts.crons.close()
    this.ctx.podcasts.crons.init()
  }

  async runBackup(): Promise<boolean> {
    this.ctx.log.info('[BackupManager] Running Backup')
    const backup = Backup.create(this.backupPath)
    fs.mkdirSync(this.authorsMetadataPath, { recursive: true })

    const sqlitePath = path.join(this.ctx.config.configPath, `absdatabase.${backup.id}.sqlite`)
    try {
      await this.ctx.db.backup(sqlitePath)
    } catch (err) {
      this.ctx.log.error({ err }, '[BackupManager] Failed to backup sqlite db')
      this.onBackupFailed((err as Error)?.message || String(err) || 'Unknown Error')
      return false
    }

    let zipped = true
    try {
      await this.zipBackup(sqlitePath, backup)
    } catch (err) {
      this.ctx.log.error(`[BackupManager] Backup Failed ${err}`)
      this.onBackupFailed((err as Error)?.message || String(err) || 'Unknown Error')
      zipped = false
    }
    await fs.promises.rm(sqlitePath, { force: true })
    if (!zipped) return false

    this.ctx.log.info(`[BackupManager] Backup successful ${backup.id}`)
    backup.fileSize = fs.statSync(backup.fullPath!).size
    const existing = this.backups.findIndex((b) => b.id === backup.id)
    if (existing >= 0) this.backups.splice(existing, 1, backup)
    else this.backups.push(backup)

    const removeOldest = this.backups.length > this.backupsToKeep
    if (removeOldest) {
      this.backups.sort((a, b) => a.createdAt! - b.createdAt!)
      const old = this.backups.shift()!
      this.ctx.log.debug(`[BackupManager] Removing old backup ${old.id}`)
      void this.removeBackup(old)
    }
    this.onBackupCompleted(backup, this.backups.length, removeOldest)
    return true
  }

  async removeBackup(backup: Backup) {
    try {
      await fs.promises.rm(backup.fullPath!, { force: true })
      this.backups = this.backups.filter((b) => b.id !== backup.id)
      this.ctx.log.info(`[BackupManager] Backup "${backup.id}" Removed`)
    } catch (err) {
      this.ctx.log.error({ err }, '[BackupManager] Failed to remove backup')
    }
  }

  private zipBackup(sqlitePath: string, backup: Backup) {
    return new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(backup.fullPath!)
      const archive = archiver('zip', { zlib: { level: 9 } })
      output.on('close', () => {
        this.ctx.log.info(`[BackupManager] ${archive.pointer()} total bytes`)
        resolve()
      })
      output.on('error', reject)
      archive.on('warning', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') this.ctx.log.warn(`[BackupManager] Archiver warning: ${err.message}`)
        else reject(err)
      })
      archive.on('error', reject)
      const max = this.maxBackupSize
      archive.on('progress', ({ fs: progress }) => {
        if (max !== Infinity && progress.processedBytes > max * 1000 * 1000 * 1000) {
          this.ctx.log.error(`[BackupManager] Archiver is too large - aborting to prevent endless loop, Bytes Processed: ${progress.processedBytes}`)
          archive.abort()
          setTimeout(() => {
            void this.removeBackup(backup)
            output.destroy(new Error('Backup too large'))
          }, 500)
        }
      })
      archive.pipe(output)
      archive.file(sqlitePath, { name: 'absdatabase.sqlite' })
      if (fs.existsSync(this.itemsMetadataPath)) archive.directory(this.itemsMetadataPath, 'metadata-items')
      archive.directory(this.authorsMetadataPath, 'metadata-authors')
      archive.append(backup.detailsString, { name: 'details' })
      void archive.finalize()
    })
  }
}
