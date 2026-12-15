// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's ToolsController (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes in place of Express.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus, sendText } from '../../http.js'
import { canAccessItem, loadItem, type LoadedItem } from '../../models/media.js'
import { isAdminOrUp } from '../../models/user.js'

const hasAudioTracks = (item: LoadedItem) => item.media.kind === 'book' && item.media.audioFiles.some((af) => !af.exclude)

export async function toolRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Upstream's middleware: admins only; :id must be an item the user can see. */
  function guard(req: FastifyRequest, reply: FastifyReply): LoadedItem | true | null {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[LibraryItemController] Non-root user "${req.user.username}" attempted to access tools route`)
      sendStatus(reply, 403)
      return null
    }
    const id = (req.params as { id?: string }).id
    if (id) {
      const item = loadItem(ctx.db, id)
      if (!item) return void sendStatus(reply, 404), null
      if (!canAccessItem(req.user, item)) return void sendStatus(reply, 403), null
      return item
    }
    return true
  }

  const embedOptions = (q: Record<string, string | undefined>) => ({ forceEmbedChapters: q.forceEmbedChapters === '1', backup: q.backup === '1' })

  app.post<{ Params: { id: string } }>('/tools/item/:id/encode-m4b', async (req, reply) => {
    const item = guard(req, reply) as LoadedItem | null
    if (!item) return reply
    const id = req.params.id
    if (item.row.isMissing || item.row.isInvalid) {
      app.log.error(`[MiscController] encodeM4b: library item not found or invalid ${id}`)
      return sendText(reply, 404, 'Audiobook not found')
    }
    if (item.media.kind !== 'book') return sendText(reply, 400, 'Invalid library item: not a book')
    if (!hasAudioTracks(item)) return sendText(reply, 400, 'Invalid audiobook: no audio tracks')
    if (ctx.abMerge.getPendingTaskByLibraryItemId(item.row.id)) return sendText(reply, 400, 'Audiobook is already processing')
    const options = (req.query ?? {}) as Record<string, unknown>
    app.log.info(`[ToolsController] encodeM4b: Starting audiobook merge for "${item.media.row.title}" with options: ${JSON.stringify(options)}`)
    void ctx.abMerge.startAudiobookMerge(req.user.id, item, options)
    return sendStatus(reply, 200)
  })

  app.delete<{ Params: { id: string } }>('/tools/item/:id/encode-m4b', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const pending = ctx.abMerge.getPendingTaskByLibraryItemId(req.params.id)
    if (!pending) return sendStatus(reply, 404)
    await ctx.abMerge.cancelEncode(pending.task)
    return sendStatus(reply, 200)
  })

  app.post<{ Params: { id: string }; Querystring: Record<string, string> }>('/tools/item/:id/embed-metadata', async (req, reply) => {
    const item = guard(req, reply) as LoadedItem | null
    if (!item) return reply
    if (item.row.isMissing || !hasAudioTracks(item) || item.media.kind !== 'book') {
      app.log.error('[ToolsController] Invalid library item')
      return sendStatus(reply, 400)
    }
    if (ctx.audioMetadata.getIsLibraryItemQueuedOrProcessing(item.row.id)) return sendText(reply, 400, 'Library item is already in queue or processing')
    ctx.audioMetadata.updateMetadataForItem(req.user.id, item, embedOptions(req.query))
    return sendStatus(reply, 200)
  })

  app.post<{ Querystring: Record<string, string> }>('/tools/batch/embed-metadata', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const ids = (((req.body ?? {}) as { libraryItemIds?: unknown }).libraryItemIds as string[]) || []
    if (!ids.length) return sendText(reply, 400, 'Invalid request payload')
    const items: LoadedItem[] = []
    for (const id of ids) {
      const item = loadItem(ctx.db, id)
      if (!item) return sendStatus(reply, 404)
      if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
      if (item.row.isMissing || !hasAudioTracks(item) || item.media.kind !== 'book') return sendStatus(reply, 400)
      if (ctx.audioMetadata.getIsLibraryItemQueuedOrProcessing(id)) return sendText(reply, 400, 'Library item is already in queue or processing')
      items.push(item)
    }
    ctx.audioMetadata.handleBatchEmbed(req.user.id, items, embedOptions(req.query))
    return sendStatus(reply, 200)
  })
}
