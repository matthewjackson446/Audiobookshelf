/** Title, name and sorting helpers, matching the official server's utils. */

/** Splits a title into [title without its sorting prefix, prefix]. e.g. "The Book" => ["Book", "The"]. */
export function getTitleParts(title: string | null | undefined, prefixes: string[]): [string, string | null] {
  if (!title) return ['', null]
  for (const prefix of prefixes) {
    if (title.toLowerCase().startsWith(`${prefix} `)) {
      return [title.slice(prefix.length + 1), prefix.slice(0, 1).toUpperCase() + prefix.slice(1)]
    }
  }
  return [title, null]
}

/** "The Good Book" => "Good Book, The". */
export function getTitlePrefixAtEnd(title: string | null | undefined, prefixes: string[]): string | null | undefined {
  const [sort, prefix] = getTitleParts(title, prefixes)
  return prefix ? `${sort}, ${prefix}` : title
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Upstream sorts with fast-sort and this collator as its comparer. The collator turns every value into a string,
 * so null sorts as "null" and undefined as "undefined": copied as is so lists come out in the same order.
 */
export const naturalCompare = (a: unknown, b: unknown) => collator.compare(String(a), String(b))

export type SortKey<T> = { asc: (item: T) => unknown } | { desc: (item: T) => unknown }

/** fast-sort's `naturalSort(items).by([...])`: each key breaks ties in the one before. */
export function naturalSortBy<T>(items: T[], keys: SortKey<T>[]): T[] {
  return [...items].sort((a, b) => {
    for (const k of keys) {
      const [fn, order] = 'asc' in k ? [k.asc, 1] : [k.desc, -1]
      const va = fn(a)
      const vb = fn(b)
      const eq = naturalCompare(va, vb) * order
      if (eq !== 0 && !(va == null && vb == null)) return eq
    }
    return 0
  })
}

/** fast-sort's `naturalSort(items).asc(key)`. */
export function naturalSortAsc<T>(items: T[], key: (item: T) => unknown = (v) => v): T[] {
  return naturalSortBy(items, [{ asc: key }])
}

/** Filter values in URLs are base64 (then URI-encoded), e.g. `genres.RmFudGFzeQ%3D%3D`. */
export function decodeFilterValue(text: string): string | null {
  try {
    return Buffer.from(decodeURIComponent(text), 'base64').toString()
  } catch {
    return null
  }
}

/** Book sequences ("1", "2.5", "") compared the way upstream sorts series books. */
export function compareSequence(a: string | null | undefined, b: string | null | undefined): number {
  if (!a) return 1
  if (!b) return -1
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}
