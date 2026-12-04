import path from 'node:path'
import type { Db } from './index.js'
import { parseJson, toDbDate } from './values.js'

/**
 * Server settings, normalised the way the official server's ServerSettings.construct() does it, so a settings row
 * imported from it reads back identically. Ported from server/objects/settings/ServerSettings.js (GPL-3.0).
 */
export interface ServerSettings {
  id: 'server-settings'
  tokenSecret: string | null
  scannerFindCovers: boolean
  scannerCoverProvider: string
  scannerParseSubtitle: boolean
  scannerPreferMatchedMetadata: boolean
  scannerDisableWatcher: boolean
  storeCoverWithItem: boolean
  storeMetadataWithItem: boolean
  metadataFileFormat: 'json'
  rateLimitLoginRequests: number
  rateLimitLoginWindow: number
  allowIframe: boolean
  backupPath: string
  backupSchedule: string | false
  backupsToKeep: number
  maxBackupSize: number
  loggerDailyLogsToKeep: number
  loggerScannerLogsToKeep: number
  homeBookshelfView: number
  bookshelfView: number
  podcastEpisodeSchedule: string
  sortingIgnorePrefix: boolean
  sortingPrefixes: string[]
  chromecastEnabled: boolean
  dateFormat: string
  timeFormat: string
  language: string
  allowedOrigins: string[]
  logLevel: number
  version: string | null
  buildNumber: number
  authLoginCustomMessage: string | null
  authActiveAuthMethods: string[]
  authOpenIDIssuerURL: string | null
  authOpenIDAuthorizationURL: string | null
  authOpenIDTokenURL: string | null
  authOpenIDUserInfoURL: string | null
  authOpenIDJwksURL: string | null
  authOpenIDLogoutURL: string | null
  authOpenIDClientID: string | null
  authOpenIDClientSecret: string | null
  authOpenIDTokenSigningAlgorithm: string
  authOpenIDButtonText: string
  authOpenIDAutoLaunch: boolean
  authOpenIDAutoRegister: boolean
  authOpenIDMatchExistingBy: string | null
  authOpenIDMobileRedirectURIs: string[]
  authOpenIDGroupClaim: string
  authOpenIDAdvancedPermsClaim: string
  authOpenIDSubfolderForRedirectURLs?: string
}

/** The official server's logger default (LogLevel.INFO). */
const DEFAULT_LOG_LEVEL = 2

type Raw = Record<string, any>

export function normaliseServerSettings(s: Raw | null, metadataPath: string, env = process.env): ServerSettings {
  const fresh = !s
  s ??= {}
  const settings: ServerSettings = {
    id: 'server-settings',
    tokenSecret: s.tokenSecret ?? null,
    scannerFindCovers: !!s.scannerFindCovers,
    scannerCoverProvider: s.scannerCoverProvider || 'google',
    scannerParseSubtitle: !!s.scannerParseSubtitle,
    scannerPreferMatchedMetadata: !!s.scannerPreferMatchedMetadata,
    scannerDisableWatcher: !!s.scannerDisableWatcher,
    storeCoverWithItem: !!(s.storeCoverWithItem ?? s.storeCoverWithBook),
    storeMetadataWithItem: !!(s.storeMetadataWithItem ?? s.storeMetadataWithBook),
    metadataFileFormat: 'json',
    rateLimitLoginRequests: isNaN(s.rateLimitLoginRequests) || s.rateLimitLoginRequests == null ? 10 : Number(s.rateLimitLoginRequests),
    rateLimitLoginWindow: isNaN(s.rateLimitLoginWindow) || s.rateLimitLoginWindow == null ? 600000 : Number(s.rateLimitLoginWindow),
    allowIframe: !!s.allowIframe || env.ALLOW_IFRAME === '1',
    backupPath: env.BACKUP_PATH || s.backupPath || path.join(metadataPath, 'backups'),
    backupSchedule: s.backupSchedule || false,
    backupsToKeep: s.backupsToKeep || 2,
    maxBackupSize: s.maxBackupSize === 0 ? 0 : s.maxBackupSize || 1,
    loggerDailyLogsToKeep: s.loggerDailyLogsToKeep || 7,
    loggerScannerLogsToKeep: s.loggerScannerLogsToKeep || 2,
    // A brand-new server uses DETAIL (1); stored settings without a value fall back to STANDARD (0), as upstream.
    homeBookshelfView: fresh ? 1 : (s.homeBookshelfView ?? s.bookshelfView) || 0,
    bookshelfView: fresh ? 1 : s.bookshelfView || 0,
    podcastEpisodeSchedule: s.podcastEpisodeSchedule || '0 * * * *',
    sortingIgnorePrefix: !!s.sortingIgnorePrefix,
    sortingPrefixes: s.sortingPrefixes || (fresh ? ['the', 'a'] : ['the']),
    chromecastEnabled: !!s.chromecastEnabled,
    dateFormat: s.dateFormat || 'MM/dd/yyyy',
    timeFormat: s.timeFormat || 'HH:mm',
    language: s.language || 'en-us',
    allowedOrigins: s.allowedOrigins || [],
    logLevel: s.logLevel || DEFAULT_LOG_LEVEL,
    version: s.version || null,
    buildNumber: s.buildNumber || 0,
    authLoginCustomMessage: s.authLoginCustomMessage || null,
    authActiveAuthMethods: Array.isArray(s.authActiveAuthMethods) ? [...s.authActiveAuthMethods] : ['local'],
    authOpenIDIssuerURL: s.authOpenIDIssuerURL || null,
    authOpenIDAuthorizationURL: s.authOpenIDAuthorizationURL || null,
    authOpenIDTokenURL: s.authOpenIDTokenURL || null,
    authOpenIDUserInfoURL: s.authOpenIDUserInfoURL || null,
    authOpenIDJwksURL: s.authOpenIDJwksURL || null,
    authOpenIDLogoutURL: s.authOpenIDLogoutURL || null,
    authOpenIDClientID: s.authOpenIDClientID || null,
    authOpenIDClientSecret: s.authOpenIDClientSecret || null,
    authOpenIDTokenSigningAlgorithm: s.authOpenIDTokenSigningAlgorithm || 'RS256',
    authOpenIDButtonText: s.authOpenIDButtonText || 'Login with OpenId',
    authOpenIDAutoLaunch: !!s.authOpenIDAutoLaunch,
    authOpenIDAutoRegister: !!s.authOpenIDAutoRegister,
    authOpenIDMatchExistingBy: s.authOpenIDMatchExistingBy || null,
    authOpenIDMobileRedirectURIs: s.authOpenIDMobileRedirectURIs || ['audiobookshelf://oauth'],
    authOpenIDGroupClaim: s.authOpenIDGroupClaim || '',
    authOpenIDAdvancedPermsClaim: s.authOpenIDAdvancedPermsClaim || '',
    authOpenIDSubfolderForRedirectURLs: s.authOpenIDSubfolderForRedirectURLs
  }
  const openIdValid = !!(
    settings.authOpenIDIssuerURL &&
    settings.authOpenIDAuthorizationURL &&
    settings.authOpenIDTokenURL &&
    settings.authOpenIDUserInfoURL &&
    settings.authOpenIDJwksURL &&
    settings.authOpenIDClientID &&
    settings.authOpenIDClientSecret &&
    settings.authOpenIDTokenSigningAlgorithm
  )
  settings.authActiveAuthMethods = settings.authActiveAuthMethods.filter((m) => m !== 'openid' || openIdValid)
  if (!settings.authActiveAuthMethods.length) settings.authActiveAuthMethods = ['local']
  return settings
}

