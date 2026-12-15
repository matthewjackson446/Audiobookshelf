// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's scanner/LibraryScanner.js, scanner/LibraryItemScanner.js and BookScanner's
// emitAuthorsNumBooksUpdated (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: TypeScript and raw SQL; one class for library and item scans.
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import { parseJson, toDbDate } from '../db/values.js'
import { checkRemoveAuthorsWithNoBooks, checkRemoveEmptySeries, emitItem, emitItems } from '../models/itemWrites.js'
import type { LibraryItemRow } from '../models/media.js'
import type { LibraryRow } from '../models/library.js'
import { COMPAT_SERVER_VERSION } from '../version.js'
import { LibraryFile, LogLevel, ScanResult, absLogger, fileUtils, runtime, scandir, type LibraryFileObj } from './abs.js'
import { BookScanner, DEFAULT_METADATA_PRECEDENCE, type LibrarySettings } from './bookScanner.js'
import { PodcastScanner } from './podcastScanner.js'
import { ItemRecord, LibraryItemScanData } from './scanData.js'
import { LibraryScan, ScanLogger } from './scanLog.js'
import type { Task } from './tasks.js'

export interface FolderRow {
  id: string
  path: string
  libraryId: string
}
export interface ScanLibrary {
  id: string
  name: string
  mediaType: 'book' | 'podcast'
  settings: LibrarySettings
  extraData: Record<string, any>
  folders: FolderRow[]
}
export interface PendingFileUpdate {
  path: string
  relPath: string
  folderId: string
  libraryId: string
  type: string
}
type ResultValue = (typeof ScanResult)[keyof typeof ScanResult]

const placeholders = (n: number) => Array(n).fill('?').join(', ')
const scanItemFailureLabel = (title: string | null | undefined, p: string | null | undefined) => (title && p ? `"${title}" at "${p}"` : `"${p || title || 'unknown item'}"`)

/** Points the vendored scanner code at this server's logger and paths. */
export function configureScanRuntime(ctx: Ctx) {
  runtime.metadataPath = ctx.config.metadataPath
  runtime.ffprobePath = ctx.config.ffprobePath
  absLogger.sink = (level, args) => {
    const err = args.find((a) => a instanceof Error)
    const msg = args
      .filter((a) => a !== err)
      .map((a) => (typeof a === 'string' ? a : a instanceof Object ? JSON.stringify(a) : String(a)))
      .join(' ')
    if (err) ctx.log[level]({ err }, msg)
    else ctx.log[level](msg)
  }
}

export function loadScanLibrary(ctx: Ctx, libraryId: string, folderId?: string): ScanLibrary | null {
  const row = ctx.db.prepare('SELECT * FROM libraries WHERE id = ?').get(libraryId) as LibraryRow | undefined
  if (!row) return null
  const folders = (
    folderId
      ? ctx.db.prepare('SELECT id, path, libraryId FROM libraryFolders WHERE libraryId = ? AND id = ?').all(libraryId, folderId)
      : ctx.db.prepare('SELECT id, path, libraryId FROM libraryFolders WHERE libraryId = ? ORDER BY rowid').all(libraryId)
  ) as FolderRow[]
  if (folderId && !folders.length) return null
  return {
    id: row.id,
    name: row.name ?? '',
    mediaType: row.mediaType,
    settings: parseJson<LibrarySettings>(row.settings, {}),
    extraData: parseJson<Record<string, any>>(row.extraData, {}),
    folders
  }
}

export class Scanner {
  readonly books: BookScanner
  readonly podcasts: PodcastScanner
  private cancelLibraryScan = new Set<string>()
  private librariesScanning: string[] = []
  private scanningFilesChanged = false
  private pendingFileUpdatesToScan: [PendingFileUpdate[], Task][] = []
  /** Set by the watcher: files it is still waiting on, which item scans skip. */
  shouldIgnoreFilePath: (p: string) => boolean = () => false

  constructor(private readonly ctx: Ctx) {
    this.books = new BookScanner(ctx)
    this.podcasts = new PodcastScanner(ctx)
  }

