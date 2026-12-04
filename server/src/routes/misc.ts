import type { FastifyInstance } from 'fastify'
import type { Config } from '../config.js'
import type { Db } from '../db/index.js'
import { getServerSettings, hasRootUser } from '../db/settings.js'
import { COMPAT_SERVER_VERSION, SHELF_SERVER_VERSION } from '../version.js'

/** /status, /ping and /healthcheck, matching the official server. */
export async function miscRoutes(app: FastifyInstance, opts: { db: Db; config: Config }) {
  const { db, config } = opts

  app.get('/status', async () => {
    const settings = getServerSettings(db)
    const isInit = hasRootUser(db)
    return {
      app: 'audiobookshelf',
      serverVersion: COMPAT_SERVER_VERSION,
      isInit,
      language: settings.language,
      authMethods: settings.authActiveAuthMethods,
      authFormData: settings.authFormData ?? {},
      // Addition: lets clients tell this server apart from the official one.
      shelfServerVersion: SHELF_SERVER_VERSION,
      ...(isInit ? {} : { ConfigPath: config.configPath, MetadataPath: config.metadataPath })
    }
  })

  app.get('/ping', async (req) => {
    req.log.info('Received ping')
    return { success: true }
  })

  app.get('/healthcheck', async (_req, reply) => reply.type('text/plain').send('OK'))
}
