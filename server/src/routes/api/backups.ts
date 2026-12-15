// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's BackupController and CacheController (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes in place of Express.
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { BackupError, type Backup } from '../../backups/manager.js'
import { purgeAllCache, purgeItemsCache } from '../../cache.js'
import type { Ctx } from '../../context.js'
import { toPosix } from '../../covers.js'
import { saveServerSettings } from '../../db/settings.js'
import { sendMediaFile } from '../../files.js'
import { sendStatus, sendText } from '../../http.js'
import { isAdminOrUp } from '../../models/user.js'
import { sanitizeFilename } from '../../uploads.js'
import { readMultipart } from './items.js'

export async function backupRoutes(app: FastifyInstance, ctx: Ctx) {
  const manager = ctx.backups
  const list = () => ({ backups: manager.backups.map((b) => b.toJSON()) })

  /** Upstream's middleware: admins only, and :id must name a known backup. */
  function guard(req: FastifyRequest, reply: FastifyReply): Backup | true | null {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[BackupController] Non-admin user "${req.user.username}" attempting to access backups`)
      sendStatus(reply, 403)
      return null
    }
    const id = (req.params as { id?: string }).id
    if (id) {
      const backup = manager.backups.find((b) => b.id === id)
      if (!backup) {
        sendStatus(reply, 404)
        return null
      }
      return backup
    }
    return true
  }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BackupError) return sendText(reply, err.status, err.message)
    throw err
  }

  app.get('/backups', async (req, reply) => {
    if (!guard(req, reply)) return reply
    return { ...list(), backupLocation: manager.backupPath, backupPathEnvSet: manager.backupPathEnvSet }
  })

  app.post('/backups', async (req, reply) => {
    if (!guard(req, reply)) return reply
    if (!(await manager.runBackup())) return sendStatus(reply, 500)
    return list()
  })

  app.delete<{ Params: { id: string } }>('/backups/:id', async (req, reply) => {
    const backup = guard(req, reply)
    if (!backup) return reply
    await manager.removeBackup(backup as Backup)
    return list()
  })

  app.post('/backups/upload', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const { files } = req.isMultipart() ? await readMultipart(ctx, req) : { files: {} as Awaited<ReturnType<typeof readMultipart>>['files'] }
    const file = files.file?.[0]
    for (const f of Object.values(files).flat()) if (f !== file) fs.rmSync(f.path, { force: true })
    if (!file) {
      app.log.error('[BackupController] Upload backup invalid')
      return sendStatus(reply, 500)
    }
    try {
      await manager.uploadBackup(file.path, file.name, sanitizeFilename(file.name) || file.name)
    } catch (err) {
      return fail(reply, err)
    }
    return list()
  })

  app.patch('/backups/path', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const body = (req.body ?? {}) as { path?: unknown }
    if (!body.path || !(body.path as { trim?: () => string }).trim?.()) {
      app.log.error('[BackupController] Update backup path invalid')
      return sendText(reply, 400, 'Invalid request body. Must include path.')
    }
    const newPath = toPosix(path.resolve(body.path as string))
    if (newPath === toPosix(manager.backupPath)) return sendText(reply, 200, 'Backup path unchanged')
    app.log.info(`[BackupController] Updating backup path to "${newPath}" from "${manager.backupPath}"`)
    if (process.env.BACKUP_PATH) app.log.warn('[BackupController] Backup path is set in environment variable BACKUP_PATH. Backup path will be reverted on server restart.')
    try {
      if (!fs.existsSync(newPath)) fs.mkdirSync(newPath)
    } catch (err) {
      app.log.error({ err }, `[BackupController] updatePath: Failed to ensure backup path "${newPath}"`)
      return sendText(reply, 400, `Invalid backup path "${body.path}"`)
    }
    const settings = ctx.settings()
    settings.backupPath = newPath
    saveServerSettings(ctx.db, settings)
    await manager.reload()
    return sendStatus(reply, 200)
  })

  app.get<{ Params: { id: string } }>('/backups/:id/download', async (req, reply) => {
    const backup = guard(req, reply)
    if (!backup) return reply
    const b = backup as Backup
    if (process.env.USE_X_ACCEL) return sendMediaFile(reply, b.fullPath!)
    reply.header('content-disposition', 'attachment; filename=' + b.filename)
    return reply.sendFile(path.basename(b.fullPath!), path.dirname(b.fullPath!), { dotfiles: 'allow' })
  })

  app.get<{ Params: { id: string } }>('/backups/:id/apply', async (req, reply) => {
    const backup = guard(req, reply)
    if (!backup) return reply
    try {
      await manager.applyBackup(backup as Backup)
    } catch (err) {
      return fail(reply, err)
    }
    sendStatus(reply, 200)
    // Every client reloads.
    ctx.sockets.emitter('backup_applied')
    return reply
  })

  app.post('/cache/purge', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    await purgeAllCache(ctx)
    return sendStatus(reply, 200)
  })

  app.post('/cache/items/purge', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    await purgeItemsCache(ctx)
    return sendStatus(reply, 200)
  })
}
