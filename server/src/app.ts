import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { TokenManager } from './auth/tokens.js'
import type { Config } from './config.js'
import { createSettingsReader, type Ctx } from './context.js'
import type { Db } from './db/index.js'
import { PlaybackManager } from './playback/manager.js'
import { Scanner, configureScanRuntime } from './scanner/libraryScanner.js'
import { TaskManager } from './scanner/tasks.js'
import { PodcastManager } from './podcasts/manager.js'
import { configureMetadataRuntime } from './metadata/abs.js'
import { RssFeedManager } from './feeds/manager.js'
import { ShareManager } from './shares/manager.js'
import { CoverSearchManager } from './metadata/coverSearch.js'
import { ReviewQueues } from './review/review.js'
import { QuickMatcher } from './metadata/quickMatch.js'
import { configurePodcastRuntime } from './podcasts/abs.js'
import { FolderWatcher, LibraryScanCrons } from './scanner/watcher.js'
import { apiRoutes } from './routes/api/index.js'
import { hlsRoutes, publicRoutes } from './routes/playback.js'
import { authRoutes } from './routes/auth.js'
import { miscRoutes } from './routes/misc.js'
import { publicFeedRoutes } from './routes/feed.js'
import { publicShareRoutes } from './routes/shares.js'
import { SocketHub } from './socket.js'
import { LogManager } from './logs.js'
import { BackupManager } from './backups/manager.js'
import { NotificationManager } from './notifications/manager.js'
import { AbMergeManager, AudioMetadataManager } from './tools/manager.js'
import { registerWebClient, webClientDir } from './webClient.js'

