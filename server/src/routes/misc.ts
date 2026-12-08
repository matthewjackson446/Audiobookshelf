import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.js'
import { authFormData, hasRootUser } from '../db/settings.js'
import { COMPAT_SERVER_VERSION, SHELF_SERVER_VERSION } from '../version.js'

/** /status, /ping and /healthcheck, matching the official server. */
export async function miscRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/status', async () => {
    const settings = ctx.settings()
    const isInit = hasRootUser(ctx.db)
    return {
      app: 'audiobookshelf',
      serverVersion: COMPAT_SERVER_VERSION,
      isInit,
      language: settings.language,
      authMethods: settings.authActiveAuthMethods,
      authFormData: authFormData(settings),
      // Addition: lets clients tell this server apart from the official one.
      shelfServerVersion: SHELF_SERVER_VERSION,
      ...(isInit ? {} : { ConfigPath: ctx.config.configPath, MetadataPath: ctx.config.metadataPath })
    }
  })

  app.get('/ping', async () => ({ success: true }))

  app.get('/healthcheck', async (_req, reply) => reply.type('text/plain').send('OK'))
}
