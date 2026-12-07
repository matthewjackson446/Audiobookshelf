<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { admin, type AdminLibrary, type LibraryStatsDetail, type ServerStats, type YearStats } from '@/api/admin'
import { formatBytes, formatDuration } from '@/lib/format'

// Stats: the whole server, one library in detail, and a year of adding and listening.
const server = ref<ServerStats | null>(null)
const libraries = ref<AdminLibrary[]>([])
const libraryId = ref('')
const library = ref<LibraryStatsDetail | null>(null)
const thisYear = new Date().getFullYear()
const year = ref(thisYear)
const yearStats = ref<YearStats | null>(null)
const error = ref<string | null>(null)

const years = Array.from({ length: 10 }, (_, i) => thisYear - i)
const isBooks = computed(() => libraries.value.find((l) => l.id === libraryId.value)?.mediaType !== 'podcast')

onMounted(async () => {
  try {
    const [s, libs] = await Promise.all([admin.serverStats(), admin.libraries()])
    server.value = s
    libraries.value = libs
    libraryId.value = libs[0]?.id ?? ''
  } catch (e) {
    error.value = text(e)
  }
})

watch(libraryId, async (id) => {
  library.value = null
  if (!id) return
  try {
    const s = await admin.libraryStats(id)
    if (id === libraryId.value) library.value = s
  } catch (e) {
    error.value = text(e)
  }
})

watch(
  year,
  async (y) => {
    yearStats.value = null
    try {
      const s = await admin.yearStats(y)
      if (y === year.value) yearStats.value = s
    } catch (e) {
      error.value = text(e)
    }
  },
  { immediate: true }
)

