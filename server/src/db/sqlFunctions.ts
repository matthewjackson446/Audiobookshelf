import type { Db } from './index.js'

/**
 * SQL functions the official server gets from the nunicode SQLite extension in its Docker image: `unaccent()` and
 * a Unicode-aware, case-insensitive LIKE. Search uses them so "Bronte" finds "Brontë" and "émile" finds "Émile".
 */
export function unaccent(value: unknown): unknown {
  if (typeof value !== 'string') return value
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

const likeCache = new Map<string, RegExp>()

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function likeRegExp(pattern: string, escape: string | null): RegExp {
  const key = `${escape ?? ''}\u0000${pattern}`
  let re = likeCache.get(key)
  if (re) return re
  let src = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (escape && ch === escape && i + 1 < pattern.length) {
      src += escapeRegExp(pattern[++i]!)
    } else if (ch === '%') src += '[\\s\\S]*'
    else if (ch === '_') src += '[\\s\\S]'
    else src += escapeRegExp(ch)
  }
  re = new RegExp(`^${src}$`, 'iu')
  if (likeCache.size > 500) likeCache.clear()
  likeCache.set(key, re)
  return re
}

export function registerSqlFunctions(db: Db): void {
  db.function('unaccent', { deterministic: true }, unaccent as (v: unknown) => string)
  // like(pattern, value[, escape]) is what SQLite calls for `value LIKE pattern [ESCAPE e]`.
  db.function('like', { deterministic: true, varargs: true }, (pattern: unknown, value: unknown, escape?: unknown) => {
    if (pattern == null || value == null) return null
    return likeRegExp(String(pattern), typeof escape === 'string' ? escape : null).test(String(value)) ? 1 : 0
  })
}
