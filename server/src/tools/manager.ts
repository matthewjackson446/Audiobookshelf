// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's AbMergeManager and AudioMetadataManager (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Changes: items as loaded by models/media.
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import type { LoadedBook, LoadedItem } from '../models/media.js'
import { Task, type TaskString } from '../scanner/tasks.js'
import { addCoverAndMetadataToFile, copyToExisting, ffMetadataObject, generateFFMetadata, isWritable, mergeAudioFiles, TrackProgressMonitor, type FfmpegRun } from './ffmpeg.js'

const includedAudioFiles = (b: LoadedBook) => b.audioFiles.filter((af) => !af.exclude)
const itemDir = (item: LoadedItem) => (item.row.isFile ? path.dirname(item.row.path ?? '') : (item.row.path ?? ''))

/** POST /api/tools/item/:id/encode-m4b: one m4b from a book's tracks, which go to the item cache. */
export class AbMergeManager {
  private pending: { id: string; task: Task; ffmpeg?: FfmpegRun }[] = []

  constructor(private readonly ctx: Ctx) {}

  private get itemsCacheDir() {
    return path.join(this.ctx.config.metadataPath, 'cache', 'items')
  }

  getPendingTaskByLibraryItemId(libraryItemId: string) {
    return this.pending.find((t) => t.task.data.libraryItemId === libraryItemId)
  }

