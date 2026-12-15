// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's Watcher.js and CronManager's library scan crons
// (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript; the scanner is called directly instead of through an event.
import { createRequire } from 'node:module'
import type { Ctx } from '../context.js'
import { fileUtils } from './abs.js'
import { loadScanLibrary, type FolderRow, type PendingFileUpdate, type ScanLibrary } from './libraryScanner.js'
import type { Task } from './tasks.js'

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Watcher = require('../vendor/abs/scan/watcher/watcher.cjs') as new (paths: string[], options: Record<string, unknown>) => any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ScheduledTask = require('../vendor/abs/nodeCron/scheduled-task.cjs') as new (expression: string, fn: () => void, options?: Record<string, unknown>) => { stop(): void }

interface LibraryWatcher {
  id: string
  name: string
  folders: FolderRow[]
  paths: string[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  watcher: any
}

/** Watches library folders and hands batches of changed files to the scanner once they settle. */
export class FolderWatcher {
  private libraryWatchers: LibraryWatcher[] = []
  private pendingFileUpdates: PendingFileUpdate[] = []
  private pendingTimeout: NodeJS.Timeout | null = null
  private pendingTask: Task | null = null
  private filesBeingAdded = new Set<string>()
  /** Files a podcast download is writing: item scans skip them. */
  readonly ignoreFilePathsDownloading = new Set<string>()
  private ignoreDirs: string[] = []
  private pendingDirsToRemoveFromIgnore: string[] = []
  private removeFromIgnoreTimer: NodeJS.Timeout | null = null
  disabled = false
  /** How long the folder must be quiet before a scan, and how often a growing file is checked. Tests shorten them. */
  pendingDelay = 10_000
  fileSettleInterval = 3000

  constructor(private readonly ctx: Ctx) {}

  private get pendingFilePaths() {
    return this.pendingFileUpdates.map((f) => f.path)
  }

  private buildLibraryWatcher(library: ScanLibrary) {
    const { log } = this.ctx
    if (this.libraryWatchers.some((w) => w.id === library.id)) {
      log.warn(`[Watcher] Already watching library ${library.name}`)
      return
    }
    log.info(`[Watcher] Initializing watcher for "${library.name}".`)
    const paths = library.folders.map((f) => f.path)
    const watcher = new Watcher(paths, {
      ignored: /(^|[/\\])\../, // dotfiles
      renameDetection: true,
      renameTimeout: 2000,
      recursive: true,
      ignoreInitial: true,
      persistent: true
    })
    watcher
      .on('add', (p: string) => this.onFileAdded(library.id, fileUtils.filePathToPOSIX(p)))
      // 'change' comes from metadata changes, which aren't wanted.
      .on('unlink', (p: string) => this.onFileRemoved(library.id, fileUtils.filePathToPOSIX(p)))
      .on('rename', (from: string, to: string) => this.onFileRename(library.id, fileUtils.filePathToPOSIX(from), fileUtils.filePathToPOSIX(to)))
      .on('error', (error: unknown) => log.error(`[Watcher] ${error}`))
      .on('ready', () => log.info(`[Watcher] "${library.name}" Ready`))
      .on('close', () => log.debug(`[Watcher] "${library.name}" Closed`))
    this.libraryWatchers.push({ id: library.id, name: library.name, folders: library.folders, paths, watcher })
  }

  /** Starts watching every library that hasn't turned its watcher off. */
  init() {
    const ids = this.ctx.db.prepare('SELECT id FROM libraries ORDER BY displayOrder').pluck().all() as string[]
    for (const id of ids) {
      const library = loadScanLibrary(this.ctx, id)
      if (library && !library.settings.disableWatcher) this.buildLibraryWatcher(library)
    }
  }

  addLibrary(libraryId: string) {
    const library = loadScanLibrary(this.ctx, libraryId)
    if (this.disabled || !library || library.settings.disableWatcher) return
    this.buildLibraryWatcher(library)
  }

  /** After a library's settings or folders change. */
  updateLibrary(libraryId: string) {
    const library = loadScanLibrary(this.ctx, libraryId)
    if (this.disabled || !library) return
    const existing = this.libraryWatchers.find((w) => w.id === library.id)
    if (existing) {
      if (library.settings.disableWatcher) {
        this.ctx.log.info(`[Watcher] updateLibrary: Library "${library.name}" watcher disabled`)
        this.closeWatcher(existing)
        return
      }
      existing.name = library.name
      const paths = library.folders.map((f) => f.path)
      if (paths.some((p) => !existing.paths.includes(p)) || existing.paths.some((p) => !paths.includes(p))) {
        this.ctx.log.info(`[Watcher] Re-Initializing watcher for "${library.name}".`)
        this.closeWatcher(existing)
        this.buildLibraryWatcher(library)
      }
    } else if (!library.settings.disableWatcher) {
      this.ctx.log.info(`[Watcher] updateLibrary: Library "${library.name}" watcher enabled - initializing`)
      this.buildLibraryWatcher(library)
    }
  }