function text(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
/** Long totals in hours, short ones as "3h 5m". */
const time = (s: number) => (s >= 36000 ? `${Math.round(s / 3600).toLocaleString()} hours` : s > 0 && s < 30 ? 'under 1m' : formatDuration(s) || '0m')
const n = (v: number | undefined) => (v ?? 0).toLocaleString()
const pct = (v: number, max: number) => `${max ? Math.max(2, Math.round((v / max) * 100)) : 0}%`
</script>

<template>
  <div class="space-y-10">
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>

    <section class="space-y-3" aria-labelledby="server-h">
      <h2 id="server-h" class="text-xl font-semibold">Server</h2>
      <p v-if="!server" class="text-ink-500">Loading…</p>
      <div v-else class="overflow-x-auto rounded-xl bg-ink-900">
        <table class="w-full text-sm" data-testid="server-stats">
          <thead class="text-left text-xs text-ink-500">
            <tr>
              <th class="px-4 py-2 font-normal"></th>
              <th class="px-4 py-2 text-right font-normal">Items</th>
              <th class="px-4 py-2 text-right font-normal">Audio files</th>
              <th class="px-4 py-2 text-right font-normal">Size</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-ink-800 tabular-nums">
            <tr v-for="[label, s] in [['Books', server.books], ['Podcasts', server.podcasts], ['Total', server.total]] as const" :key="label" :class="{ 'font-semibold': label === 'Total' }">
              <th class="px-4 py-2 text-left font-medium">{{ label }}</th>
              <td class="px-4 py-2 text-right">{{ n(s.numItems) }}</td>
              <td class="px-4 py-2 text-right">{{ n(s.numAudioFiles) }}</td>
              <td class="px-4 py-2 text-right">{{ formatBytes(s.totalSize) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="space-y-3" aria-labelledby="library-h">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="library-h" class="text-xl font-semibold">Library</h2>
        <select v-if="libraries.length > 1" v-model="libraryId" class="input-field w-auto!" aria-label="Library">
          <option v-for="l in libraries" :key="l.id" :value="l.id">{{ l.name }}</option>
        </select>
      </div>
      <p v-if="!libraries.length && server" class="text-ink-500">No libraries yet.</p>
      <p v-else-if="!library" class="text-ink-500">Loading…</p>
      <template v-else>
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="library-stats">
          <div v-for="[label, value] in [
              ['Items', n(library.totalItems)],
              ['Length', time(library.totalDuration)],
              ['Size', formatBytes(library.totalSize)],
              ['Audio tracks', n(library.numAudioTracks)],
              ...(isBooks ? [['Authors', n(library.totalAuthors)]] : []),
              ['Genres', n(library.totalGenres)]
            ]" :key="label" class="rounded-xl bg-ink-900 px-4 py-3">
            <dt class="text-xs text-ink-500">{{ label }}</dt>
            <dd class="text-lg font-semibold tabular-nums">{{ value }}</dd>
          </div>
        </dl>
        <div class="grid gap-4 md:grid-cols-2">
          <div v-if="library.authorsWithCount?.length" class="space-y-2 rounded-xl bg-ink-900 p-4">
            <h3 class="text-sm font-medium">Top authors</h3>
            <ol class="space-y-1.5 text-sm">
              <li v-for="a in library.authorsWithCount" :key="a.id" class="grid grid-cols-[1fr_auto] items-center gap-x-3">
                <RouterLink :to="{ name: 'author', params: { id: a.id } }" class="truncate hover:underline">{{ a.name }}</RouterLink>
                <span class="text-xs text-ink-500 tabular-nums">{{ a.count }}</span>
                <span class="col-span-2 h-1 rounded-full bg-ink-800"><span class="block h-1 rounded-full bg-accent/70" :style="{ width: pct(a.count, library.authorsWithCount[0]!.count) }" /></span>
              </li>
            </ol>
          </div>
          <div v-if="library.genresWithCount.length" class="space-y-2 rounded-xl bg-ink-900 p-4">
            <h3 class="text-sm font-medium">Top genres</h3>
            <ol class="space-y-1.5 text-sm">
              <li v-for="g in library.genresWithCount.slice(0, 10)" :key="g.genre" class="grid grid-cols-[1fr_auto] items-center gap-x-3">
                <span class="truncate">{{ g.genre }}</span>
                <span class="text-xs text-ink-500 tabular-nums">{{ g.count }}</span>
                <span class="col-span-2 h-1 rounded-full bg-ink-800"><span class="block h-1 rounded-full bg-accent/70" :style="{ width: pct(g.count, library.genresWithCount[0]!.count) }" /></span>
              </li>
            </ol>
          </div>
          <div v-if="library.longestItems.length" class="space-y-2 rounded-xl bg-ink-900 p-4">
            <h3 class="text-sm font-medium">Longest</h3>
            <ol class="space-y-1 text-sm">
              <li v-for="i in library.longestItems" :key="i.id" class="flex gap-3">
                <RouterLink :to="{ name: 'item', params: { id: i.id } }" class="min-w-0 flex-1 truncate hover:underline">{{ i.title }}</RouterLink>
                <span class="text-xs text-ink-500 tabular-nums">{{ formatDuration(i.duration ?? 0) || '–' }}</span>
              </li>
            </ol>
          </div>
          <div v-if="library.largestItems.length" class="space-y-2 rounded-xl bg-ink-900 p-4">
            <h3 class="text-sm font-medium">Largest</h3>
            <ol class="space-y-1 text-sm">
              <li v-for="i in library.largestItems" :key="i.id" class="flex gap-3">
                <RouterLink :to="{ name: 'item', params: { id: i.id } }" class="min-w-0 flex-1 truncate hover:underline">{{ i.title }}</RouterLink>
                <span class="text-xs text-ink-500 tabular-nums">{{ formatBytes(i.size) }}</span>
              </li>
            </ol>
          </div>
        </div>
      </template>
    </section>

    <section class="space-y-3" aria-labelledby="year-h">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="year-h" class="text-xl font-semibold">Year in review</h2>
        <select v-model.number="year" class="input-field w-auto!" aria-label="Year">
          <option v-for="y in years" :key="y" :value="y">{{ y }}</option>
        </select>
      </div>
      <p class="text-sm text-ink-500">Everyone’s listening on this server, and the books added, in {{ year }}.</p>
      <p v-if="!yearStats" class="text-ink-500">Loading…</p>
      <template v-else>
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="year-stats">
          <div v-for="[label, value, sub] in [
              ['Listened', time(yearStats.totalListeningTime), `${n(yearStats.numListeningSessions)} sessions`],
              ['Books added', n(yearStats.numBooksAdded), yearStats.numBooksAdded ? time(yearStats.totalBooksAddedDuration) : ''],
              ['Authors added', n(yearStats.numAuthorsAdded), ''],
              ['Books by year end', n(yearStats.numBooks), formatBytes(yearStats.totalBooksSize)]
            ]" :key="label" class="rounded-xl bg-ink-900 px-4 py-3">
            <dt class="text-xs text-ink-500">{{ label }}</dt>
            <dd class="text-lg font-semibold tabular-nums">{{ value }}</dd>
            <dd v-if="sub" class="text-xs text-ink-500">{{ sub }}</dd>
          </div>
        </dl>
        <div v-if="yearStats.topAuthors.length || yearStats.topNarrators.length || yearStats.topGenres.length" class="grid gap-4 sm:grid-cols-3">
          <div v-for="[label, list] in [
              ['Most listened authors', yearStats.topAuthors.map((a) => [a.name, a.time] as const)],
              ['Most listened narrators', yearStats.topNarrators.map((a) => [a.name, a.time] as const)],
              ['Most listened genres', yearStats.topGenres.map((a) => [a.genre, a.time] as const)]
            ] as const" :key="label" class="space-y-2 rounded-xl bg-ink-900 p-4">
            <h3 class="text-sm font-medium">{{ label }}</h3>
            <p v-if="!list.length" class="text-sm text-ink-500">None</p>
            <ol v-else class="space-y-1 text-sm">
              <li v-for="[name, t] in list" :key="name" class="flex gap-3">
                <span class="min-w-0 flex-1 truncate">{{ name }}</span>
                <span class="text-xs text-ink-500 tabular-nums">{{ time(t) }}</span>
              </li>
            </ol>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>
