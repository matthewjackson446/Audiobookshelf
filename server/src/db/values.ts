/**
 * Values as the official server's Sequelize layer stores them in SQLite, so rows we write and rows we import look
 * the same: dates as "YYYY-MM-DD HH:MM:SS.SSS +00:00", booleans as 0/1, JSON as text.
 */

/** A date as Sequelize writes it to SQLite. */
export function toDbDate(value: Date | number = new Date()): string {
  const d = typeof value === 'number' ? new Date(value) : value
  return `${d.toISOString().replace('T', ' ').replace('Z', '')} +00:00`
}

/** Reads a stored date. Accepts Sequelize's format, ISO strings and epoch milliseconds. */
export function fromDbDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return new Date(value)
  if (value instanceof Date) return value
  const s = String(value)
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s)
  const d = m ? new Date(`${m[1]}T${m[2]}${m[3] ?? 'Z'}`) : new Date(s)
  return Number.isNaN(d.valueOf()) ? null : d
}

/** Milliseconds since the epoch, or null, as the official server's JSON reports dates. */
export function dbDateMs(value: unknown): number | null {
  return fromDbDate(value)?.valueOf() ?? null
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined || value === '') return fallback
  if (typeof value !== 'string') return value as T
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function toDbBool(value: unknown): 0 | 1 {
  return value ? 1 : 0
}