  removeLibrary(libraryId: string, name: string) {
    if (this.disabled) return
    const existing = this.libraryWatchers.find((w) => w.id === libraryId)
    if (existing) {
      this.ctx.log.info(`[Watcher] Removed watcher for "${name}"`)
      this.closeWatcher(existing)
    } else {
      this.ctx.log.error(`[Watcher] Library watcher not found for "${name}"`)
    }
  }

  private closeWatcher(w: LibraryWatcher) {
    w.watcher.close()
    this.libraryWatchers = this.libraryWatchers.filter((x) => x !== w)
  }

  close() {
    for (const w of this.libraryWatchers) w.watcher.close()
    this.libraryWatchers = []
    if (this.pendingTimeout) clearTimeout(this.pendingTimeout)
    if (this.removeFromIgnoreTimer) clearTimeout(this.removeFromIgnoreTimer)
  }

  isWatching(libraryId: string) {
    return this.libraryWatchers.some((w) => w.id === libraryId)
  }

  onFileAdded(libraryId: string, p: string) {
    if (this.checkShouldIgnorePath(p)) return
    this.ctx.log.debug(`[Watcher] File Added ${p}`)
    if (!this.addFileUpdate(libraryId, p, 'added')) return
    if (!this.filesBeingAdded.has(p)) {
      this.filesBeingAdded.add(p)
      void this.waitForFileToAdd(p)
    }
  }

  onFileRemoved(libraryId: string, p: string) {
    if (this.checkShouldIgnorePath(p)) return
    this.ctx.log.debug(`[Watcher] File Removed ${p}`)
    this.addFileUpdate(libraryId, p, 'deleted')
  }

  onFileRename(libraryId: string, from: string, to: string) {
    if (this.checkShouldIgnorePath(to)) return
    this.ctx.log.debug(`[Watcher] Rename ${from} => ${to}`)
    this.addFileUpdate(libraryId, to, 'renamed')
  }

  /** Re-reads an added file's mtime until it stops changing (a copy in progress), for up to 200 checks. */
  private async waitForFileToAdd(p: string, lastMTimeMs = 0, loop = 0): Promise<void> {
    if (loop >= 200) {
      this.ctx.log.warn(`[Watcher] Waiting to add file at "${p}" timeout (loop ${loop}) - bailing`)
      this.pendingFileUpdates = this.pendingFileUpdates.filter((u) => u.path !== p)
      this.filesBeingAdded.delete(p)
      return
    }
    const mtimeMs = await fileUtils.getFileMTimeMs(p)
    if (mtimeMs === lastMTimeMs) {
      if (lastMTimeMs) this.ctx.log.debug(`[Watcher] File finished adding at "${p}"`)
      this.filesBeingAdded.delete(p)
      return
    }
    await new Promise((r) => setTimeout(r, this.fileSettleInterval))
    return this.waitForFileToAdd(p, mtimeMs, loop + 1)
  }

  /** Queues a changed file. Returns false when it is ignored or already queued. */
  private addFileUpdate(libraryId: string, p: string, type: string) {
    if (this.pendingFilePaths.includes(p)) return false
    const lw = this.libraryWatchers.find((w) => w.id === libraryId)
    if (!lw) {
      this.ctx.log.error(`[Watcher] Invalid library id from watcher ${libraryId}`)
      return false
    }
    const folder = lw.folders.find((f) => fileUtils.isSameOrSubPath(f.path, p))
    if (!folder) {
      this.ctx.log.error(`[Watcher] New file folder not found in library "${lw.name}" with path "${p}"`)
      return false
    }
    const relPath = p.replace(fileUtils.filePathToPOSIX(folder.path), '')
    const ignore = fileUtils.shouldIgnoreFile(relPath)
    if (ignore) {
      this.ctx.log.debug(`[Watcher] Ignoring ${ignore} - "${relPath}"`)
      return false
    }
    this.ctx.log.debug(`[Watcher] Modified file in library "${lw.name}" and folder "${folder.id}" with relPath "${relPath}"`)
    if (!this.pendingTask) {
      this.pendingTask = this.ctx.tasks.createAndAddTask(
        'watcher-scan',
        { text: `Scanning file changes in "${lw.name}"`, key: 'MessageTaskScanningFileChanges', subs: [lw.name] },
        null,
        true,
        { libraryId, libraryName: lw.name }
      )
    }
    this.pendingFileUpdates.push({ path: p, relPath, folderId: folder.id, libraryId, type })
    this.handlePendingFileUpdatesTimeout()
    return true
  }

