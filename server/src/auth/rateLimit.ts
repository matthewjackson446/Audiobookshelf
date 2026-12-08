/**
 * Failed-login limiter, like the official server's: only failures count, keyed by address and username,
 * RATE_LIMIT_AUTH_MAX (default 40, 0 disables) per RATE_LIMIT_AUTH_WINDOW ms (default 10 minutes).
 */
export class FailedAttemptLimiter {
  private readonly hits = new Map<string, number[]>()
  readonly max: number
  readonly windowMs: number
  readonly message: string

  constructor(env = process.env) {
    this.max = env.RATE_LIMIT_AUTH_MAX === '0' ? 0 : Number.parseInt(env.RATE_LIMIT_AUTH_MAX ?? '') > 0 ? Number.parseInt(env.RATE_LIMIT_AUTH_MAX!) : 40
    this.windowMs = Number.parseInt(env.RATE_LIMIT_AUTH_WINDOW ?? '') > 0 ? Number.parseInt(env.RATE_LIMIT_AUTH_WINDOW!) : 10 * 60 * 1000
    this.message = env.RATE_LIMIT_AUTH_MESSAGE || 'Too many authentication requests'
  }

  private recent(key: string, now: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (list.length) this.hits.set(key, list)
    else this.hits.delete(key)
    return list
  }

  isBlocked(key: string, now = Date.now()): boolean {
    return this.max > 0 && this.recent(key, now).length >= this.max
  }

  fail(key: string, now = Date.now()): void {
    if (this.max === 0) return
    this.hits.set(key, [...this.recent(key, now), now])
  }
}
