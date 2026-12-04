<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { formatBytes, formatDuration, formatTime, stripHtml } from '@/lib/format'
import { hasAudio, hasEbook, readableFormat } from '@/lib/media'
import { isNetworkError } from '@/api/client'
import { useAuth } from '@/stores/auth'
import { useDownloads } from '@/stores/downloads'
import { usePendingProgress } from '@/stores/pendingProgress'
import { usePlayer } from '@/stores/player'
import { queueEntry, useQueue } from '@/stores/queue'
import AddToListDialog from '@/components/AddToListDialog.vue'
import DownloadButton from '@/components/DownloadButton.vue'
import EpisodeRow from '@/components/EpisodeRow.vue'
import Icon from '@/components/Icon.vue'

const props = defineProps<{ id: string }>()
const player = usePlayer()
const auth = useAuth()
const downloads = useDownloads()
const pending = usePendingProgress()
const queue = useQueue()
const item = ref<LibraryItem | null>(null)
const error = ref<string | null>(null)

watch(
  () => props.id,
  async (id) => {
    item.value = null
    error.value = null
    try {
      item.value = await abs.item(id)
    } catch (e) {
      // Offline: show what was saved with the download.
      const saved = isNetworkError(e) ? (downloads.get(id) ?? downloads.getEbook(id))?.item : null
      if (saved) item.value = saved
      else error.value = isNetworkError(e) ? "You're offline and this isn't downloaded." : e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const meta = computed(() => item.value?.media.metadata)
const cover = computed(() => (item.value ? abs.coverUrl(item.value, 800) : null))
const authorText = computed(() => meta.value?.authorName || meta.value?.author || '')
const narratorList = computed(() => (meta.value?.narrators?.length ? meta.value.narrators : (meta.value?.narratorName ?? '').split(', ').filter(Boolean)))
const narrators = computed(() => narratorList.value.join(', '))
// Live progress (or progress saved offline), falling back to what came with the item.
const progress = computed(() => (item.value ? (pending.latest(item.value.id) ?? item.value.userMediaProgress) : null))
const percent = computed(() => {
  const p = progress.value
  return p && p.duration ? Math.min(1, p.currentTime / p.duration) : 0
})
const queued = computed(() => !!item.value && queue.has(item.value.id))
const bookmarks = computed(() => (item.value ? auth.bookmarksFor(item.value.id) : []))
const isBook = computed(() => item.value?.mediaType === 'book')
const audio = computed(() => !!item.value && hasAudio(item.value))
const ebook = computed(() => (item.value && hasEbook(item.value) ? item.value.media.ebookFile : null))
const readable = computed(() => (item.value ? readableFormat(item.value) : null))
// Reading progress: the live copy, or the one fetched with the item, whichever is newer.
const readPercent = computed(() => {
  if (!item.value) return 0
  // Includes positions made offline and not yet uploaded.
  const known = pending.latestReading(item.value.id)
  const fetched = item.value.userMediaProgress
  const p = fetched?.ebookLocation && (!known || fetched.lastUpdate > known.lastUpdate) ? (fetched.ebookProgress ?? 0) : (known?.progress ?? 0)
  return Math.round(p * 100)
})
const addingTo = ref(false)
const isCurrent = computed(() => !!item.value && player.session?.libraryItemId === item.value.id && !player.session.episodeId)

// Podcast episodes: filter and sort.
const episodeFilter = ref<'all' | 'unplayed' | 'in-progress' | 'played'>('unplayed')
const oldestFirst = ref(false)
const episodeState = (epId: string) => {
  const p = auth.progressFor(item.value!.id, epId)
  return p?.isFinished ? 'played' : p && p.currentTime > 0 ? 'in-progress' : 'unplayed'
}
const allEpisodes = computed(() =>
  [...(item.value?.media.episodes ?? [])].sort((a, b) => ((b.publishedAt ?? 0) - (a.publishedAt ?? 0)) * (oldestFirst.value ? -1 : 1))
)
const episodes = computed(() => {
  const f = episodeFilter.value
  if (f === 'all') return allEpisodes.value
  // "Unplayed" includes ones in progress, as podcast apps usually do.
  return allEpisodes.value.filter((e) => (f === 'unplayed' ? episodeState(e.id) !== 'played' : episodeState(e.id) === f))
})
const latestUnplayed = computed(() =>
  [...(item.value?.media.episodes ?? [])].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).find((e) => episodeState(e.id) !== 'played')
)

function toggleQueue() {
  if (!item.value) return
  if (queued.value) queue.drop(item.value.id, null)
  else queue.add(queueEntry(item.value))
}

function playLabel() {
  if (isCurrent.value) return player.playing ? 'Pause' : 'Resume'
  if (progress.value?.isFinished) return 'Listen again'
  return progress.value?.currentTime ? 'Resume' : 'Play'
}
// The chapter you're in and the time left, shown beside Resume.
const resumeDetail = computed(() => {
  const p = progress.value
  if (!item.value || !p?.currentTime || p.isFinished) return ''
  const at = isCurrent.value ? player.currentTime : p.currentTime
  const chapters = item.value.media.chapters ?? []
  const i = chapters.findIndex((c) => at >= c.start && at < c.end)
  const left = formatDuration(Math.max(60, p.duration - at))
  return i >= 0 ? `Ch. ${i + 1} · ${left} left` : `${left} left`
})

// Tabs under the header. On larger screens About and Details sit in a side column instead.
type Tab = 'chapters' | 'bookmarks' | 'tracks' | 'about' | 'details'
const tab = ref<Tab>('chapters')
const tracks = computed(() => item.value?.media.tracks ?? [])
const tabs = computed(() => {
  const t: { key: Tab; label: string; wide?: boolean }[] = []
  if (item.value?.media.chapters?.length) t.push({ key: 'chapters', label: `Chapters ${item.value.media.chapters.length}`, wide: true })
  t.push({ key: 'about', label: 'About' }, { key: 'details', label: 'Details' })
  if (bookmarks.value.length) t.push({ key: 'bookmarks', label: `Bookmarks ${bookmarks.value.length}`, wide: true })
  if (tracks.value.length > 1) t.push({ key: 'tracks', label: `Tracks ${tracks.value.length}`, wide: true })
  return t
})
const hasWideTabs = computed(() => tabs.value.some((t) => t.wide))
// Start on the first tab (chapters when there are some) until you pick one; a new book starts over.
const tabPicked = ref(false)
watch(() => props.id, () => (tabPicked.value = false))
watch(
  () => tabs.value.map((t) => t.key).join(),
  () => {
    if (!tabPicked.value || !tabs.value.some((t) => t.key === tab.value)) tab.value = tabs.value[0]?.key ?? 'about'
  },
  { immediate: true }
)
function pickTab(t: Tab) {
  tab.value = t
  tabPicked.value = true
}
// Phones start on About when there's nothing wide to show; larger screens always show About beside the tabs.
const sideTab = (t: Tab) => t === 'about' || t === 'details'
const leftTab = computed(() => (sideTab(tab.value) ? (tabs.value.find((t) => t.wide)?.key ?? null) : tab.value))
const showMore = ref(false)
const description = computed(() => stripHtml(meta.value?.description))

const kind = computed(() => {
  if (!item.value) return ''
  if (!isBook.value) return 'Podcast'
  return audio.value && ebook.value ? 'Audiobook + ebook' : audio.value ? 'Audiobook' : 'Ebook'
})
const facts = computed(() => {
  const m = meta.value
  const i = item.value
  if (!m || !i) return []
  const out: { icon: 'clock' | 'chapters' | 'calendar' | 'building' | 'globe'; text: string }[] = []
  if (i.media.duration) out.push({ icon: 'clock', text: formatDuration(i.media.duration) })
  if (i.media.chapters?.length) out.push({ icon: 'chapters', text: `${i.media.chapters.length} chapters` })
  if (!isBook.value && i.media.episodes?.length) out.push({ icon: 'chapters', text: `${i.media.episodes.length} episodes` })
  if (m.publishedYear) out.push({ icon: 'calendar', text: m.publishedYear })
  if (m.publisher) out.push({ icon: 'building', text: m.publisher })
  if (m.language) out.push({ icon: 'globe', text: m.language })
  return out
})
const details = computed(() => {
  const m = meta.value
  const i = item.value
  if (!m || !i) return []
  const rows: [string, string][] = []
  if (!isBook.value && m.author) rows.push(['Author', m.author])
  if (m.publisher) rows.push(['Publisher', m.publisher])
  if (m.publishedDate || m.publishedYear) rows.push(['Published', m.publishedDate ? new Date(m.publishedDate).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : m.publishedYear!])
  if (m.language) rows.push(['Language', m.language])
  if (m.isbn) rows.push(['ISBN', m.isbn])
  if (m.asin) rows.push(['ASIN', m.asin])
  if (m.abridged) rows.push(['Abridged', 'Yes'])
  if (m.explicit) rows.push(['Explicit', 'Yes'])
  if (ebook.value) rows.push(['Ebook', ebook.value.ebookFormat.toUpperCase()])
  if (tracks.value.length) rows.push(['Audio', `${tracks.value.length} ${tracks.value.length === 1 ? 'file' : 'files'}`])
  if (i.size) rows.push(['Size', formatBytes(i.size)])
  if (i.addedAt) rows.push(['Added', new Date(i.addedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })])
  return rows
})
const tags = computed(() => [...(meta.value?.genres ?? []), ...(item.value?.media.tags ?? [])])
const currentAt = computed(() => (isCurrent.value ? player.currentTime : (progress.value?.currentTime ?? 0)))

function readLabel() {
  if (readPercent.value >= 100) return 'Read again'
  return readPercent.value > 0 ? `Continue reading · ${readPercent.value}%` : 'Read'
}

/** Save the ebook file (for formats the reader can't open). It needs the bearer token, so fetch then save. */
async function downloadEbook() {
  if (!item.value || !ebook.value) return
  const blob = new Blob([await abs.ebook(item.value.id)])
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: ebook.value.metadata.filename })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