  cancelEncode(task: Task) {
    task.setFailed({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
    return this.removeTask(task, true)
  }

  async startAudiobookMerge(userId: string, item: LoadedItem, options: Record<string, unknown> = {}) {
    const media = item.media as LoadedBook
    const files = includedAudioFiles(media)
    const itemPath = item.row.path ?? ''
    const baseName = item.row.isFile ? path.basename(itemPath, path.extname(itemPath)) : path.basename(itemPath)
    const targetFilename = baseName + '.m4b'
    const itemCachePath = path.join(this.itemsCacheDir, item.row.id)
    const libraryItemDir = itemDir(item)
    const task = new Task()
    task.setData(
      'encode-m4b',
      { text: 'Encoding M4b', key: 'MessageTaskEncodingM4b' },
      { text: `Encoding audiobook "${media.row.title}" into a single m4b file.`, key: 'MessageTaskEncodingM4bDescription', subs: [media.row.title ?? ''] },
      false,
      {
        libraryItemId: item.row.id,
        libraryItemDir,
        userId,
        originalTrackPaths: files.map((t) => t.metadata.path),
        inos: files.map((f) => f.ino),
        tempFilepath: path.join(itemCachePath, targetFilename),
        targetFilename,
        targetFilepath: path.join(libraryItemDir, targetFilename),
        itemCachePath,
        ffmetadataObject: ffMetadataObject(media, 1),
        chapters: (media.chapters as object[] | undefined)?.map((c) => ({ ...c })),
        coverPath: media.row.coverPath,
        ffmetadataPath: path.join(itemCachePath, 'ffmetadata.txt'),
        duration: media.row.duration,
        encodeOptions: options
      }
    )
    this.ctx.tasks.addTask(task)
    this.ctx.log.info(`Start m4b encode for ${item.row.id} - TaskId: ${task.id}`)
    fs.mkdirSync(itemCachePath, { recursive: true })
    void this.runAudiobookMerge(item, task, options)
  }

  private fail(task: Task, message: TaskString) {
    task.setFailed(message)
    return this.removeTask(task, true)
  }

  private async runAudiobookMerge(item: LoadedItem, task: Task, options: Record<string, unknown>) {
    const d = task.data as any
    const { sockets } = this.ctx
    const files = includedAudioFiles(item.media as LoadedBook)
    if (!(await isWritable(d.libraryItemDir))) {
      this.ctx.log.error(`[AbMergeManager] Target directory is not writable: ${d.libraryItemDir}`)
      return this.fail(task, { text: 'Target directory is not writable', key: 'MessageTaskTargetDirectoryNotWritable' })
    }
    try {
      fs.writeFileSync(d.ffmetadataPath, generateFFMetadata(d.ffmetadataObject, d.chapters))
    } catch {
      this.ctx.log.error(`[AudioMetadataManager] Failed to write ffmetadata file for audiobook "${d.libraryItemId}"`)
      return this.fail(task, { text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' })
    }
    const entry: { id: string; task: Task; ffmpeg?: FfmpegRun } = { id: task.id, task }
    this.pending.push(entry)

    const encodeFraction = 0.95
    const embedFraction = 1 - encodeFraction
    const libraryItemId = item.row.id
    try {
      const monitor = new TrackProgressMonitor(
        files.map((t) => t.duration),
        (i) => sockets.adminEmitter('track_started', { libraryItemId, ino: d.inos[i] }),
        (i, inTrack, total) => {
          sockets.adminEmitter('track_progress', { libraryItemId, ino: d.inos[i], progress: inTrack })
          sockets.adminEmitter('task_progress', { libraryItemId, progress: total * encodeFraction })
        },
        (i) => sockets.adminEmitter('track_finished', { libraryItemId, ino: d.inos[i] })
      )
      entry.ffmpeg = mergeAudioFiles(this.ctx.config.ffmpegPath, files, d.duration, d.itemCachePath, d.tempFilepath, options, (p) => monitor.update(p))
      await entry.ffmpeg.promise
      delete entry.ffmpeg
      monitor.finish()
    } catch (err) {
      if ((err as Error).message === 'FFMPEG_CANCELED') this.ctx.log.info(`[AbMergeManager] Task cancelled ${task.id}`)
      else {
        this.ctx.log.error({ err }, '[AbMergeManager] mergeAudioFiles failed')
        await this.fail(task, { text: 'Failed to merge audio files', key: 'MessageTaskFailedToMergeAudioFiles' })
      }
      return
    }

    try {
      entry.ffmpeg = addCoverAndMetadataToFile(
        this.ctx.config.ffmpegPath,
        { audioFilePath: d.tempFilepath, coverFilePath: d.coverPath, metadataFilePath: d.ffmetadataPath, track: 1, mimeType: 'audio/mp4' },
        (p) => sockets.adminEmitter('task_progress', { libraryItemId, progress: 100 * encodeFraction + p * embedFraction })
      )
      await entry.ffmpeg.promise
      delete entry.ffmpeg
    } catch (err) {
      if ((err as Error).message === 'FFMPEG_CANCELED') this.ctx.log.info(`[AbMergeManager] Task cancelled ${task.id}`)
      else {
        this.ctx.log.error({ err }, `[AbMergeManager] Failed to embed metadata in file "${d.tempFilepath}"`)
        const name = path.basename(d.tempFilepath)
        await this.fail(task, { text: `Failed to embed metadata in file ${name}`, key: 'MessageTaskFailedToEmbedMetadataInFile', subs: [name] })
      }
      return
    }

    // The original tracks go to the item cache: the first copied (its file becomes the m4b), the rest moved.
    for (const [index, trackPath] of (d.originalTrackPaths as string[]).entries()) {
      let moveTo = path.join(d.itemCachePath, path.basename(trackPath))
      if (d.tempFilepath === moveTo) {
        const ext = path.extname(d.tempFilepath)
        moveTo = path.join(d.itemCachePath, path.basename(d.tempFilepath, ext) + '.backup' + ext)
      }
      try {
        if (index === 0) await fs.promises.copyFile(trackPath, moveTo)
        else await fs.promises.rename(trackPath, moveTo).catch(async () => {
          await fs.promises.copyFile(trackPath, moveTo)
          await fs.promises.rm(trackPath, { force: true })
        })
      } catch (err) {
        this.ctx.log.error({ err }, `[AbMergeManager] Failed to move track "${trackPath}" to "${moveTo}"`)
      }
    }

    // The m4b takes the first track's file (keeping its permissions), renamed.
    try {
      await copyToExisting(d.tempFilepath, d.originalTrackPaths[0])
      await fs.promises.rename(d.originalTrackPaths[0], d.targetFilepath)
      await fs.promises.rm(d.tempFilepath, { force: true })
    } catch (err) {
      this.ctx.log.error({ err }, `[AbMergeManager] Failed to move m4b from ${d.tempFilepath} to ${d.targetFilepath}`)
      return this.fail(task, { text: 'Failed to move m4b file', key: 'MessageTaskFailedToMoveM4bFile' })
    }
    await fs.promises.rm(d.ffmetadataPath, { force: true })
    task.setFinished()
    await this.removeTask(task, false)
    this.ctx.log.info(`[AbMergeManager] Ab task finished ${task.id}`)
  }

  private async removeTask(task: Task, removeTempFilepath: boolean) {
    this.ctx.log.info('[AbMergeManager] Removing task ' + task.id)
    const entry = this.pending.find((p) => p.id === task.id)
    if (entry) {
      this.pending = this.pending.filter((p) => p.id !== task.id)
      if (entry.ffmpeg) {
        this.ctx.log.warn(`[AbMergeManager] Killing ffmpeg process for task ${task.id}`)
        entry.ffmpeg.kill()
        entry.ffmpeg.promise.catch(() => {})
        // Wait for ffmpeg to exit, so the output file is unlocked.
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    if (removeTempFilepath) {
      const d = task.data as any
      await fs.promises.rm(d.tempFilepath, { force: true }).catch(() => {})
      await fs.promises.rm(d.ffmetadataPath, { force: true }).catch(() => {})
    }
    this.ctx.tasks.taskFinished(task)
  }

  close() {
    for (const p of this.pending) p.ffmpeg?.kill()
  }
}

/** POST /api/tools/item/:id/embed-metadata and the batch: tags and cover written into each audio file, one item at a time. */
export class AudioMetadataManager {
  private readonly MAX_CONCURRENT_TASKS = 1
  private running: Task[] = []
  private queued: Task[] = []

  constructor(private readonly ctx: Ctx) {}

  getQueuedTaskData() {
    return this.queued.map((t) => t.data)
  }

  getIsLibraryItemQueuedOrProcessing(libraryItemId: string) {
    return this.queued.some((t) => t.data.libraryItemId === libraryItemId) || this.running.some((t) => t.data.libraryItemId === libraryItemId)
  }

  handleBatchEmbed(userId: string, items: LoadedItem[], options: { forceEmbedChapters?: boolean; backup?: boolean }) {
    for (const item of items) this.updateMetadataForItem(userId, item, options)
  }

  updateMetadataForItem(userId: string, item: LoadedItem, options: { forceEmbedChapters?: boolean; backup?: boolean } = {}) {
    const forceEmbedChapters = !!options.forceEmbedChapters
    const backupFiles = !!options.backup
    const media = item.media as LoadedBook
    const audioFiles = includedAudioFiles(media)
    const itemCachePath = path.join(this.ctx.config.metadataPath, 'cache', 'items', item.row.id)
    // Chapters only for single-file books, unless forced.
    const chapters = audioFiles.length == 1 || forceEmbedChapters ? ((media.chapters ?? []) as object[]).map((c) => ({ ...c })) : null
    let mimeType: string | null = audioFiles[0]!.mimeType ?? null
    if (audioFiles.some((a) => a.mimeType !== mimeType)) mimeType = null
    const task = new Task()
    task.setData(
      'embed-metadata',
      { text: 'Embedding Metadata', key: 'MessageTaskEmbeddingMetadata' },
      { text: `Embedding metadata in audiobook "${media.row.title}".`, key: 'MessageTaskEmbeddingMetadataDescription', subs: [media.row.title ?? ''] },
      false,
      {
        libraryItemId: item.row.id,
        libraryItemDir: itemDir(item),
        userId,
        audioFiles: audioFiles.map((af) => ({
          index: af.index,
          ino: af.ino,
          filename: af.metadata.filename,
          path: af.metadata.path,
          cachePath: path.join(itemCachePath, af.metadata.filename),
          duration: af.duration
        })),
        coverPath: media.row.coverPath,
        metadataObject: ffMetadataObject(media, audioFiles.length),
        itemCachePath,
        chapters,
        mimeType,
        options: { forceEmbedChapters, backupFiles },
        duration: media.row.duration
      }
    )
    if (this.running.length >= this.MAX_CONCURRENT_TASKS) {
      this.ctx.log.info(`[AudioMetadataManager] Queueing embed metadata for audiobook "${media.row.title}"`)
      this.ctx.sockets.adminEmitter('metadata_embed_queue_update', { libraryItemId: item.row.id, queued: true })
      this.queued.push(task)
    } else void this.runMetadataEmbed(task)
  }

  private async runMetadataEmbed(task: Task) {
    this.running.push(task)
    this.ctx.tasks.addTask(task)
    const d = task.data as any
    const { sockets } = this.ctx
    const fail = (message: TaskString) => {
      task.setFailed(message)
      this.handleTaskFinished(task)
    }
    if (!(await isWritable(d.libraryItemDir))) {
      this.ctx.log.error(`[AudioMetadataManager] Target directory is not writable: ${d.libraryItemDir}`)
      return fail({ text: 'Target directory is not writable', key: 'MessageTaskTargetDirectoryNotWritable' })
    }
    for (const af of d.audioFiles) {
      try {
        await fs.promises.access(af.path, fs.constants.W_OK)
      } catch {
        const name = path.basename(af.path)
        return fail({ text: `Audio file "${name}" is not writable`, key: 'MessageTaskAudioFileNotWritable', subs: [name] })
      }
    }
    let cacheDirCreated = false
    if (!fs.existsSync(d.itemCachePath)) {
      try {
        fs.mkdirSync(d.itemCachePath, { recursive: true })
        cacheDirCreated = true
      } catch {
        return fail({ text: 'Failed to create cache directory', key: 'MessageTaskFailedToCreateCacheDirectory' })
      }
    }
    const ffmetadataPath = path.join(d.itemCachePath, 'ffmetadata.txt')
    try {
      fs.writeFileSync(ffmetadataPath, generateFFMetadata(d.metadataObject, d.chapters))
    } catch {
      this.ctx.log.error(`[AudioMetadataManager] Failed to write ffmetadata file for audiobook "${d.libraryItemId}"`)
      return fail({ text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' })
    }

    let cumulative = 0
    for (const af of d.audioFiles) {
      const relative = af.duration / d.duration
      sockets.adminEmitter('track_started', { libraryItemId: d.libraryItemId, ino: af.ino })
      if (d.options.backupFiles) {
        try {
          await fs.promises.copyFile(af.path, path.join(d.itemCachePath, af.filename))
        } catch (err) {
          this.ctx.log.error({ err }, `[AudioMetadataManager] Failed to backup audio file "${af.path}"`)
          const name = path.basename(af.path)
          return fail({ text: `Failed to backup audio file "${name}"`, key: 'MessageTaskFailedToBackupAudioFile', subs: [name] })
        }
      }
      try {
        await addCoverAndMetadataToFile(
          this.ctx.config.ffmpegPath,
          { audioFilePath: af.path, coverFilePath: d.coverPath, metadataFilePath: ffmetadataPath, track: af.index, mimeType: d.mimeType },
          (progress) => {
            sockets.adminEmitter('task_progress', { libraryItemId: d.libraryItemId, progress: cumulative + progress * relative })
            sockets.adminEmitter('track_progress', { libraryItemId: d.libraryItemId, ino: af.ino, progress })
          }
        ).promise
        this.ctx.log.info(`[AudioMetadataManager] Successfully tagged audio file "${af.path}"`)
      } catch (err) {
        this.ctx.log.error({ err }, `[AudioMetadataManager] Failed to tag audio file "${af.path}"`)
        const name = path.basename(af.path)
        return fail({ text: `Failed to embed metadata in file "${name}"`, key: 'MessageTaskFailedToEmbedMetadataInFile', subs: [name] })
      }
      sockets.adminEmitter('track_finished', { libraryItemId: d.libraryItemId, ino: af.ino })
      cumulative += relative * 100
    }
    if (!d.options.backupFiles) {
      if (cacheDirCreated) await fs.promises.rm(d.itemCachePath, { recursive: true, force: true })
      else await fs.promises.rm(ffmetadataPath, { force: true })
    }
    task.setFinished()
    this.handleTaskFinished(task)
  }

  private handleTaskFinished(task: Task) {
    this.ctx.tasks.taskFinished(task)
    this.running = this.running.filter((t) => t.id !== task.id)
    if (this.running.length < this.MAX_CONCURRENT_TASKS && this.queued.length) {
      const next = this.queued.shift()!
      this.ctx.sockets.emitter('metadata_embed_queue_update', { libraryItemId: next.data.libraryItemId, queued: false })
      void this.runMetadataEmbed(next)
    }
  }
}
