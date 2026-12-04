import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { TokenManager } from './auth/tokens.js'
import type { Config } from './config.js'
import { createSettingsReader, type Ctx } from './context.js'
import type { Db } from './db/index.js'
import { PlaybackManager } from './playback/manager.js'
import { apiRoutes } from './routes/api/index.js'
import { hlsRoutes, publicRoutes } from './routes/playback.js'
import { authRoutes } from './routes/auth.js'
import { miscRoutes } from './routes/misc.js'
import { SocketHub } from './socket.js'

export interface App {
  app: FastifyInstance
  ctx: Ctx
}

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<App> {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? (config.isDev ? 'debug' : 'info') },
    // Clients send large progress-sync and upload bodies.
    bodyLimit: 50 * 1024 * 1024,
    trustProxy: true
  })

  // Clients send `Content-Type: application/json` with an empty body on some POSTs; Express accepts that.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '' || body === undefined) return done(null, {})
    try {
      done(null, JSON.parse(body as string))
    } catch (err) {
      ;(err as { statusCode?: number }).statusCode = 400
      done(err as Error, undefined)
    }
  })
  await app.register(formbody)
  await app.register(cookie)
  // reply.sendFile/download with range requests, for audio, ebooks and HLS segments. No static routes of its own.
  await app.register(fastifyStatic, { root: config.metadataPath, serve: false })

  const tokens = new TokenManager(db, config.metadataPath)
  const sockets = new SocketHub(db, tokens, app.log)
  const settings = createSettingsReader(db, config)
  const playback = new PlaybackManager(db, config, sockets, app.log, () => ({ sortingPrefixes: settings().sortingPrefixes }))
  sockets.publicUser = (u) => playback.userForPublic(u)
  const ctx: Ctx = { db, config, tokens, sockets, playback, settings }
  await playback.removeOrphanStreams().catch((err) => app.log.error({ err }, 'Failed to clean up old streams'))
  // Upstream closes stale open sessions nightly; hourly costs nothing and frees transcodes sooner.
  const staleTimer = setInterval(() => void playback.closeStaleOpenSessions(), 60 * 60 * 1000)
  staleTimer.unref()

  await app.register(
    async (root) => {
      await root.register(miscRoutes, ctx)
      await root.register(authRoutes, ctx)
      await root.register(async (r) => hlsRoutes(r, ctx), { prefix: '/hls' })
      await root.register(async (r) => publicRoutes(r, ctx), { prefix: '/public' })
      // Plugins get ctx through a closure, so a route prefix never leaks into nested plugins' options.
      await root.register(async (api) => apiRoutes(api, ctx), { prefix: '/api' })
    },
    { prefix: config.routerBasePath }
  )

  sockets.attach(app.server, config.routerBasePath)
  app.addHook('onClose', async () => {
    clearInterval(staleTimer)
    await playback.shutdown()
    await sockets.close()
  })
  return { app, ctx }
}