function playFrom(start: number) {
  if (item.value) player.play(item.value.id, null, start)
}

async function toggleFinished() {
  if (!item.value) return
  await abs.markFinished(item.value.id, !progress.value?.isFinished)
  // The server pushes the new progress over the live connection; refetch in case it isn't connected.
  item.value = await abs.item(item.value.id)
}
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!item || !meta" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="relative">
    <div v-if="cover" class="pointer-events-none absolute inset-x-0 -top-16 h-[30rem] overflow-hidden opacity-35">
      <img :src="cover" class="h-full w-full scale-110 object-cover blur-3xl" alt="" />
      <div class="absolute inset-0 bg-gradient-to-b from-ink-950/20 to-ink-950" />
    </div>

    <div class="relative space-y-6 px-4 pt-4 pb-10 md:px-8 md:pt-2">
      <!-- Header -->
      <section class="flex items-end gap-4 md:gap-7">
        <img v-if="cover" :src="cover" :alt="meta.title" class="w-32 shrink-0 rounded-md shadow-2xl shadow-black/60 md:w-52" />
        <div class="min-w-0 flex-1 space-y-2 md:space-y-3">
          <p class="flex flex-wrap items-center gap-x-2 text-xs">
            <span class="hidden font-bold tracking-wider text-ink-500 uppercase md:inline">{{ kind }}</span>
            <template v-for="(s, i) in meta.series ?? []" :key="s.id">
              <span class="text-ink-500" :class="i === 0 ? 'hidden md:inline' : ''">·</span>
              <RouterLink :to="{ name: 'series', params: { libraryId: item.libraryId, seriesId: s.id } }" class="font-semibold text-accent hover:underline">
                {{ s.name }}<template v-if="s.sequence"> #{{ s.sequence }}</template>
              </RouterLink>
            </template>
          </p>
          <div>
            <h1 class="text-[22px] leading-tight font-extrabold tracking-tight md:text-4xl lg:text-[40px]">{{ meta.title }}</h1>
            <p v-if="meta.subtitle" class="mt-1 text-sm text-ink-300 md:text-[15px]">{{ meta.subtitle }}</p>
          </div>
          <p class="text-[13px] text-ink-500">
            <span class="font-semibold text-ink-100">
              <template v-if="meta.authors?.length">
                <template v-for="(a, i) in meta.authors" :key="a.id"><RouterLink :to="{ name: 'author', params: { id: a.id } }" class="hover:underline">{{ a.name }}</RouterLink><template v-if="i < meta.authors.length - 1">, </template></template>
              </template>
              <template v-else>{{ authorText }}</template>
            </span>
            <template v-if="narrators"><span class="md:hidden"><br /></span><span class="hidden md:inline"> · </span>Narrated by <span class="text-ink-300 md:font-semibold md:text-ink-100"><template v-for="(n, i) in narratorList" :key="n"><RouterLink :to="{ name: 'library', params: { libraryId: item!.libraryId }, query: { filter: `narrators:${n}` } }" class="hover:underline">{{ n }}</RouterLink><template v-if="i < narratorList.length - 1">, </template></template></span></template>
          </p>
          <ul class="hidden flex-wrap gap-x-4 gap-y-1 text-xs text-ink-300 md:flex">
            <li v-for="f in facts" :key="f.text" class="flex items-center gap-1.5"><Icon :name="f.icon" class="h-3.5 w-3.5 text-ink-500" />{{ f.text }}</li>
          </ul>
        </div>
      </section>
      <ul class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-300 md:hidden">
        <li v-for="f in facts" :key="f.text">{{ f.text }}</li>
      </ul>

      <!-- Actions -->
      <section class="flex flex-wrap items-center gap-x-2 gap-y-4">
        <template v-if="isBook">
          <button v-if="audio" class="btn-primary max-md:flex-1" @click="player.play(item.id)">
            <Icon :name="isCurrent && player.playing ? 'pause' : 'play'" class="h-4 w-4" />
            {{ playLabel() }}<span v-if="resumeDetail && !(isCurrent && player.playing)" class="font-medium text-ink-950/70">· {{ resumeDetail }}</span>
          </button>
          <RouterLink
            v-if="readable && (!auth.offline || downloads.hasEbook(item.id))"
            :to="{ name: 'reader', params: { id: item.id } }"
            :class="audio ? 'btn-secondary' : 'btn-primary max-md:flex-1'"
          >
            <Icon name="read" class="h-4 w-4" />{{ readLabel() }}
          </RouterLink>
          <button v-else-if="ebook && !auth.offline" class="btn-secondary" :title="`The reader can't open ${ebook.ebookFormat.toUpperCase()} files`" @click="downloadEbook">
            <Icon name="download" class="h-4 w-4" />Download {{ ebook.ebookFormat.toUpperCase() }}
          </button>
          <div class="flex w-full items-center justify-between gap-1 md:ml-2 md:w-auto md:justify-start">
            <DownloadButton v-if="audio" :item-id="item.id" compact class="act" />
            <DownloadButton v-if="readable && !auth.offline" :item-id="item.id" ebook compact class="act" />
            <button v-if="audio" class="act" :class="{ 'text-accent': queued }" :aria-label="queued ? 'Queued' : 'Add to queue'" :title="queued ? 'Queued · remove from queue' : 'Add to queue'" @click="toggleQueue">
              <Icon :name="queued ? 'check' : 'listPlus'" class="h-4.5 w-4.5" />
            </button>
            <button v-if="!auth.offline" class="act" aria-label="Add to…" title="Add to a collection or playlist" @click="addingTo = true">
              <Icon name="folderPlus" class="h-4.5 w-4.5" />
            </button>
            <button v-if="!auth.offline" class="act" :class="{ 'text-emerald-400': progress?.isFinished }" :aria-label="progress?.isFinished ? 'Mark not finished' : 'Mark finished'" :title="progress?.isFinished ? 'Finished · mark not finished' : 'Mark finished'" @click="toggleFinished">
              <Icon name="circleCheck" class="h-4.5 w-4.5" />
            </button>
          </div>
        </template>
        <button v-else-if="latestUnplayed" class="btn-primary max-w-full" @click="player.play(item.id, latestUnplayed.id)">
          <Icon name="play" class="h-4 w-4" /><span class="truncate">Play latest: {{ latestUnplayed.title }}</span>
        </button>

        <div v-if="isBook && ((audio && percent > 0) || (readable && readPercent > 0))" class="w-full space-y-1.5 md:ml-auto md:w-64">
          <div class="flex justify-between text-xs">
            <span v-if="audio && percent > 0" class="font-semibold">{{ progress?.isFinished ? 'Finished' : `${Math.round(percent * 100)}% listened` }}</span>
            <span v-if="readable && readPercent > 0" class="text-ink-500">{{ readPercent }}% read</span>
          </div>
          <div v-if="audio && percent > 0" class="h-1 overflow-hidden rounded-full bg-white/10"><div class="h-full bg-accent" :style="{ width: `${percent * 100}%` }" /></div>
          <div v-else class="h-1 overflow-hidden rounded-full bg-white/10"><div class="h-full bg-accent/70" :style="{ width: `${readPercent}%` }" /></div>
        </div>
      </section>
      <AddToListDialog v-if="addingTo" :item="item" @close="addingTo = false" />

      <!-- Body: tabs (chapters, bookmarks, tracks) beside About and Details -->
      <div class="grid gap-x-10 gap-y-4" :class="isBook && hasWideTabs ? 'lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]' : 'lg:grid-cols-[minmax(0,1fr)_22rem]'">
        <div class="min-w-0 space-y-2">
          <nav v-if="isBook" class="no-scrollbar flex gap-5 overflow-x-auto border-b border-ink-800 text-[13px]" aria-label="Book sections">
            <button
              v-for="t in tabs"
              :key="t.key"
              class="-mb-px shrink-0 border-b-2 py-2.5 font-medium whitespace-nowrap transition-colors"
              :class="[
                (tab === t.key || (sideTab(tab) && leftTab === t.key)) ? 'border-accent text-ink-100' : 'border-transparent text-ink-500 hover:text-ink-100',
                sideTab(t.key) ? 'lg:hidden' : '',
                sideTab(tab) && leftTab === t.key ? 'max-lg:border-transparent max-lg:text-ink-500' : '',
                sideTab(tab) && tab === t.key ? 'lg:border-transparent' : ''
              ]"
              @click="pickTab(t.key)"
            >
              {{ t.label }}
            </button>
          </nav>

          <!-- Wide tabs (always shown on large screens, when picked on phones) -->
          <div v-if="isBook" :class="{ 'max-lg:hidden': sideTab(tab) }">
            <ol v-if="leftTab === 'chapters'">
              <li v-for="(ch, i) in item.media.chapters" :key="ch.id">
                <button
                  class="flex h-10 w-full items-center gap-3.5 rounded-md px-2.5 text-left text-[13px] hover:bg-ink-800/70"
                  :class="isCurrent && player.currentChapter?.id === ch.id ? 'bg-accent/8 font-semibold text-accent' : ch.end <= currentAt && currentAt > 0 ? 'text-ink-500' : ''"
                  @click="playFrom(ch.start)"
                >
                  <span class="flex w-6 shrink-0 justify-end text-xs text-ink-500 tabular-nums">
                    <Icon v-if="isCurrent && player.currentChapter?.id === ch.id" name="playing" class="h-3.5 w-3.5 text-accent" />
                    <template v-else>{{ i + 1 }}</template>
                  </span>
                  <span class="flex-1 truncate">{{ ch.title }}</span>
                  <Icon v-if="ch.end <= currentAt && currentAt > 0" name="check" class="h-3.5 w-3.5 text-ink-500" />
                  <span class="hidden w-16 text-right text-xs text-ink-500 tabular-nums sm:block">{{ formatTime(ch.start) }}</span>
                  <span class="w-12 text-right text-xs text-ink-500 tabular-nums">{{ formatTime(ch.end - ch.start) }}</span>
                </button>
              </li>
            </ol>
            <ul v-else-if="leftTab === 'bookmarks'">
              <li v-for="b in bookmarks" :key="b.time" class="flex items-center gap-3 rounded-md px-2.5 py-2 text-[13px] hover:bg-ink-800/70">
                <button class="flex flex-1 items-center gap-4 truncate text-left" @click="playFrom(b.time)">
                  <span class="w-16 text-xs text-accent tabular-nums">{{ formatTime(b.time) }}</span>
                  <span class="truncate">{{ b.title }}</span>
                </button>
                <button class="icon-btn h-7 w-7 hover:text-red-300" aria-label="Delete bookmark" @click="player.removeBookmark(b.libraryItemId, b.time)">
                  <Icon name="trash" class="h-4 w-4" />
                </button>
              </li>
            </ul>
            <ol v-else-if="leftTab === 'tracks'">
              <li v-for="t in tracks" :key="t.index" class="flex h-10 items-center gap-3.5 px-2.5 text-[13px]">
                <span class="w-6 text-right text-xs text-ink-500 tabular-nums">{{ t.index }}</span>
                <span class="flex-1 truncate">{{ t.title }}</span>
                <span v-if="t.metadata?.size" class="text-xs text-ink-500">{{ formatBytes(t.metadata.size) }}</span>
                <span class="w-14 text-right text-xs text-ink-500 tabular-nums">{{ formatTime(t.duration) }}</span>
              </li>
            </ol>
          </div>

          <!-- Podcast episodes -->
          <section v-if="!isBook && allEpisodes.length" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h2 class="text-[17px] font-bold">Episodes <span class="text-sm font-normal text-ink-500">{{ allEpisodes.length }}</span></h2>
              <div class="flex items-center gap-2">
                <label class="chip relative">
                  {{ { unplayed: 'Unplayed', 'in-progress': 'In progress', played: 'Played', all: 'All' }[episodeFilter] }}
                  <Icon name="down" class="h-3 w-3 opacity-70" />
                  <select v-model="episodeFilter" class="absolute inset-0 cursor-pointer opacity-0" aria-label="Show episodes">
                    <option value="unplayed">Unplayed</option>
                    <option value="in-progress">In progress</option>
                    <option value="played">Played</option>
                    <option value="all">All</option>
                  </select>
                </label>
                <button class="chip" @click="oldestFirst = !oldestFirst"><Icon name="sort" class="h-3 w-3" />{{ oldestFirst ? 'Oldest first' : 'Newest first' }}</button>
              </div>
            </div>
            <p v-if="!episodes.length" class="text-sm text-ink-500">No {{ episodeFilter === 'all' ? '' : episodeFilter.replace('-', ' ') }} episodes.</p>
            <ul v-else>
              <EpisodeRow v-for="ep in episodes" :key="ep.id" :item="item" :episode="ep" />
            </ul>
          </section>
        </div>

        <!-- About and details: a side column on large screens, tabs on phones -->
        <aside class="space-y-6 lg:col-start-2 lg:row-start-1 lg:pt-3" :class="{ 'max-lg:hidden': isBook && !sideTab(tab) }">
          <section class="space-y-2" :class="{ 'max-lg:hidden': isBook && tab === 'details' }">
            <h2 class="hidden text-sm font-bold lg:block">About</h2>
            <p v-if="description" class="text-[13px] leading-relaxed whitespace-pre-line text-ink-300" :class="{ 'line-clamp-6': !showMore }">{{ description }}</p>
            <p v-else class="text-[13px] text-ink-500">No description.</p>
            <button v-if="description.length > 320" class="text-xs font-semibold hover:underline" @click="showMore = !showMore">{{ showMore ? 'Show less' : 'Read more' }}</button>
            <ul v-if="tags.length" class="flex flex-wrap gap-1.5 pt-2">
              <li v-for="g in tags" :key="g" class="rounded-full bg-ink-800 px-2.5 py-1 text-[11px] font-medium text-ink-300">{{ g }}</li>
            </ul>
          </section>
          <section v-if="details.length" class="space-y-2" :class="{ 'max-lg:hidden': isBook && tab === 'about' }">
            <h2 class="hidden text-sm font-bold lg:block">Details</h2>
            <dl class="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-1.5 text-xs">
              <template v-for="[k, v] in details" :key="k">
                <dt class="text-ink-500">{{ k }}</dt>
                <dd class="truncate text-ink-300" :title="v">{{ v }}</dd>
              </template>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.act {
  @apply flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/6 text-ink-300 transition-colors hover:bg-white/12 hover:text-ink-100;
}
</style>
