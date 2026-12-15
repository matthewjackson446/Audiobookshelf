// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's MiscController (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { createRequire } from 'node:module'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { saveServerSettings, serverSettingsForBrowser, type ServerSettings } from '../../db/settings.js'
import { sampleAbsPermissions } from '../../auth/oidc.js'
import { sanitizeHtml } from '../../vendor/abs.js'
import { sendStatus, sendText } from '../../http.js'
import { isAdminOrUp } from '../../models/user.js'
import { getTitleParts } from '../../util/text.js'
import { parseJson } from '../../db/values.js'
import fs from 'node:fs'

const require = createRequire(import.meta.url)
/** node-cron's validator (MIT), as the official server bundles it. */
const cronValidate = require('../../vendor/abs/nodeCron/pattern-validation.cjs') as (expression: string) => void

/** Settings PATCH /api/settings may change; every other key is ignored. */
const PATCHABLE_SETTINGS_KEYS = new Set([
  'scannerParseSubtitle',
  'scannerFindCovers',
  'scannerCoverProvider',
  'scannerPreferMatchedMetadata',
  'scannerDisableWatcher',
  'storeCoverWithItem',
  'storeMetadataWithItem',
  'allowIframe',
  'allowedOrigins',
  'backupSchedule',
  'backupsToKeep',
  'maxBackupSize',
  'logLevel',
  'homeBookshelfView',
  'bookshelfView',
  'dateFormat',
  'timeFormat',
  'language',
  'chromecastEnabled',
  'sortingIgnorePrefix'
])

export function validateCron(expression: string): boolean {
  try {
    cronValidate(expression)
    return true
  } catch {
    return false
  }
}

/** ServerSettings.authenticationSettings. */
function authenticationSettings(s: ServerSettings) {
  return {
    authLoginCustomMessage: s.authLoginCustomMessage,
    authActiveAuthMethods: s.authActiveAuthMethods,
    authOpenIDIssuerURL: s.authOpenIDIssuerURL,
    authOpenIDAuthorizationURL: s.authOpenIDAuthorizationURL,
    authOpenIDTokenURL: s.authOpenIDTokenURL,
    authOpenIDUserInfoURL: s.authOpenIDUserInfoURL,
    authOpenIDJwksURL: s.authOpenIDJwksURL,
    authOpenIDLogoutURL: s.authOpenIDLogoutURL,
    authOpenIDClientID: s.authOpenIDClientID,
    authOpenIDClientSecret: s.authOpenIDClientSecret,
    authOpenIDTokenSigningAlgorithm: s.authOpenIDTokenSigningAlgorithm,
    authOpenIDButtonText: s.authOpenIDButtonText,
    authOpenIDAutoLaunch: s.authOpenIDAutoLaunch,
    authOpenIDAutoRegister: s.authOpenIDAutoRegister,
    authOpenIDMatchExistingBy: s.authOpenIDMatchExistingBy,
    authOpenIDMobileRedirectURIs: s.authOpenIDMobileRedirectURIs,
    authOpenIDGroupClaim: s.authOpenIDGroupClaim,
    authOpenIDAdvancedPermsClaim: s.authOpenIDAdvancedPermsClaim,
    authOpenIDSubfolderForRedirectURLs: s.authOpenIDSubfolderForRedirectURLs,
    authOpenIDSamplePermissions: sampleAbsPermissions()
  }
}

const SUPPORTED_AUTH_METHODS = ['local', 'openid']
const MOBILE_REDIRECT_URI = /^\w+:\/\/[\w\.-]+(\/[\w\.\/-]*)*$/i

