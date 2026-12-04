import Fastify, { type FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import { miscRoutes } from './routes/misc.js'

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? (config.isDev ? 'debug' : 'info') },
    // Clients send large progress-sync and upload bodies.
    bodyLimit: 50 * 1024 * 1024,
    trustProxy: true
  })

  await app.register(
    async (scoped) => {
      await scoped.register(miscRoutes, { db, config })
    },
    { prefix: config.routerBasePath }
  )

  return app
}