export interface App {
  app: FastifyInstance
  ctx: Ctx
}

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<App> {
  const logs = new LogManager(config.metadataPath)
  const initialLevel = process.env.LOG_LEVEL ?? (config.isDev ? 'debug' : 'info')
  logs.logLevel = ({ trace: 0, debug: 1, info: 2, warn: 3, error: 4, fatal: 5 } as Record<string, number>)[initialLevel] ?? 2
  const app = Fastify({
    logger: opts.logger === false ? false : { level: initialLevel, stream: logs.stream },
    // Clients send large progress-sync and upload bodies.
    bodyLimit: 50 * 1024 * 1024,
    trustProxy: true,
    // As upstream: a line per request would bury everything else in the log (and its daily files).
    disableRequestLogging: true
  })

  // Clients send `Content-Type: application/json` with an empty body on some POSTs; Express accepts that.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '' || body === undefined) return done(null, {})
    // body-parser's strict mode: only an object or array at the top level.
    const first = /^[\x20\x09\x0a\x0d]*(.)/.exec(body as string)?.[1]
    let parsed: unknown
    try {
      if (first !== '{' && first !== '[') throw new Error('strict')
      parsed = JSON.parse(body as string)
    } catch {
      return done(Object.assign(new Error('Bad Request'), { statusCode: 400, expressBodyError: true }), undefined)
    }
    done(null, parsed)
  })
  // Express answers a body it can't parse with finalhandler's HTML error page.
  app.setErrorHandler((err, _req, reply) => {
    if ((err as { expressBodyError?: boolean }).expressBodyError) {
      return reply
        .code(400)
        .header('content-security-policy', "default-src 'none'")
        .header('x-content-type-options', 'nosniff')
        .type('text/html; charset=utf-8')
        .send('<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Bad Request</pre>\n</body>\n</html>\n')
    }
    return reply.send(err)
  })
  await app.register(formbody)
  await app.register(cookie)
  // Uploads (covers, books, backups) of any size, as express-fileupload takes them.
  await app.register(multipart, { limits: { fileSize: Infinity, files: Infinity, fieldSize: 1024 * 1024 } })
  // reply.sendFile/download with range requests, for audio, ebooks and HLS segments. No static routes of its own.
  await app.register(fastifyStatic, { root: config.metadataPath, serve: false })

  const tokens = new TokenManager(db, config.metadataPath)
  const sockets = new SocketHub(db, tokens, app.log)
  const settings = createSettingsReader(db, config)
  const playback = new PlaybackManager(db, config, sockets, app.log, () => ({ sortingPrefixes: settings().sortingPrefixes }))
  sockets.publicUser = (u) => playback.userForPublic(u)
  const tasks = new TaskManager(sockets)
  const ctx = { db, config, tokens, sockets, playback, settings, log: app.log, tasks, logs } as Ctx
  // Daily log files and the server's log level (unless LOG_LEVEL fixes it).
  logs.onLevelChange = (level) => (app.log.level = level)
  logs.init(settings().loggerDailyLogsToKeep)
  if (!process.env.LOG_LEVEL) logs.setLogLevel(settings().logLevel)
  sockets.logListeners = {
    add: (socket, level) => logs.addSocketListener(socket, level),
    remove: (id) => logs.removeSocketListener(id),
    isValidLevel: (level) => LogManager.isValidLevel(level)
  }
  ctx.scanner = new Scanner(ctx)
  ctx.watcher = new FolderWatcher(ctx)
  ctx.libraryCrons = new LibraryScanCrons(ctx)
  ctx.scanner.shouldIgnoreFilePath = (p) => ctx.watcher.checkShouldIgnoreFilePath(p)
  sockets.cancelScan = (id) => ctx.scanner.setCancelLibraryScan(id)
  configureScanRuntime(ctx)
  ctx.libraryCrons.init()
  ctx.podcasts = new PodcastManager(ctx)
  configurePodcastRuntime(ctx)
  configureMetadataRuntime(ctx)
  ctx.matcher = new QuickMatcher(ctx)
  ctx.review = new ReviewQueues(ctx)
  ctx.coverSearch = new CoverSearchManager(ctx)
  ctx.feeds = new RssFeedManager(ctx)
  ctx.feeds.init()
  ctx.shares = new ShareManager(ctx)
  ctx.shares.init()
  ctx.notifications = new NotificationManager(ctx)
  ctx.abMerge = new AbMergeManager(ctx)
  ctx.audioMetadata = new AudioMetadataManager(ctx)
  ctx.backups = new BackupManager(ctx)
  ctx.backups.onBackupCompleted = (b, n, removed) => ctx.notifications.onBackupCompleted(b, n, removed)
  ctx.backups.onBackupFailed = (msg) => ctx.notifications.onBackupFailed(msg)
  await ctx.backups.init()
  sockets.coverSearch = {
    start: (socket, user, payload) => ctx.coverSearch.handleSocketSearch(socket, user, payload),
    cancel: (socket, user, requestId) => ctx.coverSearch.handleSocketCancel(socket, user, requestId)
  }
  ctx.podcasts.crons.init()
  if (settings().scannerDisableWatcher) {
    app.log.info('[Server] Watcher is disabled')
    ctx.watcher.disabled = true
  } else ctx.watcher.init()
  await playback.removeOrphanStreams().catch((err) => app.log.error({ err }, 'Failed to clean up old streams'))
  // Upstream closes stale open sessions nightly; hourly costs nothing and frees transcodes sooner.
  const staleTimer = setInterval(() => {
    void playback.closeStaleOpenSessions()
    ctx.shares.closeStaleOpenShareSessions()
  }, 60 * 60 * 1000)
  staleTimer.unref()

  await app.register(
    async (root) => {
      await root.register(miscRoutes, ctx)
      await root.register(authRoutes, ctx)
      await root.register(async (r) => hlsRoutes(r, ctx), { prefix: '/hls' })
      await root.register(async (r) => publicRoutes(r, ctx), { prefix: '/public' })
      await root.register(async (r) => publicShareRoutes(r, ctx), { prefix: '/public' })
      await root.register(async (r) => publicFeedRoutes(r, ctx))
      // Plugins get ctx through a closure, so a route prefix never leaks into nested plugins' options.
      await root.register(async (api) => apiRoutes(api, ctx), { prefix: '/api' })
    },
    { prefix: config.routerBasePath }
  )
  // The TaleVault web client on the same port, when the image carries one.
  await registerWebClient(app, webClientDir(), config.routerBasePath)

  sockets.attach(app.server, config.routerBasePath)
  app.addHook('onClose', async () => {
    clearInterval(staleTimer)
    ctx.watcher.close()
    ctx.libraryCrons.close()
    ctx.podcasts.close()
    ctx.coverSearch.cancelAll()
    ctx.shares.close()
    ctx.backups.close()
    ctx.notifications.close()
    ctx.abMerge.close()
    await playback.shutdown()
    await sockets.close()
  })
  return { app, ctx }
}