export async function miscRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx

  app.get('/auth-settings', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      req.log.error(`[MiscController] Non-admin user "${req.user.username}" attempted to get auth settings`)
      return sendStatus(reply, 403)
    }
    return authenticationSettings(ctx.settings())
  })

  app.patch('/auth-settings', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      req.log.error(`[MiscController] Non-admin user "${req.user.username}" attempted to update auth settings`)
      return sendStatus(reply, 403)
    }
    // Express leaves a body it does not parse as JSON as {}.
    const update = (String(req.headers['content-type'] ?? '').includes('json') ? req.body : {}) as Record<string, unknown> | null
    if (update === null || typeof update !== 'object') return sendText(reply, 400, 'Invalid auth settings update object')
    const settings = ctx.settings()
    const stored = settings as unknown as Record<string, unknown>
    const current = authenticationSettings(settings) as Record<string, unknown>
    let hasUpdates = false
    for (const key of Object.keys(current)) {
      if (update[key] === undefined) continue
      if (key === 'authActiveAuthMethods') {
        const methods = Array.isArray(update[key]) ? (update[key] as unknown[]).filter((m) => SUPPORTED_AUTH_METHODS.includes(m as string)) : null
        if (methods?.length) {
          methods.sort()
          const now = [...settings.authActiveAuthMethods].sort()
          if (methods.join() !== now.join()) {
            settings.authActiveAuthMethods = methods as string[]
            hasUpdates = true
          }
        } else req.log.warn('[MiscController] Invalid value for authActiveAuthMethods')
      } else if (key === 'authOpenIDMobileRedirectURIs') {
        const uris = update[key] as unknown[]
        const valid = (uri: unknown) => typeof uri === 'string' && MOBILE_REDIRECT_URI.test(uri)
        if (!Array.isArray(uris) || (uris.includes('*') && uris.length > 1) || uris.some((uri) => uri !== '*' && !valid(uri))) {
          req.log.warn('[MiscController] Invalid value for authOpenIDMobileRedirectURIs')
          continue
        }
        const now = settings.authOpenIDMobileRedirectURIs
        if (now.some((u) => !uris.includes(u)) || uris.some((u) => !now.includes(u as string))) {
          settings.authOpenIDMobileRedirectURIs = uris as string[]
          hasUpdates = true
        }
      } else {
        const type = typeof update[key]
        if (key === 'authOpenIDAutoLaunch' || key === 'authOpenIDAutoRegister') {
          if (type !== 'boolean') {
            req.log.warn(`[MiscController] Invalid value for ${key}. Expected boolean`)
            continue
          }
        } else if (update[key] !== null && type !== 'string') {
          req.log.warn(`[MiscController] Invalid value for ${key}. Expected string or null`)
          continue
        }
        let value = update[key]
        if (value === '' && key !== 'authOpenIDSubfolderForRedirectURLs') value = null
        if (key === 'authLoginCustomMessage' && value) value = sanitizeHtml(value) || null
        let now = current[key]
        if (now === '' && key !== 'authOpenIDSubfolderForRedirectURLs') now = null
        if (value !== now) {
          // Upstream sets authOpenIDSamplePermissions too, but never saves it.
          if (key !== 'authOpenIDSamplePermissions') stored[key] = value
          hasUpdates = true
        }
      }
    }
    if (hasUpdates) {
      saveServerSettings(db, settings)
      const after = ctx.settings().authActiveAuthMethods
      for (const m of SUPPORTED_AUTH_METHODS) {
        if (current.authActiveAuthMethods && (current.authActiveAuthMethods as string[]).includes(m) !== after.includes(m))
          req.log.info(`[MiscController] ${after.includes(m) ? 'Enabling' : 'Disabling'} active auth method "${m}"`)
      }
    }
    return { updated: hasUpdates, serverSettings: serverSettingsForBrowser(ctx.settings()) }
  })

  app.patch('/settings', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const update = req.body as Record<string, unknown> | null
    if (update === null || typeof update !== 'object') return sendText(reply, 400, 'Invalid settings update object')
    if (update.allowIframe == false && process.env.ALLOW_IFRAME === '1')
      return sendText(reply, 400, 'Cannot disable iframe when ALLOW_IFRAME is enabled in environment')
    const filtered: Record<string, unknown> = {}
    for (const key in update) if (PATCHABLE_SETTINGS_KEYS.has(key)) filtered[key] = update[key]
    if (filtered.allowedOrigins && !Array.isArray(filtered.allowedOrigins)) return sendText(reply, 400, 'allowedOrigins must be an array')

    const settings = ctx.settings() as unknown as Record<string, unknown>
    let changed = false
    for (const key in filtered) {
      if (settings[key] !== filtered[key]) {
        settings[key] = filtered[key]
        changed = true
      }
    }
    if (changed) saveServerSettings(db, settings as unknown as ReturnType<Ctx['settings']>)
    if (filtered.backupSchedule !== undefined) ctx.backups.updateCronSchedule()
    if (filtered.logLevel !== undefined) ctx.logs.setLogLevel(ctx.settings().logLevel)
    return { serverSettings: serverSettingsForBrowser(ctx.settings()) }
  })

  app.patch('/sorting-prefixes', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    let prefixes = ((req.body ?? {}) as { sortingPrefixes?: unknown }).sortingPrefixes as unknown[]
    if (!(prefixes as unknown[] | undefined)?.length || !Array.isArray(prefixes)) return sendText(reply, 400, 'Invalid request body')
    prefixes = [...new Set(prefixes.map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : undefined)).filter((p) => p))]
    if (!prefixes.length) return sendText(reply, 400, 'Invalid sortingPrefixes in request body')
    const settings = ctx.settings()
    settings.sortingPrefixes = prefixes as string[]
    saveServerSettings(db, settings)

    // Recompute the stored sort columns.
    let rowsUpdated = 0
    db.transaction(() => {
      for (const [table, col, src] of [
        ['books', 'titleIgnorePrefix', 'title'],
        ['podcasts', 'titleIgnorePrefix', 'title'],
        ['series', 'nameIgnorePrefix', 'name']
      ] as const) {
        const update = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE id = ?`)
        for (const row of db.prepare(`SELECT id, ${src} AS source, ${col} AS current FROM ${table}`).all() as {
          id: string
          source: string | null
          current: string | null
        }[]) {
          const value = getTitleParts(row.source, settings.sortingPrefixes)[0]
          if (value !== row.current) {
            update.run(value, row.id)
            rowsUpdated++
          }
        }
      }
    })()
    return { rowsUpdated, serverSettings: serverSettingsForBrowser(ctx.settings()) }
  })

  // A file change from outside (e.g. a script that moved files where the watcher can't see, such as a network share).
  app.post('/watcher/update', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const { libraryId, path: p, type, oldPath } = (req.body ?? {}) as Record<string, any>
    if (!libraryId || !p || !type) return sendStatus(reply, 400)
    if (type === 'add') ctx.watcher.onFileAdded(libraryId, p)
    else if (type === 'unlink') ctx.watcher.onFileRemoved(libraryId, p)
    else if (type === 'rename') {
      if (!oldPath) return sendStatus(reply, 400)
      ctx.watcher.onFileRename(libraryId, oldPath, p)
    } else return sendStatus(reply, 400)
    return sendStatus(reply, 200)
  })

  app.post('/validate-cron', async (req, reply) => {
    const expression = ((req.body ?? {}) as { expression?: unknown }).expression
    if (!expression) return sendStatus(reply, 400)
    if (!validateCron(expression as string)) return sendText(reply, 400, 'Invalid cron expression')
    return sendStatus(reply, 200)
  })

  // ---------- Stats (upstream's StatsController and adminStats queries) ----------

  app.get('/stats/server', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const rows = db.prepare('SELECT li.mediaType, SUM(li.size) AS totalSize, COUNT(*) AS numItems FROM libraryItems li GROUP BY li.mediaType').all() as {
      mediaType: string
      totalSize: number | null
      numItems: number
    }[]
    const book = rows.find((r) => r.mediaType === 'book')
    const podcast = rows.find((r) => r.mediaType === 'podcast')
    const numBookAudioFiles = (db.prepare('SELECT SUM(json_array_length(b.audioFiles)) FROM books b').pluck().get() as number | null) || 0
    const numPodcastAudioFiles = db.prepare('SELECT count(*) FROM podcastEpisodes').pluck().get() as number
    return {
      books: { totalSize: book?.totalSize || 0, numItems: book?.numItems || 0, numAudioFiles: numBookAudioFiles },
      podcasts: { totalSize: podcast?.totalSize || 0, numItems: podcast?.numItems || 0, numAudioFiles: numPodcastAudioFiles },
      total: {
        totalSize: (book?.totalSize || 0) + (podcast?.totalSize || 0),
        numItems: (book?.numItems || 0) + (podcast?.numItems || 0),
        numAudioFiles: numBookAudioFiles + numPodcastAudioFiles
      }
    }
  })

  app.get('/stats/year/:year', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const year = Number((req.params as { year: string }).year)
    if (isNaN(year) || year < 2000 || year > 9999) return sendText(reply, 400, 'Invalid year')
    const from = `${year}-01-01`
    const to = `${year + 1}-01-01`
    // Upstream orders these randomly; the covers list is the first 25 that exist.
    const booksAdded = db
      .prepare(
        'SELECT b.coverPath, b.duration, li.id AS itemId, li.size FROM books b JOIN libraryItems li ON li.mediaId = b.id WHERE b.createdAt >= ? AND b.createdAt < ? ORDER BY random()'
      )
      .all(from, to) as { coverPath: string | null; duration: number | null; itemId: string; size: number | null }[]
    let totalBooksAddedSize = 0
    let totalBooksAddedDuration = 0
    const booksAddedWithCovers: string[] = []
    for (const b of booksAdded) {
      if (b.coverPath && !booksAddedWithCovers.includes(b.itemId) && booksAddedWithCovers.length < 25 && fs.existsSync(b.coverPath))
        booksAddedWithCovers.push(b.itemId)
      if (b.duration && !isNaN(b.duration)) totalBooksAddedDuration += b.duration
      if (b.size && !isNaN(b.size)) totalBooksAddedSize += b.size
    }
    const numAuthorsAdded = db.prepare('SELECT count(*) FROM authors WHERE createdAt >= ? AND createdAt < ?').pluck().get(from, to) as number
    const sessions = db.prepare('SELECT timeListening, mediaMetadata FROM playbackSessions WHERE createdAt >= ? AND createdAt < ?').all(from, to) as {
      timeListening: number | null
      mediaMetadata: string | null
    }[]
    const authors: Record<string, number> = {}
    const narrators: Record<string, number> = {}
    const genres: Record<string, number> = {}
    let totalListeningTime = 0
    for (const s of sessions) {
      const t = s.timeListening || 0
      totalListeningTime += t
      const md = parseJson<{ authors?: { name: string }[]; narrators?: string[]; genres?: string[] }>(s.mediaMetadata, {}) ?? {}
      for (const au of md.authors || []) authors[au.name] = (authors[au.name] ?? 0) + t
      for (const n of md.narrators || []) narrators[n] = (narrators[n] ?? 0) + t
      for (const g of (md.genres || []).filter((g) => g && !g.toLowerCase().includes('audiobook') && !g.toLowerCase().includes('audio book')))
        genres[g] = (genres[g] ?? 0) + t
    }
    const top = <K extends string>(map: Record<string, number>, key: K) =>
      Object.keys(map)
        .map((name) => ({ [key]: name, time: Math.round(map[name]!) }) as Record<K, string> & { time: number })
        .sort((a, b) => b.time - a.time)
        .slice(0, 3)
    const totals = db
      .prepare(
        "SELECT SUM(li.size) AS totalSize, SUM(b.duration) AS totalDuration, COUNT(*) AS totalItems FROM libraryItems li, books b WHERE b.id = li.mediaId AND li.mediaType = 'book' AND li.createdAt < ?"
      )
      .get(to) as { totalSize: number | null; totalDuration: number | null; totalItems: number }
    return {
      numListeningSessions: sessions.length,
      numBooksAdded: booksAdded.length,
      numAuthorsAdded,
      totalBooksAddedSize,
      totalBooksAddedDuration: Math.round(totalBooksAddedDuration),
      booksAddedWithCovers,
      totalBooksSize: totals?.totalSize || 0,
      totalBooksDuration: totals?.totalDuration || 0,
      totalListeningTime,
      numBooks: totals?.totalItems || 0,
      topAuthors: top(authors, 'name'),
      topNarrators: top(narrators, 'name'),
      topGenres: top(genres, 'genre')
    }
  })

  app.get('/logger-data', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[MiscController] Non-admin user "${req.user.username}" attempted to get logger data`)
      return sendStatus(reply, 403)
    }
    return { currentDailyLogs: ctx.logs.getMostRecentCurrentDailyLogs() }
  })

  app.get('/tasks', async (req) => {
    const data: Record<string, unknown> = { tasks: ctx.tasks.tasks.map((t) => t.toJSON()) }
    if (
      String((req.query as { include?: string }).include || '')
        .split(',')
        .includes('queue')
    )
      data.queuedTaskData = { embedMetadata: ctx.audioMetadata.getQueuedTaskData() }
    return data
  })
}
