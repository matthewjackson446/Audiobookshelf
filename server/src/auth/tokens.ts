import { randomBytes, randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import type { Db } from '../db/index.js'
import { getServerSettings, saveServerSettings } from '../db/settings.js'
import { fromDbDate, toDbDate } from '../db/values.js'
import { apiKeys } from '../models/apiKey.js'
import { oldTokenUsers, users, type User } from '../models/user.js'

/**
 * Access tokens, refresh tokens with rotation, and API keys, signed with the same secret and claims as the official
 * server, so tokens it issued keep working here after an import. Ported from server/auth/TokenManager.js (GPL-3.0).
 */

interface SessionRow {
  id: string
  ipAddress: string | null
  userAgent: string | null
  refreshToken: string
  expiresAt: string
  lastRefreshToken: string | null
  lastRefreshTokenExpiresAt: string | null
  createdAt: string
  updatedAt: string
  userId: string
}

export interface TokenPayload {
  userId?: string
  username?: string
  type?: 'access' | 'refresh' | 'api'
  keyId?: string
  name?: string
  jti?: string
  exp?: number
  iat?: number
}

export interface TokenPair {
  accessToken: string
  refreshToken: string
}

const envSeconds = (v: string | undefined, fallback: number) => (Number.parseInt(v ?? '') > 0 ? Number.parseInt(v!) : fallback)

export class TokenManager {
  readonly secret: string
  readonly refreshTokenExpiry: number
  readonly accessTokenExpiry: number
  readonly refreshTokenGracePeriod: number

  constructor(
    private readonly db: Db,
    metadataPath: string,
    env = process.env
  ) {
    this.refreshTokenExpiry = envSeconds(env.REFRESH_TOKEN_EXPIRY, 30 * 24 * 60 * 60)
    this.accessTokenExpiry = envSeconds(env.ACCESS_TOKEN_EXPIRY, 60 * 60)
    this.refreshTokenGracePeriod = envSeconds(env.REFRESH_TOKEN_GRACE_PERIOD, 10 * 60)

    if (env.JWT_SECRET_KEY) {
      this.secret = env.JWT_SECRET_KEY
    } else {
      const settings = getServerSettings(db, metadataPath)
      if (!settings.tokenSecret) {
        settings.tokenSecret = randomBytes(256).toString('base64')
        saveServerSettings(db, settings)
      }
      this.secret = settings.tokenSecret
    }
  }

  /** The non-expiring token stored on each user (deprecated upstream, still sent to clients). */
  generateLegacyToken(user: { id: string; username: string }): string {
    return jwt.sign({ userId: user.id, username: user.username }, this.secret)
  }

  generateAccessToken(user: { id: string; username: string }): string {
    return jwt.sign({ userId: user.id, username: user.username, jti: randomUUID(), type: 'access' }, this.secret, {
      expiresIn: this.accessTokenExpiry
    })
  }

  generateRefreshToken(user: { id: string; username: string }): string {
    return jwt.sign({ userId: user.id, username: user.username, jti: randomUUID(), type: 'refresh' }, this.secret, {
      expiresIn: this.refreshTokenExpiry
    })
  }

  generateApiKey(keyId: string, name: string, expiresIn?: number): string {
    return jwt.sign({ keyId, name, type: 'api' }, this.secret, expiresIn && expiresIn > 0 ? { expiresIn } : {})
  }

  /** Decodes and checks the signature; expiry is the caller's job (expired API keys get deactivated). */
  decode(token: string): TokenPayload | null {
    try {
      return jwt.verify(token, this.secret, { ignoreExpiration: true }) as TokenPayload
    } catch {
      return null
    }
  }

  /**
   * The user a bearer token (access token, legacy token or API key) stands for, or the reason it is refused.
   * Refresh tokens are refused here: they only work at /auth/refresh.
   */
  authenticate(token: string | undefined): { user: User } | { error: string } {
    if (!token) return { error: 'Invalid token' }
    const payload = this.decode(token)
    if (!payload) return { error: 'Invalid token' }
    const expired = !!payload.exp && payload.exp < Date.now() / 1000

    if (payload.type === 'api') {
      const key = payload.keyId ? apiKeys.byId(this.db, payload.keyId) : null
      if (!key?.isActive) return { error: 'Invalid API key' }
      if (expired) {
        apiKeys.update(this.db, key.id, { isActive: false })
        return { error: 'API key expired' }
      }
      const user = key.userId ? users.byId(this.db, key.userId) : null
      if (!user) return { error: 'Invalid API key' }
      if (!user.isActive) return { error: 'Invalid user' }
      return { user }
    }

    if (!payload.userId || payload.type === 'refresh') return { error: 'Invalid token' }
    if (expired) return { error: 'Token expired' }
    const user = users.byIdOrOldId(this.db, payload.userId)
    if (!user) return { error: 'Invalid token' }
    if (!user.isActive) return { error: 'Invalid user' }
    if (!payload.exp) {
      user.isOldToken = true
      oldTokenUsers.add(user.id)
    } else oldTokenUsers.delete(user.id)
    return { user }
  }

  createSession(user: User, ipAddress: string | null, userAgent: string | null): TokenPair {
    const accessToken = this.generateAccessToken(user)
    const refreshToken = this.generateRefreshToken(user)
    const now = toDbDate()
    this.db
      .prepare(
        `INSERT INTO sessions (id, ipAddress, userAgent, refreshToken, expiresAt, lastRefreshToken, lastRefreshTokenExpiresAt, createdAt, updatedAt, userId)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`
      )
      .run(randomUUID(), ipAddress, userAgent, refreshToken, toDbDate(Date.now() + this.refreshTokenExpiry * 1000), now, now, user.id)
    return { accessToken, refreshToken }
  }

  /** Swaps a session's refresh token for a new one; the old one stays valid for the grace period. */
  private rotate(session: SessionRow, user: User, gracePeriod = true): TokenPair {
    const accessToken = this.generateAccessToken(user)
    let refreshToken = this.generateRefreshToken(user)
    const { changes } = this.db
      .prepare(
        `UPDATE sessions SET refreshToken = ?, expiresAt = ?, lastRefreshToken = ?, lastRefreshTokenExpiresAt = ?, updatedAt = ?
         WHERE id = ? AND refreshToken = ?`
      )
      .run(
        refreshToken,
        toDbDate(Date.now() + this.refreshTokenExpiry * 1000),
        gracePeriod ? session.refreshToken : null,
        gracePeriod ? toDbDate(Date.now() + this.refreshTokenGracePeriod * 1000) : null,
        toDbDate(),
        session.id,
        session.refreshToken
      )
    if (changes === 0) {
      // Another request rotated it first: hand out the token it stored.
      refreshToken = this.db.prepare('SELECT refreshToken FROM sessions WHERE id = ?').pluck().get(session.id) as string
    }
    return { accessToken, refreshToken }
  }

  refresh(refreshToken: string): ({ user: User } & TokenPair) | { error: string } {
    let payload: TokenPayload
    try {
      payload = jwt.verify(refreshToken, this.secret) as TokenPayload
    } catch (err) {
      if ((err as Error).name === 'TokenExpiredError') {
        this.db.prepare('DELETE FROM sessions WHERE refreshToken = ?').run(refreshToken)
        return { error: 'Refresh token expired' }
      }
      return { error: 'Invalid refresh token' }
    }
    if (payload.type !== 'refresh') return { error: 'Invalid token type' }

    const session = this.db
      .prepare('SELECT * FROM sessions WHERE refreshToken = ? OR lastRefreshToken = ? LIMIT 1')
      .get(refreshToken, refreshToken) as SessionRow | undefined
    if (!session) return { error: 'Invalid refresh token' }

    let inGracePeriod = false
    if (session.refreshToken !== refreshToken) {
      const graceEnds = fromDbDate(session.lastRefreshTokenExpiresAt)
      if (!graceEnds || graceEnds <= new Date()) return { error: 'Invalid refresh token' }
      inGracePeriod = true
    } else if ((fromDbDate(session.expiresAt) ?? new Date(0)) < new Date()) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id)
      return { error: 'Refresh token expired' }
    }

    const user = payload.userId ? users.byId(this.db, payload.userId) : null
    if (!user?.isActive) return { error: 'User not found or inactive' }

    if (inGracePeriod) return { user, accessToken: this.generateAccessToken(user), refreshToken: session.refreshToken }
    return { user, ...this.rotate(session, user) }
  }

  /** Logout: drop the session that owns this refresh token. */
  invalidateRefreshToken(refreshToken: string): void {
    this.db.prepare('DELETE FROM sessions WHERE refreshToken = ?').run(refreshToken)
  }

  /** Logout everywhere: drop every session of the user who owns this refresh token. */
  invalidateAllSessionsForRefreshToken(refreshToken: string): void {
    const userId = this.db
      .prepare('SELECT userId FROM sessions WHERE refreshToken = ? OR lastRefreshToken = ? LIMIT 1')
      .pluck()
      .get(refreshToken, refreshToken) as string | undefined
    if (userId) this.db.prepare('DELETE FROM sessions WHERE userId = ?').run(userId)
  }

  /**
   * After a password change: end every session of `user`. If the request comes from that user's own session, keep
   * it alive with fresh tokens.
   */
  invalidateSessionsForUser(user: User, requester: User, currentRefreshToken: string | undefined): TokenPair | null {
    if (requester.id === user.id && currentRefreshToken) {
      const session = this.db
        .prepare('SELECT * FROM sessions WHERE userId = ? AND (refreshToken = ? OR lastRefreshToken = ?) LIMIT 1')
        .get(user.id, currentRefreshToken, currentRefreshToken) as SessionRow | undefined
      if (session) {
        const tokens = this.rotate(session, user, false)
        this.db.prepare('DELETE FROM sessions WHERE userId = ? AND id != ?').run(user.id, session.id)
        return tokens
      }
    }
    this.db.prepare('DELETE FROM sessions WHERE userId = ?').run(user.id)
    return null
  }
}