  /** Waits for the folder to go quiet (and copies to finish), then hands the batch to the scanner. */
  private handlePendingFileUpdatesTimeout() {
    if (this.pendingTimeout) clearTimeout(this.pendingTimeout)
    this.pendingTimeout = setTimeout(() => {
      if (this.pendingFileUpdates.some((u) => this.filesBeingAdded.has(u.path))) {
        this.ctx.log.debug(`[Watcher] Still waiting for pending files "${[...this.filesBeingAdded].join(', ')}"`)
        return this.handlePendingFileUpdatesTimeout()
      }
      const task = this.pendingTask!
      if (this.pendingFileUpdates.length) {
        void this.ctx.scanner.scanFilesChanged(this.pendingFileUpdates, task)
      } else {
        task.setFinished({ text: 'No files to scan', key: 'MessageTaskNoFilesToScan' })
        this.ctx.tasks.taskFinished(task)
      }
      this.pendingTask = null
      this.pendingFileUpdates = []
      this.filesBeingAdded.clear()
    }, this.pendingDelay)
  }

  private checkShouldIgnorePath(p: string) {
    return this.ignoreDirs.some((dir) => fileUtils.isSameOrSubPath(dir, p))
  }

  /** Files item scans skip: ones the watcher is still waiting on, and podcast episodes downloading. */
  checkShouldIgnoreFilePath(p: string) {
    return this.pendingFilePaths.includes(p) || this.ignoreFilePathsDownloading.has(p)
  }

  private cleanDirPath(p: string) {
    p = fileUtils.filePathToPOSIX(p)
    return p.endsWith('/') ? p.slice(0, -1) : p
  }

  /** Ignores changes under a folder (a podcast episode downloading into it). */
  addIgnoreDir(p: string) {
    p = this.cleanDirPath(p)
    this.pendingDirsToRemoveFromIgnore = this.pendingDirsToRemoveFromIgnore.filter((x) => x !== p)
    if (!this.ignoreDirs.includes(p)) this.ignoreDirs.push(p)
  }

  /** Stops ignoring a folder after 5 seconds, as the watcher can report late. */
  removeIgnoreDir(p: string) {
    p = this.cleanDirPath(p)
    if (!this.ignoreDirs.includes(p)) return
    if (!this.pendingDirsToRemoveFromIgnore.includes(p)) this.pendingDirsToRemoveFromIgnore.push(p)
    if (this.removeFromIgnoreTimer) clearTimeout(this.removeFromIgnoreTimer)
    this.removeFromIgnoreTimer = setTimeout(() => {
      if (this.pendingDirsToRemoveFromIgnore.includes(p)) {
        this.pendingDirsToRemoveFromIgnore = this.pendingDirsToRemoveFromIgnore.filter((x) => x !== p)
        this.ignoreDirs = this.ignoreDirs.filter((x) => x !== p)
      }
    }, 5000)
  }
}

/** Libraries' automatic scans (settings.autoScanCronExpression). */
export class LibraryScanCrons {
  private crons: { libraryId: string; expression: string; task: { stop(): void } }[] = []

  constructor(private readonly ctx: Ctx) {}

  init() {
    const ids = this.ctx.db.prepare('SELECT id FROM libraries').pluck().all() as string[]
    for (const id of ids) this.update(id)
  }

  private start(libraryId: string, expression: string, name: string) {
    this.ctx.log.debug(`[CronManager] Init library scan cron for ${name} on schedule ${expression}`)
    const task = new ScheduledTask(expression, () => {
      const library = loadScanLibrary(this.ctx, libraryId)
      if (!library) return this.ctx.log.error(`[CronManager] Library not found for scan cron ${libraryId}`)
      this.ctx.log.debug(`[CronManager] Library scan cron executing for ${library.name}`)
      void this.ctx.scanner.scan(library)
    })
    this.crons.push({ libraryId, expression, task })
  }

  /** Starts, restarts or stops a library's cron to match its settings. */
  update(libraryId: string) {
    const library = loadScanLibrary(this.ctx, libraryId)
    const expression = (library?.settings.autoScanCronExpression as string | null | undefined) || null
    const existing = this.crons.find((c) => c.libraryId === libraryId)
    if (existing && existing.expression === expression) return
    if (existing) this.remove(libraryId)
    if (library && expression) this.start(libraryId, expression, library.name)
  }

  remove(libraryId: string) {
    for (const c of this.crons.filter((c) => c.libraryId === libraryId)) c.task.stop()
    this.crons = this.crons.filter((c) => c.libraryId !== libraryId)
  }

  has(libraryId: string) {
    return this.crons.some((c) => c.libraryId === libraryId)
  }

  close() {
    for (const c of this.crons) c.task.stop()
    this.crons = []
  }
}
