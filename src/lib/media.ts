import type { LibraryItem, MediaProgress } from '@/api/types'

/** A book with audio to play (an item can be an ebook only). Works on minified and expanded items. */
export function hasAudio(item: LibraryItem) {
  if (item.mediaType !== 'book') return false
  const m = item.media
  return !!(m.tracks?.length || m.numTracks || m.duration)
}

/** The ebook format the reader can open, if the item has one: 'epub' or 'pdf'. */
export function readableFormat(item: LibraryItem): 'epub' | 'pdf' | null {
  const f = (item.media.ebookFile?.ebookFormat ?? item.media.ebookFormat ?? '').toLowerCase()
  return f === 'epub' || f === 'pdf' ? f : null
}

/** Has any ebook (including formats the reader can't open, which can still be downloaded). */
export function hasEbook(item: LibraryItem) {
  return !!(item.media.ebookFile || item.media.ebookFormat)
}

/** Progress to show on a cover: listening progress, or reading progress for an ebook-only book. */
export function shownProgress(item: LibraryItem, p: MediaProgress | null | undefined) {
  if (!p) return 0
  return hasAudio(item) || item.mediaType !== 'book' ? p.progress : (p.ebookProgress ?? 0)
}
