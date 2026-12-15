// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's MiscController.handleUpload and FileSystemController
// (https://github.com/advplyr/audiobookshelf, after v2.38.0), GPL-3.0. Changes: Fastify routes and raw SQL.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Ctx } from '../../context.js'
import { moveFile, toPosix } from '../../covers.js'
import { sendStatus, sendText } from '../../http.js'
import { libraries } from '../../models/library.js'
import { canAccessItem, loadItem } from '../../models/media.js'
import { canAccessLibrary, canDelete, canUpdate, canUpload, isAdminOrUp } from '../../models/user.js'
import {
  PLAIN_TEXT_UPLOAD_ERRORS,
  UploadError,
  assertUploadDestination,
  createUploadDirectory,
  lookupUploadDirectory,
  notWritableUploadError,
  reserveUploadFile,
  rollbackFailedUpload,
  sanitizeFilename
} from '../../uploads.js'
import { readMultipart } from './items.js'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

export async function uploadRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx

  function respond(reply: FastifyReply, err: unknown) {
    if (err instanceof UploadError) {
      if (err.body) return reply.code(err.statusCode).send(err.body)
      const known = PLAIN_TEXT_UPLOAD_ERRORS.find((m) => m === err.message)
      return known ? reply.code(err.statusCode).type('text/plain; charset=utf-8').send(known) : sendStatus(reply, err.statusCode)
    }
    app.log.error({ err }, 'Upload failed')
    return sendStatus(reply, 500)
  }

  app.post('/upload', async (req, reply) => {
    // Checked before the body is read, as upstream's requireUploadPermission runs before the parser.
    if (!canUpload(req.user)) return sendStatus(reply, 403)
    if (!req.isMultipart()) return sendStatus(reply, 400)
    const { fields, files: fileMap } = await readMultipart(ctx, req, true)
    const files = Object.values(fileMap).flat()
    try {
      if (!files.length) return sendStatus(reply, 400)
      let { title, author, series, folder: folderId, library: libraryId } = fields as Record<string, string | undefined>
      if (!libraryId || !folderId || !title) return sendText(reply, 400, 'Invalid request body')
      const overwrite = fields.overwrite === 'true' || fields.overwrite === '1'
      if (overwrite && (!canUpdate(req.user) || !canDelete(req.user))) return sendStatus(reply, 403)
      if (!series) series = undefined
      if (!author) author = undefined
      const filenames = files.map((f) => sanitizeFilename(f.name))

      const library = libraries.byId(db, libraryId)
      if (!library) return sendText(reply, 404, 'Library not found')
      if (!canAccessLibrary(req.user, library.id)) return sendStatus(reply, 403)
      const folder = db.prepare('SELECT id, path FROM libraryFolders WHERE id = ? AND libraryId = ?').get(folderId, library.id) as { id: string; path: string } | undefined
      if (!folder) return sendText(reply, 404, 'Folder not found')
      const cleanTitle = sanitizeFilename(title)
      if (!cleanTitle) return sendText(reply, 400, 'Invalid upload path')
      const parents = library.mediaType === 'podcast' ? [] : ([author, series].map((p) => sanitizeFilename(p)).filter(Boolean) as string[])
      const outputDirectory = path.join(folder.path, ...parents, cleanTitle)

      let firstCreated: string | null = null
      let createdDir = true
      let existing = new Set<string>()
      try {
        const user = { canUpdate: canUpdate(req.user), canAccessItem: (id: string) => !!loadItem(db, id) && canAccessItem(req.user, loadItem(db, id)!) }
        const dest = assertUploadDestination(db, folder.path, outputDirectory, filenames, user, overwrite)
        createdDir = !dest.directoryExists
        existing = dest.existingFiles
        if (createdDir) firstCreated = createUploadDirectory(outputDirectory)
      } catch (err) {
        return respond(reply, err)
      }

      const created: string[] = []
      try {
        files.forEach((file, i) => {
          const target = path.join(outputDirectory, filenames[i] as string)
          if (!overwrite) {
            reserveUploadFile(target)
            created.push(target)
          } else if (!existing.has(filenames[i] as string)) created.push(target)
          moveFile(file.path, target)
        })
      } catch (err) {
        rollbackFailedUpload(outputDirectory, firstCreated, createdDir, created)
        if (err instanceof UploadError) return respond(reply, err)
        const notWritable = notWritableUploadError(err)
        return respond(reply, notWritable ?? err)
      }
      // The watcher picks the new folder up and scans it, as upstream.
      return sendStatus(reply, 200)
    } finally {
      for (const f of files) fs.rmSync(f.path, { force: true })
    }
  })

  app.get('/filesystem', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const q = req.query as { path?: string; level?: string }
    const rel = q.path
    const level = Number.isNaN(Number(q.level)) || q.level === undefined ? 0 : Number(q.level)
    if (rel && (!path.isAbsolute(rel) || !fs.existsSync(rel))) return sendText(reply, 400, 'Invalid "path" query string')
    const isWin = process.platform === 'win32'
    let directories: { path: string; dirname: string; level: number }[] = []
    if (isWin && !rel) {
      for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        const d = `${letter}:/`
        if (fs.existsSync(d)) directories.push({ path: d, dirname: d, level: 0 })
      }
    } else {
      const dir = rel || '/'
      try {
        for (const name of fs.readdirSync(dir)) {
          const full = path.join(dir, name)
          try {
            if (fs.lstatSync(full).isDirectory()) directories.push({ path: toPosix(full), dirname: name, level })
          } catch {
            // unreadable entries are skipped, as upstream
          }
        }
      } catch {
        directories = []
      }
    }
    const excluded = ['node_modules', 'client', 'server', '.git', 'static', 'build', 'dist', 'metadata', 'config', 'sys', 'proc', '.devcontainer', '.nyc_output', '.github', '.vscode'].map((d) =>
      toPosix(path.join(appRoot, d))
    )
    return { posix: !isWin, directories: directories.filter((d) => !excluded.includes(d.path)) }
  })

  app.post('/filesystem/pathexists', async (req, reply) => {
    if (!canUpload(req.user)) return sendStatus(reply, 403)
    const { directory, folderPath } = (req.body ?? {}) as Record<string, unknown>
    if (typeof directory !== 'string' || !directory.length || typeof folderPath !== 'string' || !folderPath.length) {
      return reply.code(400).send({ error: 'Invalid request body' })
    }
    const folder = db.prepare('SELECT path, libraryId FROM libraryFolders WHERE path = ? LIMIT 1').get(folderPath) as { path: string; libraryId: string } | undefined
    if (!folder) return sendStatus(reply, 404)
    if (!canAccessLibrary(req.user, folder.libraryId)) return sendStatus(reply, 403)
    try {
      const existing = lookupUploadDirectory(db, folder.path, path.join(folder.path, directory))
      return 'libraryItemTitle' in existing ? { exists: true, libraryItemTitle: existing.libraryItemTitle } : { exists: existing.exists }
    } catch (err) {
      if (err instanceof UploadError) return sendStatus(reply, err.statusCode)
      app.log.error({ err }, 'Failed to check if path exists')
      return sendStatus(reply, 500)
    }
  })
}
