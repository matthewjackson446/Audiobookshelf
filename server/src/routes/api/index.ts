import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { bearerToken, sendStatus } from '../../http.js'
import { apiKeyRoutes } from './apiKeys.js'
import { collectionRoutes } from './collections.js'
import { entityRoutes } from './entities.js'
import { itemRoutes } from './items.js'
import { libraryAdminRoutes } from './libraryAdmin.js'
import { metadataAdminRoutes } from './metadataAdmin.js'
import { metadataRoutes } from './metadata.js'
import { backupRoutes } from './backups.js'
import { notificationRoutes } from './notifications.js'
import { toolRoutes } from './tools.js'
import { feedRoutes } from './feeds.js'
import { shareRoutes } from './shares.js'
import { uploadRoutes } from './uploads.js'
import { miscRoutes } from './misc.js'
import { userRoutes } from './users.js'
import { libraryRoutes } from './libraries.js'
import { meRoutes } from './me.js'
import { playRoutes } from './play.js'
import { podcastRoutes } from './podcasts.js'
import { sessionRoutes } from './sessions.js'
import { reviewRoutes } from './review.js'

/** GET requests for covers and author images need no token, as upstream (they are used in <img> tags). */
const PUBLIC_GET = [/^\/api\/items\/[^/]+\/cover$/, /^\/api\/authors\/[^/]+\/image$/]

/** Everything under /api: authenticates the request, then the route modules. */
export async function apiRoutes(app: FastifyInstance, ctx: Ctx) {
  app.decorateRequest('user', null as never)

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0]!.slice(ctx.config.routerBasePath.length)
    if (req.method === 'GET' && PUBLIC_GET.some((re) => re.test(path))) return
    const result = ctx.tokens.authenticate(bearerToken(req))
    if ('error' in result) return sendStatus(reply, 401)
    req.user = result.user
  })

  await app.register(meRoutes, ctx)
  await app.register(backupRoutes, ctx)
  await app.register(notificationRoutes, ctx)
  await app.register(toolRoutes, ctx)
  await app.register(apiKeyRoutes, ctx)
  await app.register(libraryRoutes, ctx)
  await app.register(entityRoutes, ctx)
  await app.register(itemRoutes, ctx)
  await app.register(libraryAdminRoutes, ctx)
  await app.register(metadataAdminRoutes, ctx)
  await app.register(uploadRoutes, ctx)
  await app.register(collectionRoutes, ctx)
  await app.register(userRoutes, ctx)
  await app.register(miscRoutes, ctx)
  await app.register(playRoutes, ctx)
  await app.register(sessionRoutes, ctx)
  await app.register(reviewRoutes, ctx)
  await app.register(podcastRoutes, ctx)
  await app.register(metadataRoutes, ctx)
  await app.register(feedRoutes, ctx)
  await app.register(shareRoutes, ctx)
}
