import type { Db } from './index.js'

/** Server settings as the official server returns them. Only the fields the skeleton needs so far. */
export interface ServerSettings {
  id: 'server-settings'
  language: string
  authActiveAuthMethods: string[]
  authFormData?: Record<string, unknown>
  tokenSecret?: string
  [key: string]: unknown
}

const defaults: ServerSettings = {
  id: 'server-settings',
  language: 'en-us',
  authActiveAuthMethods: ['local']
}

export function getServerSettings(db: Db): ServerSettings {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'server-settings'").get() as { value: string } | undefined
  return row ? { ...defaults, ...(JSON.parse(row.value) as Partial<ServerSettings>) } : { ...defaults }
}

export function saveServerSettings(db: Db, settings: ServerSettings): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('server-settings', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  ).run(JSON.stringify(settings))
}

/** Whether a root user exists. Users arrive in milestone 1; until then the server is never initialised. */
export function hasRootUser(db: Db): boolean {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()
  if (!table) return false
  return db.prepare("SELECT 1 FROM users WHERE type = 'root' LIMIT 1").get() !== undefined
}
