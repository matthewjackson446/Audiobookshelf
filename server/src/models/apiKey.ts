import type { Db } from '../db/index.js'
import { fromDbDate, parseJson, toDbBool, toDbDate } from '../db/values.js'

/** API keys: long-lived JWTs of type "api" that act as a user. Ported from server/models/ApiKey.js (GPL-3.0). */
export interface ApiKeyRow {
  id: string
  name: string
  description: string | null
  expiresAt: string | null
  lastUsedAt: string | null
  isActive: number
  permissions: string | null
  createdAt: string
  updatedAt: string
  userId: string | null
  createdByUserId: string | null
}

const userSummary = (db: Db, id: string | null) =>
  id ? ((db.prepare('SELECT id, username, type FROM users WHERE id = ?').get(id) as object | undefined) ?? null) : null

const iso = (v: string | null) => fromDbDate(v)?.toISOString() ?? null

/** The JSON Sequelize's toJSON() gives an API key with its user and createdByUser included. */
export function apiKeyToJSON(db: Db, row: ApiKeyRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    expiresAt: iso(row.expiresAt),
    lastUsedAt: iso(row.lastUsedAt),
    isActive: !!row.isActive,
    permissions: parseJson(row.permissions, null),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    userId: row.userId,
    createdByUserId: row.createdByUserId,
    user: userSummary(db, row.userId),
    createdByUser: userSummary(db, row.createdByUserId)
  }
}

export const apiKeys = {
  byId(db: Db, id: string): ApiKeyRow | null {
    return (db.prepare('SELECT * FROM apiKeys WHERE id = ?').get(id) as ApiKeyRow | undefined) ?? null
  },
  all(db: Db): ApiKeyRow[] {
    return db.prepare('SELECT * FROM apiKeys ORDER BY createdAt').all() as ApiKeyRow[]
  },
  create(db: Db, v: { id: string; name: string; expiresAt: Date | null; userId: string; isActive: boolean; createdByUserId: string }): ApiKeyRow {
    const now = toDbDate()
    db.prepare(
      `INSERT INTO apiKeys (id, name, description, expiresAt, lastUsedAt, isActive, permissions, createdAt, updatedAt, userId, createdByUserId)
       VALUES (?, ?, NULL, ?, NULL, ?, NULL, ?, ?, ?, ?)`
    ).run(v.id, v.name, v.expiresAt ? toDbDate(v.expiresAt) : null, toDbBool(v.isActive), now, now, v.userId, v.createdByUserId)
    return apiKeys.byId(db, v.id)!
  },
  update(db: Db, id: string, v: { userId?: string; isActive?: boolean }): void {
    if (v.userId !== undefined) db.prepare('UPDATE apiKeys SET userId = ?, updatedAt = ? WHERE id = ?').run(v.userId, toDbDate(), id)
    if (v.isActive !== undefined) db.prepare('UPDATE apiKeys SET isActive = ?, updatedAt = ? WHERE id = ?').run(toDbBool(v.isActive), toDbDate(), id)
  },
  delete(db: Db, id: string): void {
    db.prepare('DELETE FROM apiKeys WHERE id = ?').run(id)
  }
}
