import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem, PodcastEpisode } from '@/api/types'

const KEY = 'shelf.queue'

export interface QueueEntry {
  itemId: string
  episodeId: string | null
  title: string
  subtitle: string
  cover: string | null
}

export function queueEntry(item: LibraryItem, episode?: PodcastEpisode | null): QueueEntry {
  const meta = item.media.metadata
  return {
    itemId: item.id,
    episodeId: episode?.id ?? null,
    title: episode?.title ?? meta.title,
    subtitle: episode ? meta.title : (meta.authorName ?? meta.authors?.map((a) => a.name).join(', ') ?? ''),
    cover: abs.coverUrl(item, 200)
  }
}

/** What plays after the current book or episode. Kept on this device. */
export const useQueue = defineStore('queue', () => {
  const items = ref<QueueEntry[]>(JSON.parse(localStorage.getItem(KEY) ?? '[]'))
  watch(items, (v) => localStorage.setItem(KEY, JSON.stringify(v)), { deep: true })

  const same = (a: QueueEntry, b: Pick<QueueEntry, 'itemId' | 'episodeId'>) => a.itemId === b.itemId && a.episodeId === b.episodeId
  const has = (itemId: string, episodeId?: string | null) => items.value.some((e) => same(e, { itemId, episodeId: episodeId ?? null }))

  function add(entry: QueueEntry) {
    items.value = [...items.value.filter((e) => !same(e, entry)), entry]
  }
  function addNext(entry: QueueEntry) {
    items.value = [entry, ...items.value.filter((e) => !same(e, entry))]
  }
  function remove(i: number) {
    items.value = items.value.filter((_, j) => j !== i)
  }
  function move(i: number, by: -1 | 1) {
    const j = i + by
    if (j < 0 || j >= items.value.length) return
    const next = [...items.value]
    ;[next[i], next[j]] = [next[j], next[i]]
    items.value = next
  }
  function replace(entries: QueueEntry[]) {
    items.value = entries
  }
  function clear() {
    items.value = []
  }
  /** Take the next entry off the front. */
  function shift() {
    const [first, ...rest] = items.value
    items.value = rest
    return first
  }
  /** Remove an entry that has started playing by other means. */
  function drop(itemId: string, episodeId: string | null) {
    if (has(itemId, episodeId)) items.value = items.value.filter((e) => !same(e, { itemId, episodeId }))
  }

  return { items, has, add, addNext, remove, move, replace, clear, shift, drop }
})
