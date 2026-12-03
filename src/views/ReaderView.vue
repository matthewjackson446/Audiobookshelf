<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import type { LibraryItem } from '@/api/types'
import { readableFormat } from '@/lib/media'
import { useDownloads } from '@/stores/downloads'
import { usePendingProgress } from '@/stores/pendingProgress'
import Icon from '@/components/Icon.vue'

// Full-screen ebook reader. The reader components (epub.js, pdf.js) load only when a book is opened.
// The position is saved to the server as the official apps do (ebookLocation + ebookProgress), so they pick it up.
// A downloaded ebook opens from this device (and works offline); positions made offline are uploaded later.
const EpubReader = defineAsyncComponent(() => import('@/components/reader/EpubReader.vue'))
const PdfReader = defineAsyncComponent(() => import('@/components/reader/PdfReader.vue'))

const props = defineProps<{ id: string }>()
const downloads = useDownloads()
const pending = usePendingProgress()
const router = useRouter()
const item = ref<LibraryItem | null>(null)
const data = ref<ArrayBuffer | null>(null)
const error = ref<string | null>(null)
const fraction = ref(0)
const format = computed(() => (item.value ? readableFormat(item.value) : null))
// Where to open: the saved position, read once when the book loads.
const start = ref<string | null>(null)

watch(
  () => props.id,
  async (id) => {
    item.value = data.value = null
    error.value = null
    const saved = downloads.getEbook(id)
    try {
      let it: LibraryItem
      try {
        it = await abs.item(id)
      } catch (e) {
        if (!saved || !isNetworkError(e)) throw e
        it = saved.item // offline: the copy saved with the download
      }
      if (!readableFormat(it)) throw new Error('This item has no EPUB or PDF to read.')
      const p = pending.latestReading(id)
      start.value = p?.location ?? it.userMediaProgress?.ebookLocation ?? null
      fraction.value = p?.progress ?? it.userMediaProgress?.ebookProgress ?? 0
      data.value = (saved ? await downloads.ebookData(id) : null) ?? (await abs.ebook(id))
      item.value = it
    } catch (e) {
      error.value = isNetworkError(e) ? "You're offline and this ebook isn't downloaded." : e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

// Save at most every few seconds while turning pages, and once more on leaving.
let pendingSave: { location: string; fraction: number } | null = null
let timer: ReturnType<typeof setTimeout> | null = null
function flush() {
  if (timer) clearTimeout(timer)
  timer = null
  if (!pendingSave) return
  const { location, fraction: f } = pendingSave
  pendingSave = null
  abs.updateEbookProgress(props.id, location, f).catch((e) => {
    if (isNetworkError(e)) pending.saveReading(props.id, location, f) // uploaded when back online
  })
}
function onRelocate(location: string, f: number) {
  fraction.value = f
  pendingSave = { location, fraction: Math.round(f * 10000) / 10000 }
  timer ??= setTimeout(flush, 3000)
}
onBeforeUnmount(flush)
window.addEventListener('pagehide', flush)
onBeforeUnmount(() => window.removeEventListener('pagehide', flush))

function close() {
  flush()
  if (window.history.state?.back) router.back()
  else router.push({ name: 'item', params: { id: props.id } })
}
</script>

<template>
  <div class="fixed inset-0 z-40 flex flex-col bg-ink-950" data-testid="reader">
    <header class="flex items-center gap-3 border-b border-ink-800 px-3 py-2">
      <button class="rounded-full p-2 text-ink-300 hover:bg-ink-800 hover:text-ink-100" aria-label="Close reader" @click="close"><Icon name="close" class="h-5 w-5" /></button>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">{{ item?.media.metadata.title ?? 'Loading…' }}</p>
        <p v-if="item" class="truncate text-xs text-ink-500">{{ item.media.metadata.authorName }}</p>
      </div>
      <span class="text-xs text-ink-500 tabular-nums" aria-label="Reading progress">{{ Math.round(fraction * 100) }}%</span>
    </header>
    <div class="h-0.5 bg-ink-800"><div class="h-full bg-accent transition-[width]" :style="{ width: `${fraction * 100}%` }" /></div>

    <p v-if="error" class="p-10 text-red-300">{{ error }}</p>
    <p v-else-if="!item || !data" class="p-10 text-ink-500">Opening the book…</p>
    <EpubReader v-else-if="format === 'epub'" :data="data" :start="start" @relocate="onRelocate" />
    <PdfReader v-else-if="format === 'pdf'" :data="data" :start="start" @relocate="onRelocate" />
  </div>
</template>
