import { randomUUID } from 'node:crypto'
import type { Db } from '../db/index.js'
import { fromDbDate, parseJson, toDbBool, toDbDate } from '../db/values.js'
import { getMediaProgressForUser, toOldMediaProgress } from './mediaProgress.js'

/**
 * Users, with the official server's permission rules and JSON shapes.
 * Ported from server/models/User.js (GPL-3.0).
 */

export type UserType = 'root' | 'admin' | 'user' | 'guest'

export interface Permissions {
  download: boolean
  update: boolean
  delete: boolean
  upload: boolean
  createEreader: boolean
  accessAllLibraries: boolean
  accessAllTags: boolean
  accessExplicitContent: boolean
  selectedTagsNotAccessible: boolean
  librariesAccessible: string[]
  itemTagsSelected: string[]
}

export interface Bookmark {
  libraryItemId: string
  time: number
  title: string
  createdAt: number
}

export interface User {
  id: string
  username: string
  email: string | null
  pash: string | null
  type: UserType
  token: string | null
  isActive: boolean
  isLocked: boolean
  lastSeen: Date | null
  permissions: Permissions
  bookmarks: Bookmark[]
  extraData: { seriesHideFromContinueListening?: string[]; oldUserId?: string; authOpenIDSub?: string; [k: string]: unknown }
  createdAt: Date
  updatedAt: Date
  /** Not stored: set when the request used a token with no expiry, as upstream reports it to clients. */
  isOldToken?: boolean
}

interface UserRow {
  id: string
  username: string
  email: string | null
  pash: string | null
  type: UserType
  token: string | null
  isActive: number | null
  isLocked: number | null
  lastSeen: string | null
  permissions: string | null
  bookmarks: string | null
  extraData: string | null
  createdAt: string
  updatedAt: string
}

export function defaultPermissionsForType(type: UserType): Permissions {
  const adminOrUp = type === 'root' || type === 'admin'
  return {
    download: true,
    update: adminOrUp,
    delete: type === 'root',
    upload: adminOrUp,
    createEreader: adminOrUp,
    accessAllLibraries: true,
    accessAllTags: true,
    accessExplicitContent: adminOrUp,
    selectedTagsNotAccessible: false,
    librariesAccessible: [],
    itemTagsSelected: []
  }
}

function fromRow(row: UserRow | undefined): User | null {
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    pash: row.pash,
    type: row.type,
    token: row.token,
    isActive: !!row.isActive,
    isLocked: !!row.isLocked,
    lastSeen: fromDbDate(row.lastSeen),
    permissions: parseJson<Permissions>(row.permissions, defaultPermissionsForType(row.type)),
    bookmarks: parseJson<Bookmark[]>(row.bookmarks, []),
    extraData: parseJson<User['extraData']>(row.extraData, {}),
    createdAt: fromDbDate(row.createdAt) ?? new Date(0),
    updatedAt: fromDbDate(row.updatedAt) ?? new Date(0)
  }
}

export const users = {
  byId(db: Db, id: string): User | null {
    return fromRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined)
  },
  /** JWTs issued before v2.3.0 carry the old user id, which the migration kept in extraData. */
  byIdOrOldId(db: Db, id: string): User | null {
    return fromRow(
      db.prepare("SELECT * FROM users WHERE id = ? OR json_extract(extraData, '$.oldUserId') = ? LIMIT 1").get(id, id) as UserRow | undefined
    )
  },
  byUsername(db: Db, username: string): User | null {
    return fromRow(db.prepare('SELECT * FROM users WHERE lower(username) = lower(?) LIMIT 1').get(username) as UserRow | undefined)
  },

  create(db: Db, values: { type: UserType; username: string; pash: string; token: string; id?: string }): User {
    const now = toDbDate()
    const id = values.id ?? randomUUID()
    db.prepare(
      `INSERT INTO users (id, username, email, pash, type, token, isActive, isLocked, lastSeen, permissions, bookmarks, extraData, createdAt, updatedAt)
       VALUES (?, ?, NULL, ?, ?, ?, 1, 0, NULL, ?, '[]', ?, ?, ?)`
    ).run(
      id,
      values.username,
      values.pash,
      values.type,
      values.token,
      JSON.stringify(defaultPermissionsForType(values.type)),
      JSON.stringify({ seriesHideFromContinueListening: [] }),
      now,
      now
    )
    return users.byId(db, id)!
  },

  touchLastSeen(db: Db, user: User, when = new Date()): void {
    user.lastSeen = when
    db.prepare('UPDATE users SET lastSeen = ? WHERE id = ?').run(toDbDate(when), user.id)
  },

  setPassword(db: Db, user: User, pash: string): void {
    user.pash = pash
    db.prepare('UPDATE users SET pash = ?, updatedAt = ? WHERE id = ?').run(pash, toDbDate(), user.id)
  },

  setActive(db: Db, user: User, active: boolean): void {
    user.isActive = active
    db.prepare('UPDATE users SET isActive = ?, updatedAt = ? WHERE id = ?').run(toDbBool(active), toDbDate(), user.id)
  }
}

export const isAdminOrUp = (u: User) => u.type === 'root' || u.type === 'admin'

export function canAccessLibrary(u: User, libraryId: string): boolean {
  if (u.permissions?.accessAllLibraries) return true
  return !!u.permissions?.librariesAccessible?.includes(libraryId)
}

export function canAccessItemWithTags(u: User, tags: string[] | null | undefined): boolean {
  if (u.permissions.accessAllTags) return true
  const selected = u.permissions.itemTagsSelected || []
  if (u.permissions.selectedTagsNotAccessible) {
    if (!tags?.length) return true
    return tags.every((t) => !selected.includes(t))
  }
  if (!tags?.length) return false
  return selected.some((t) => tags.includes(t))
}

export function defaultLibraryId(u: User, libraryIds: string[]): string | null {
  return libraryIds.find((id) => canAccessLibrary(u, id)) ?? null
}

/** The user JSON clients get from /login, /api/authorize and /api/me. Ported from User.toOldJSONForBrowser(). */
export function userToJSONForBrowser(db: Db, u: User, opts: { hideRootToken?: boolean; minimal?: boolean } = {}) {
  const { librariesAccessible = [], itemTagsSelected = [], ...permissions } = u.permissions ?? ({} as Permissions)
  const json: Record<string, unknown> = {
    id: u.id,
    username: u.username,
    email: u.email,
    type: u.type,
    token: u.type === 'root' && opts.hideRootToken ? '' : u.token,
    isOldToken: u.isOldToken,
    mediaProgress: getMediaProgressForUser(db, u.id).map(toOldMediaProgress),
    seriesHideFromContinueListening: [...(u.extraData?.seriesHideFromContinueListening ?? [])],
    bookmarks: u.bookmarks.map((b) => ({ ...b })),
    isActive: u.isActive,
    isLocked: u.isLocked,
    lastSeen: u.lastSeen?.valueOf() ?? null,
    createdAt: u.createdAt.valueOf(),
    permissions,
    librariesAccessible: [...librariesAccessible],
    itemTagsSelected: [...itemTagsSelected],
    hasOpenIDLink: !!u.extraData?.authOpenIDSub
  }
  if (opts.minimal) {
    delete json.mediaProgress
    delete json.bookmarks
  }
  return json
}

/** The user JSON in socket events (user_online, user_offline). Playback sessions arrive in milestone 3. */
export function userToJSONForPublic(u: User, session: unknown = null) {
  return {
    id: u.id,
    username: u.username,
    type: u.type,
    session,
    lastSeen: u.lastSeen?.valueOf() ?? null,
    createdAt: u.createdAt.valueOf()
  }
}