  private syncRuntime() {
    runtime.metadataPath = this.ctx.config.metadataPath
    runtime.ffprobePath = this.ctx.config.ffprobePath
    runtime.scannerParseSubtitle = this.ctx.settings().scannerParseSubtitle
  }

  isLibraryScanning(libraryId: string) {
    return this.librariesScanning.includes(libraryId)
  }

  setCancelLibraryScan(libraryId: string) {
    if (this.isLibraryScanning(libraryId)) this.cancelLibraryScan.add(libraryId)
  }

  /** Another library-wide job (match all) counts as a scan: false when the library is already busy. */
  beginLibraryJob(libraryId: string): boolean {
    if (this.isLibraryScanning(libraryId)) return false
    this.librariesScanning.push(libraryId)
    return true
  }
  isLibraryJobCanceled(libraryId: string) {
    return this.cancelLibraryScan.has(libraryId)
  }
  endLibraryJob(libraryId: string) {
    this.cancelLibraryScan.delete(libraryId)
    this.librariesScanning = this.librariesScanning.filter((id) => id !== libraryId)
  }

  /** Scans a whole library: new, changed and missing items. A changed metadata precedence forces a full rescan. */
  async scan(library: ScanLibrary, forceRescan = false) {
    const { ctx } = this
    if (this.isLibraryScanning(library.id)) {
      ctx.log.error(`[LibraryScanner] Already scanning ${library.id}`)
      return
    }
    if (!library.folders.length) {
      ctx.log.warn(`[LibraryScanner] Library has no folders to scan "${library.name}"`)
      return
    }
    this.syncRuntime()
    const precedence = library.settings.metadataPrecedence || DEFAULT_METADATA_PRECEDENCE
    const lastPrecedence: string[] = library.extraData.lastScanMetadataPrecedence || []
    if (library.mediaType === 'book' && precedence.join() !== lastPrecedence.join()) {
      ctx.log.info(`[LibraryScanner] Library metadata precedence changed since last scan. From [${lastPrecedence.join() || 'Unset'}] to [${precedence.join()}]`)
      forceRescan = true
    }

    const libraryScan = new LibraryScan(ctx.log, { id: library.id, name: library.name, mediaType: library.mediaType, folders: library.folders })
    this.librariesScanning.push(library.id)
    const task = ctx.tasks.createAndAddTask(
      'library-scan',
      { text: `Scanning "${library.name}" library`, key: 'MessageTaskScanningLibrary', subs: [library.name] },
      null,
      true,
      { libraryId: library.id, libraryName: library.name, libraryMediaType: library.mediaType }
    )
    ctx.log.info(`[LibraryScanner] Starting${forceRescan ? ' (forced)' : ''} library scan ${libraryScan.id} for ${library.name}`)

    try {
      const canceled = await this.scanLibrary(library, libraryScan, forceRescan)
      libraryScan.setComplete()
      ctx.log.info(`[LibraryScanner] Library scan "${libraryScan.id}" ${canceled ? 'canceled after' : 'completed in'} ${libraryScan.elapsedTimestamp} | ${libraryScan.resultStats}`)
      if (!canceled) {
        const set: string[] = ['lastScan = ?', 'lastScanVersion = ?']
        const values: unknown[] = [toDbDate(), COMPAT_SERVER_VERSION]
        if (library.mediaType === 'book') {
          set.push('extraData = ?')
          values.push(JSON.stringify({ ...library.extraData, lastScanMetadataPrecedence: precedence }))
        }
        ctx.db.prepare(`UPDATE libraries SET ${set.join(', ')}, updatedAt = ? WHERE id = ?`).run(...values, toDbDate(), library.id)
      }
      task.data.scanResults = libraryScan.scanResults
      if (canceled) task.setFinished({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
      else task.setFinished(null, true)
    } catch (err) {
      libraryScan.setComplete()
      const failedItem = libraryScan.failureItem ? ` while scanning ${libraryScan.failureItem}` : ''
      ctx.log.error({ err }, `[LibraryScanner] Library scan ${libraryScan.id} failed after ${libraryScan.elapsedTimestamp} | ${libraryScan.resultStats}${failedItem}.`)
      task.data.scanResults = libraryScan.scanResults
      task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
    }
    this.cancelLibraryScan.delete(library.id)
    this.librariesScanning = this.librariesScanning.filter((id) => id !== library.id)
    ctx.tasks.taskFinished(task)
    try {
      libraryScan.saveLog(ctx.config.metadataPath)
    } catch (err) {
      ctx.log.error({ err }, '[LibraryScan] Failed to save scan log')
    }
  }

  private shouldCancel(library: ScanLibrary, libraryScan: LibraryScan) {
    if (!this.cancelLibraryScan.has(library.id)) return false
    libraryScan.addLog(LogLevel.INFO, `Scan canceled. ${libraryScan.resultStats}`)
    return true
  }

  /** Returns true when the scan was canceled. */
  private async scanLibrary(library: ScanLibrary, libraryScan: LibraryScan, forceRescan: boolean): Promise<boolean> {
    const { ctx } = this
    const { db } = ctx
    let found: LibraryItemScanData[] = []
    for (const folder of library.folders) {
      const inFolder = await this.scanFolder(library, folder)
      libraryScan.addLog(LogLevel.INFO, `${inFolder.length} item data found in folder "${folder.path}"`)
      found = found.concat(inFolder)
    }
    if (this.shouldCancel(library, libraryScan)) return true

    const existingRows = db.prepare('SELECT * FROM libraryItems WHERE libraryId = ?').all(library.id) as LibraryItemRow[]
    if (this.shouldCancel(library, libraryScan)) return true

    const missingIds: string[] = []
    let updated: string[] = []
    for (const row of existingRows) {
      const existing = new ItemRecord(row)
      libraryScan.failureItem = scanItemFailureLabel(row.title, row.path)
      let data = found.find((d) => d.path === row.path)
      if (!data) {
        data = found.find((d) => d.ino === row.ino || itemToFileInoMatch(d, existing) || fileToItemInoMatch(existing, d))
        if (data) libraryScan.addLog(LogLevel.INFO, `Library item with path "${row.path}" was not found, but library item inode "${row.ino}" was found at path "${data.path}"`)
      }
      if (!data) {
        if (library.mediaType === 'podcast' && row.path && fs.existsSync(row.path)) {
          libraryScan.addLog(LogLevel.INFO, `Library item "${row.relPath}" folder exists but has no episodes`)
        } else {
          libraryScan.addLog(LogLevel.WARN, `Library Item "${row.path}" (inode: ${row.ino}) is missing`)
          libraryScan.resultsMissing++
          if (!existing.isMissing) {
            missingIds.push(row.id)
            existing.setBool('isMissing', true)
            existing.save(db)
            updated.push(row.id)
          }
        }
      } else {
        found = found.filter((d) => d !== data)
        const dataUpdated = data.checkLibraryItemData(db, existing, libraryScan)
        if (dataUpdated || forceRescan) {
          if (forceRescan || data.hasLibraryFileChanges || data.hasPathChange) {
            const { wasUpdated } = await this.rescanLibraryItemMedia(existing, data, library.settings, libraryScan)
            if (!forceRescan || wasUpdated) {
              libraryScan.resultsUpdated++
              updated.push(row.id)
            } else {
              libraryScan.addLog(LogLevel.DEBUG, `Library item "${row.relPath}" is up-to-date`)
            }
          } else {
            libraryScan.resultsUpdated++
            updated.push(row.id)
          }
        } else {
          libraryScan.addLog(LogLevel.DEBUG, `Library item "${row.relPath}" is up-to-date`)
        }
      }
      libraryScan.failureItem = null
      if (updated.length === 10) {
        emitItems(ctx, 'items_updated', updated)
        updated = []
      }
      if (this.shouldCancel(library, libraryScan)) return true
    }
    if (updated.length) emitItems(ctx, 'items_updated', updated)
    if (this.shouldCancel(library, libraryScan)) return true

    if (missingIds.length) {
      libraryScan.addLog(LogLevel.INFO, `Updating ${missingIds.length} library items missing`)
      db.prepare(`UPDATE libraryItems SET isMissing = 1, lastScan = ?, lastScanVersion = ?, updatedAt = ? WHERE id IN (${placeholders(missingIds.length)})`).run(
        toDbDate(),
        COMPAT_SERVER_VERSION,
        toDbDate(),
        ...missingIds
      )
    }
    if (this.shouldCancel(library, libraryScan)) return true

    let added: string[] = []
    for (const data of found) {
      libraryScan.failureItem = scanItemFailureLabel(data.mediaMetadata?.title, data.path)
      const id = await this.scanNewLibraryItem(data, library.settings, libraryScan)
      if (id) {
        added.push(id)
        libraryScan.resultsAdded++
      }
      libraryScan.failureItem = null
      if (added.length === 10) {
        emitItems(ctx, 'items_added', added)
        added = []
      }
      if (this.shouldCancel(library, libraryScan)) return true
    }
    if (added.length) emitItems(ctx, 'items_added', added)

    this.finalizeAuthorsAndSeriesFromScan(library.id, libraryScan)
    libraryScan.addLog(LogLevel.INFO, `Scan completed. ${libraryScan.resultStats}`)
    return false
  }

  /** What's in one library folder, grouped into items. */
  async scanFolder(library: ScanLibrary, folder: FolderRow): Promise<LibraryItemScanData[]> {
    const folderPath = fileUtils.filePathToPOSIX(folder.path)
    if (!fs.existsSync(folderPath)) {
      this.ctx.log.error(`[scandir] Invalid folder path does not exist "${folderPath}"`)
      return []
    }
    const fileItems = await fileUtils.recurseFiles(folderPath)
    const grouping = scandir.groupFileItemsIntoLibraryItemDirs(library.mediaType, fileItems, !!library.settings.audiobooksOnly)
    if (!Object.keys(grouping).length) {
      this.ctx.log.error(`Root path has no media folders: ${folderPath}`)
      return []
    }
    const items: LibraryItemScanData[] = []
    for (const itemPath in grouping) {
      let isFile = false
      let itemData: { mediaMetadata: any; path: string; relPath: string }
      let files: LibraryFileObj[]
      if (itemPath === grouping[itemPath]) {
        // A media file in the folder root: only the title comes from its name.
        itemData = { mediaMetadata: { title: path.basename(itemPath, path.extname(itemPath)) }, path: path.posix.join(folderPath, itemPath), relPath: itemPath }
        files = await scandir.buildLibraryFile(folderPath, [itemPath])
        isFile = true
      } else {
        itemData = scandir.getDataFromMediaDir(library.mediaType, folderPath, itemPath)
        files = await scandir.buildLibraryFile(itemData.path, grouping[itemPath] as string[])
      }
      const stats = await fileUtils.getFileTimestampsWithIno(itemData.path)
      if (!stats || !stats.ino) {
        this.ctx.log.warn(`[LibraryScanner] Library item folder "${itemData.path}" has no inode value`)
        continue
      }
      items.push(
        new LibraryItemScanData({
          libraryFolderId: folder.id,
          libraryId: folder.libraryId,
          mediaType: library.mediaType,
          ino: stats.ino,
          mtimeMs: stats.mtimeMs || 0,
          ctimeMs: stats.ctimeMs || 0,
          birthtimeMs: stats.birthtimeMs || 0,
          path: itemData.path,
          relPath: itemData.relPath,
          isFile,
          mediaMetadata: itemData.mediaMetadata || null,
          libraryFiles: files
        })
      )
    }
    return items
  }

  rescanLibraryItemMedia(existing: ItemRecord, data: LibraryItemScanData, settings: LibrarySettings, log: ScanLogger) {
    return existing.row.mediaType === 'book' ? this.books.rescanExistingBookLibraryItem(existing, data, settings, log) : this.podcasts.rescanExistingPodcastLibraryItem(existing, data, settings, log)
  }

  async scanNewLibraryItem(data: LibraryItemScanData, settings: LibrarySettings, log: ScanLogger) {
    const id = data.mediaType === 'book' ? await this.books.scanNewBookLibraryItem(data, settings, log) : await this.podcasts.scanNewPodcastLibraryItem(data, settings, log)
    if (id) log.addLog(LogLevel.INFO, `Created new library item "${data.relPath}" with id "${id}"`)
    return id
  }

  /** Rescans one item (POST /api/items/:id/scan, and the watcher). Returns a ScanResult. */
  async scanLibraryItem(itemId: string, details: { path?: string; relPath?: string; libraryFolderId?: string; isFile?: boolean } | null = null): Promise<ResultValue> {
    const { ctx } = this
    const existing = ItemRecord.load(ctx.db, itemId)
    if (!existing) {
      ctx.log.error(`[LibraryItemScanner] Library item not found "${itemId}"`)
      return ScanResult.NOTHING
    }
    const folderId = details?.libraryFolderId || existing.row.libraryFolderId || ''
    const library = loadScanLibrary(ctx, existing.row.libraryId, folderId)
    if (!library) {
      ctx.log.error(`[LibraryItemScanner] Library "${existing.row.libraryId}" not found for library item "${itemId}"`)
      return ScanResult.NOTHING
    }
    this.syncRuntime()
    const log = new ScanLogger(ctx.log, details?.relPath || existing.relPath)
    const itemPath = details?.path || fileUtils.filePathToPOSIX(existing.path)
    const data = await this.getLibraryItemScanData(itemPath, library, library.folders[0]!, details?.isFile || false)
    const dataUpdated = data.checkLibraryItemData(ctx.db, existing, log)
    const { wasUpdated } = await this.rescanLibraryItemMedia(existing, data, library.settings, log)
    if (dataUpdated || wasUpdated) {
      emitItem(ctx, 'item_updated', itemId)
      this.finalizeAuthorsAndSeriesFromScan(library.id, log)
      return ScanResult.UPDATED
    }
    log.addLog(LogLevel.DEBUG, 'Library item is up-to-date')
    return ScanResult.UPTODATE
  }

  /** Book counts for authors that gained or lost books, then authors and series the scan left empty. */
  finalizeAuthorsAndSeriesFromScan(libraryId: string, log: ScanLogger) {
    this.emitAuthorsNumBooksUpdated(libraryId, log)
    if (log.authorsRemovedFromBooks.length) checkRemoveAuthorsWithNoBooks(this.ctx, log.authorsRemovedFromBooks)
    if (log.seriesRemovedFromBooks.length) checkRemoveEmptySeries(this.ctx, log.seriesRemovedFromBooks)
  }

  emitAuthorsNumBooksUpdated(libraryId: string, log: ScanLogger) {
    if (!log.authorsNumBooksChangedIds.size) return
    const ids = [...log.authorsNumBooksChangedIds]
    log.authorsNumBooksChangedIds.clear()
    const rows = this.ctx.db
      .prepare(`SELECT authorId AS id, count(*) AS numBooks FROM bookAuthors WHERE authorId IN (${placeholders(ids.length)}) GROUP BY authorId`)
      .all(...ids) as { id: string; numBooks: number }[]
    if (!rows.length) return
    this.ctx.sockets.emitter('authors_num_books_updated', { libraryId, authors: rows })
  }

  async getLibraryItemScanData(itemPath: string, library: ScanLibrary, folder: FolderRow, isSingleMediaItem: boolean) {
    const folderPath = fileUtils.filePathToPOSIX(folder.path)
    const itemDir = itemPath.replace(folderPath, '').slice(1)
    let itemData: { path: string; relPath: string; mediaMetadata: any }
    let fileItems: { fullpath: string; path: string }[]
    if (isSingleMediaItem) {
      fileItems = [{ fullpath: itemPath, path: itemDir }]
      itemData = { path: itemPath, relPath: itemDir, mediaMetadata: { title: path.basename(itemDir, path.extname(itemDir)) } }
    } else {
      fileItems = await fileUtils.recurseFiles(itemPath)
      itemData = scandir.getDataFromMediaDir(library.mediaType, folderPath, itemDir)
    }
    const libraryFiles: LibraryFileObj[] = []
    for (const fileItem of fileItems) {
      if (this.shouldIgnoreFilePath(fileItem.fullpath)) {
        this.ctx.log.info(`[LibraryItemScanner] Skipping watcher pending file "${fileItem.fullpath}" during scan of library item path "${itemPath}"`)
        continue
      }
      const lf = new LibraryFile()
      await lf.setDataFromPath(fileItem.fullpath, fileItem.path)
      libraryFiles.push(lf)
    }
    const stats = (await fileUtils.getFileTimestampsWithIno(itemData.path)) || { ino: '', mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 }
    return new LibraryItemScanData({
      libraryFolderId: folder.id,
      libraryId: library.id,
      mediaType: library.mediaType,
      ino: stats.ino,
      mtimeMs: stats.mtimeMs || 0,
      ctimeMs: stats.ctimeMs || 0,
      birthtimeMs: stats.birthtimeMs || 0,
      path: itemData.path,
      relPath: itemData.relPath,
      isFile: isSingleMediaItem,
      mediaMetadata: itemData.mediaMetadata || null,
      libraryFiles
    })
  }

  /** A folder the watcher saw that may be a new item. Returns the new item's id, or null. */
  async scanPotentialNewLibraryItem(itemPath: string, library: ScanLibrary, folder: FolderRow, isSingleMediaItem: boolean) {
    const data = await this.getLibraryItemScanData(itemPath, library, folder, isSingleMediaItem)
    if (!data.libraryFiles.length) {
      this.ctx.log.info(`[LibraryItemScanner] Library item at path "${itemPath}" has no files - ignoring`)
      return null
    }
    const log = new ScanLogger(this.ctx.log, data.relPath)
    const id = await this.scanNewLibraryItem(data, library.settings, log)
    // The watcher path skips the full scan's clean-up, so book counts go out here.
    this.emitAuthorsNumBooksUpdated(library.id, log)
    return id
  }

  // ---------- Watcher ----------

  /** Scans the files the watcher saw change, one batch at a time. */
  async scanFilesChanged(fileUpdates: PendingFileUpdate[], pendingTask: Task) {
    const { ctx } = this
    if (!fileUpdates?.length) return
    if (this.scanningFilesChanged) {
      this.pendingFileUpdatesToScan.push([fileUpdates, pendingTask])
      ctx.log.debug(`[LibraryScanner] Already scanning files from watcher - file updates pushed to queue (size ${this.pendingFileUpdatesToScan.length})`)
      return
    }
    this.scanningFilesChanged = true
    this.syncRuntime()
    const results = { added: 0, updated: 0, removed: 0 }
    try {
      const groups: Record<string, { libraryId: string; folderId: string; fileUpdates: PendingFileUpdate[] }> = {}
      for (const f of fileUpdates) (groups[f.folderId] ??= { libraryId: f.libraryId, folderId: f.folderId, fileUpdates: [] }).fileUpdates.push(f)
      for (const folderId in groups) {
        const group = groups[folderId]!
        const library = loadScanLibrary(ctx, group.libraryId, folderId)
        if (!library) {
          ctx.log.error(`[LibraryScanner] Library "${group.libraryId}" not found in files changed ${group.libraryId}`)
          continue
        }
        const folder = library.folders[0]!
        const items = group.fileUpdates.map((u) => fileUtils.getFilePathItemFromFileUpdate(u))
        const updateGroup = scandir.groupFileItemsIntoLibraryItemDirs(library.mediaType, items, !!library.settings.audiobooksOnly, true)
        if (!Object.keys(updateGroup).length) {
          ctx.log.info(`[LibraryScanner] No important changes to scan for in folder "${folderId}"`)
          continue
        }
        const folderResults = await this.scanFolderUpdates(library, folder, updateGroup)
        for (const r of Object.values(folderResults)) {
          if (r === ScanResult.ADDED) results.added++
          else if (r === ScanResult.REMOVED) results.removed++
          else if (r === ScanResult.UPDATED) results.updated++
        }
      }
    } catch (err) {
      ctx.log.error({ err }, '[LibraryScanner] Failed to scan file changes')
    }
    const strs: string[] = []
    if (results.added) strs.push(`${results.added} added`)
    if (results.updated) strs.push(`${results.updated} updated`)
    if (results.removed) strs.push(`${results.removed} missing`)
    pendingTask.data.scanResults = { ...results, text: strs.length ? strs.join(', ') : 'No changes needed', elapsed: Date.now() - (pendingTask.startedAt ?? Date.now()) }
    pendingTask.setFinished(null, true)
    ctx.tasks.taskFinished(pendingTask)
    this.scanningFilesChanged = false
    const next = this.pendingFileUpdatesToScan.shift()
    if (next) void this.scanFilesChanged(...next)
  }

  private itemByPathPrefix(prefix: string) {
    return this.ctx.db.prepare("SELECT id, path FROM libraryItems WHERE path LIKE ? ESCAPE '\\' LIMIT 1").get(likePrefix(prefix + '/')) as { id: string; path: string } | undefined
  }

  private async scanFolderUpdates(library: ScanLibrary, folder: FolderRow, fileUpdateGroup: Record<string, string[] | string>) {
    const { ctx } = this
    const { db } = ctx
    const folderPath = fileUtils.filePathToPOSIX(folder.path)
    ctx.log.debug(`[Scanner] Scanning file update groups in folder "${folder.id}" of library "${library.name}"`)

    // First pass: files changed in a parent folder of an item are remapped to the item below it.
    for (const itemDir of Object.keys(fileUpdateGroup)) {
      if (isSingleMediaFile(fileUpdateGroup, itemDir)) continue
      const nested = (fileUpdateGroup[itemDir] as string[]).filter((b) => b.includes('/'))
      if (!nested.length) continue
      const firstNest = nested[0]!.split('/').shift()
      const altDir = `${itemDir}/${firstNest}`
      const child = this.itemByPathPrefix(path.posix.join(folderPath, itemDir))
      if (!child) continue
      if (this.itemByPathPrefix(path.posix.join(folderPath, altDir))) continue
      delete fileUpdateGroup[itemDir]
      fileUpdateGroup[altDir] = nested.map((f) => f.split('/').slice(1).join('/'))
      ctx.log.warn(`[LibraryScanner] Some files were modified in a parent directory of a library item "${child.path}" - ignoring`)
    }

    // Second pass: new, updated and removed items.
    const results: Record<string, ResultValue> = {}
    for (const itemDir in fileUpdateGroup) {
      const fullPath = path.posix.join(folderPath, itemDir)
      const dirParts = itemDir.split('/').slice(0, -1)
      const potentialDirs = [fullPath]
      for (let i = 0; i < dirParts.length; i++) {
        potentialDirs.push(
          path.posix.join(
            folderPath,
            itemDir
              .split('/')
              .slice(0, -1 - i)
              .join('/')
          )
        )
      }
      let existing = db.prepare(`SELECT * FROM libraryItems WHERE libraryId = ? AND path IN (${placeholders(potentialDirs.length)}) LIMIT 1`).get(library.id, ...potentialDirs) as
        | LibraryItemRow
        | undefined
      const details: { path?: string; relPath?: string; libraryFolderId?: string; isFile?: boolean } = {}
      if (!existing) {
        const single = isSingleMediaFile(fileUpdateGroup, itemDir)
        existing = (await this.findByItemIno(library.id, fullPath)) || (await this.findByItemToFileIno(library.id, fullPath, single)) || (await this.findByFileToItemIno(library.id, fullPath, single, fileUpdateGroup[itemDir] as string[]))
        if (existing) {
          existing.path = fullPath
          existing.relPath = itemDir
          details.path = fullPath
          details.relPath = itemDir
          details.libraryFolderId = folder.id
          details.isFile = single
        }
      }
      if (existing) {
        if (existing.path === fullPath && !fs.existsSync(fullPath)) {
          ctx.log.info(`[LibraryScanner] Scanning file update group and library item was deleted "${existing.title}" - marking as missing`)
          db.prepare('UPDATE libraryItems SET isMissing = 1, updatedAt = ? WHERE id = ?').run(toDbDate(), existing.id)
          emitItem(ctx, 'item_updated', existing.id)
          results[itemDir] = ScanResult.REMOVED
          continue
        }
        ctx.log.debug(`[LibraryScanner] Folder update for relative path "${itemDir}" is in library item "${existing.title}" with id "${existing.id}" - scan for updates`)
        try {
          results[itemDir] = await this.scanLibraryItem(existing.id, Object.keys(details).length ? details : null)
        } catch (err) {
          ctx.log.error(`[LibraryScanner] Failed while scanning ${scanItemFailureLabel(existing.title, existing.path)}`)
          throw err
        }
        continue
      } else if (library.settings.audiobooksOnly && !hasAudioFiles(fileUpdateGroup, itemDir)) {
        ctx.log.debug(`[LibraryScanner] Folder update for relative path "${itemDir}" has no audio files`)
        continue
      } else if (!fs.existsSync(fullPath)) {
        ctx.log.info(`[LibraryScanner] File update group "${itemDir}" does not exist - ignoring`)
        results[itemDir] = ScanResult.NOTHING
        continue
      }
      const childItem = this.itemByPathPrefix(fullPath)
      if (childItem) {
        ctx.log.warn(`[LibraryScanner] Files were modified in a parent directory of a library item "${childItem.path}" - ignoring`)
        results[itemDir] = ScanResult.NOTHING
        continue
      }
      ctx.log.debug(`[LibraryScanner] Folder update group must be a new item "${itemDir}" in library "${library.name}"`)
      let newId: string | null
      try {
        newId = await this.scanPotentialNewLibraryItem(fullPath, library, folder, isSingleMediaFile(fileUpdateGroup, itemDir))
      } catch (err) {
        ctx.log.error(`[LibraryScanner] Failed while scanning ${scanItemFailureLabel(null, fullPath)}`)
        throw err
      }
      if (newId) emitItem(ctx, 'item_added', newId)
      results[itemDir] = newId ? ScanResult.ADDED : ScanResult.NOTHING
    }
    return results
  }

  private async findByItemIno(libraryId: string, fullPath: string) {
    const ino = await fileUtils.getIno(fullPath)
    if (!ino) return undefined
    return this.ctx.db.prepare('SELECT * FROM libraryItems WHERE libraryId = ? AND ino = ? LIMIT 1').get(libraryId, ino) as LibraryItemRow | undefined
  }

  /** A single file moved in from another folder: its inode matches a file of an item. */
  private async findByItemToFileIno(libraryId: string, fullPath: string, isSingleMedia: boolean) {
    if (!isSingleMedia) return undefined
    const ino = await fileUtils.getIno(fullPath)
    if (!ino) return undefined
    return this.ctx.db
      .prepare(
        `SELECT * FROM libraryItems WHERE libraryId = ?
         AND (SELECT count(*) FROM json_each(libraryFiles) WHERE json_valid(json_each.value) AND json_each.value->>'$.ino' = ?) > 0 LIMIT 1`
      )
      .get(libraryId, ino) as LibraryItemRow | undefined
  }

  /** Files moved from the folder root into a folder: one of their inodes matches a single-file item. */
  private async findByFileToItemIno(libraryId: string, fullPath: string, isSingleMedia: boolean, itemFiles: string[]) {
    if (isSingleMedia) return undefined
    const inos: string[] = []
    for (const f of itemFiles) {
      const ino = await fileUtils.getIno(path.posix.join(fullPath, f))
      if (ino) inos.push(ino)
    }
    if (!inos.length) return undefined
    return this.ctx.db.prepare(`SELECT * FROM libraryItems WHERE libraryId = ? AND ino IN (${placeholders(inos.length)}) LIMIT 1`).get(libraryId, ...inos) as LibraryItemRow | undefined
  }
}

function itemToFileInoMatch(scanned: LibraryItemScanData, existing: ItemRecord) {
  return scanned.isFile && existing.libraryFiles.some((lf) => lf.ino === scanned.ino)
}
function fileToItemInoMatch(existing: ItemRecord, scanned: LibraryItemScanData) {
  return existing.isFile && scanned.libraryFiles.some((lf) => lf.ino === existing.row.ino)
}
function isSingleMediaFile(group: Record<string, string[] | string>, itemDir: string) {
  return itemDir === group[itemDir]
}
function hasAudioFiles(group: Record<string, string[] | string>, itemDir: string) {
  return isSingleMediaFile(group, itemDir) ? scandir.checkFilepathIsAudioFile(group[itemDir] as string) : (group[itemDir] as string[]).some((f) => scandir.checkFilepathIsAudioFile(f))
}
/** A LIKE pattern matching strings that start with `prefix` (Sequelize's Op.startsWith). */
function likePrefix(prefix: string) {
  return prefix.replace(/[\\%_]/g, (c) => `\\${c}`) + '%'
}