/** Settings as sent to clients: secrets removed, the host time zone added. */
export function serverSettingsForBrowser(settings: ServerSettings) {
  const {
    tokenSecret: _secret,
    authOpenIDClientID: _id,
    authOpenIDClientSecret: _clientSecret,
    authOpenIDMobileRedirectURIs: _uris,
    authOpenIDGroupClaim: _group,
    authOpenIDAdvancedPermsClaim: _perms,
    ...json
  } = settings
  let timeZone = 'UTC'
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {}
  return { ...json, timeZone }
}

/** The login page's form data, as /status reports it. */
export function authFormData(settings: ServerSettings) {
  // Upstream runs the message through its HTML sanitiser here, which turns null into ''. The message is only
  // settable by admins; full sanitising arrives with the settings routes (milestone 4).
  const data: Record<string, unknown> = { authLoginCustomMessage: settings.authLoginCustomMessage ?? '' }
  if (settings.authActiveAuthMethods.includes('openid')) {
    data.authOpenIDButtonText = settings.authOpenIDButtonText
    data.authOpenIDAutoLaunch = settings.authOpenIDAutoLaunch
  }
  return data
}

export function readSetting<T>(db: Db, key: string): T | null {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key)
  return parseJson<T | null>(value, null)
}

export function writeSetting(db: Db, key: string, value: unknown): void {
  const now = toDbDate()
  db.prepare(
    `INSERT INTO settings (key, value, createdAt, updatedAt) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`
  ).run(key, JSON.stringify(value), now, now)
}

export function getServerSettings(db: Db, metadataPath: string): ServerSettings {
  return normaliseServerSettings(readSetting<Raw>(db, 'server-settings'), metadataPath)
}

export function saveServerSettings(db: Db, settings: ServerSettings): void {
  writeSetting(db, 'server-settings', settings)
}

export interface EreaderDevice {
  name: string
  email: string
  availabilityOption?: 'adminOrUp' | 'userOrUp' | 'guestOrUp' | 'specificUsers'
  users?: string[]
}

export function getEreaderDevices(db: Db): EreaderDevice[] {
  return readSetting<{ ereaderDevices?: EreaderDevice[] }>(db, 'email-settings')?.ereaderDevices ?? []
}

export function hasRootUser(db: Db): boolean {
  return db.prepare("SELECT 1 FROM users WHERE type = 'root' LIMIT 1").get() !== undefined
}

/** Library ids in display order, as the official server's Library.getAllLibraryIds(). */
export function getAllLibraryIds(db: Db): string[] {
  return db.prepare('SELECT id FROM libraries ORDER BY displayOrder ASC').pluck().all() as string[]
}
