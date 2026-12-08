import bcrypt from 'bcryptjs'
import type { Db } from '../db/index.js'
import { getAllLibraryIds, getEreaderDevices, serverSettingsForBrowser, type EreaderDevice } from '../db/settings.js'
import { defaultLibraryId, isAdminOrUp, userToJSONForBrowser, users, type User } from '../models/user.js'
import type { Ctx } from '../context.js'

/** Checks a username and password the way the official server's LocalAuthStrategy does. */
export async function verifyCredentials(db: Db, username: unknown, password: unknown): Promise<User | null> {
  if (typeof username !== 'string' || typeof password !== 'string') return null
  const user = users.byUsername(db, username.toLowerCase())
  if (!user?.isActive) return null
  if (user.type === 'root' && !user.pash) return password ? null : user
  if (!user.pash) return null
  return (await bcrypt.compare(password, user.pash)) ? user : null
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 8)
}

export function canAccessEreaderDevice(device: EreaderDevice, user: User): boolean {
  const availability = device.availabilityOption || 'adminOrUp'
  if (availability === 'adminOrUp') return isAdminOrUp(user)
  if (availability === 'userOrUp') return isAdminOrUp(user) || user.type === 'user'
  if (availability === 'guestOrUp') return true
  if (availability === 'specificUsers') return (device.users || []).includes(user.id)
  return false
}

/** The body of /login, /auth/refresh and /api/authorize. */
export function loginPayload(ctx: Ctx, user: User) {
  return {
    user: userToJSONForBrowser(ctx.db, user),
    userDefaultLibraryId: defaultLibraryId(user, getAllLibraryIds(ctx.db)),
    serverSettings: serverSettingsForBrowser(ctx.settings()),
    ereaderDevices: getEreaderDevices(ctx.db).filter((d) => canAccessEreaderDevice(d, user)),
    Source: process.env.SOURCE || 'docker'
  }
}
