<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { admin, type AdminLibrary, type DuplicateGroup, type MatchProgress, type MatchProposal, type ReviewField, type ReviewFieldValue, type ReviewItem } from '@/api/admin'
import { ApiError } from '@/api/client'
import { formatBytes, formatDuration } from '@/lib/format'

// Review queues (TaleVault Server only): matches held for approval field by field, and possible duplicates.
const libraries = ref<AdminLibrary[]>([])
const libraryId = ref('')
const providers = ref<{ value: string; text: string }[]>([])
const provider = ref('google')
const unsupported = ref(false)
const error = ref<string | null>(null)

const matches = ref<MatchProposal[]>([])
const progress = ref<MatchProgress | null>(null)
const shown = ref(10)
/** Per match: the fields ticked to save, and whether to use its cover. */
const picks = ref<Record<string, { keys: ReviewField['key'][]; cover: boolean }>>({})
const busy = ref<string | null>(null)
const notice = ref<string | null>(null)

const groups = ref<DuplicateGroup[] | null>(null)
const confirmDelete = ref<string | null>(null)

let timer: number | undefined

const LABELS: Record<ReviewField['key'], string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  authors: 'Authors',
  narrators: 'Narrators',
  series: 'Series',
  publishedYear: 'Year',
  publisher: 'Publisher',
  description: 'Description',
  genres: 'Genres',
  language: 'Language',
  isbn: 'ISBN',
  asin: 'ASIN'
}

onMounted(async () => {
  try {
    const [libs, provs] = await Promise.all([admin.libraries(), admin.bookProviders().catch(() => [])])
    libraries.value = libs.filter((l) => l.mediaType === 'book')
    providers.value = provs
    libraryId.value = libraries.value[0]?.id ?? ''
  } catch (e) {
    error.value = text(e)
  }
})
onBeforeUnmount(() => clearTimeout(timer))

watch(libraryId, (id) => {
  matches.value = []
  groups.value = null
  progress.value = null
  if (!id) return
  const lib = libraries.value.find((l) => l.id === id)
  if (lib?.provider && providers.value.some((p) => p.value === lib.provider)) provider.value = lib.provider
  void loadMatches()
  void loadDuplicates()
})

function text(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

async function loadMatches() {
  clearTimeout(timer)
  const id = libraryId.value
  try {
    const r = await admin.matchReview(id)
    if (id !== libraryId.value) return
    for (const m of r.matches) if (!picks.value[m.itemId]) picks.value[m.itemId] = defaults(m)
    matches.value = r.matches.sort((a, b) => a.title.localeCompare(b.title))
    progress.value = r.progress
    if (r.progress && !r.progress.finished) timer = window.setTimeout(loadMatches, 1500)
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) unsupported.value = true
    else error.value = text(e)
  }
}

async function loadDuplicates() {
  const id = libraryId.value
  try {
    const g = await admin.duplicates(id)
    if (id === libraryId.value) groups.value = g
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) unsupported.value = true
    else error.value = text(e)
  }
}

/** Blanks are ticked to fill; anything that would replace a value is left for you to tick. */
function defaults(m: MatchProposal) {
  return { keys: m.fields.filter((f) => isBlank(f.current)).map((f) => f.key), cover: !!m.cover && !m.hasCover }
}
const isBlank = (v: ReviewFieldValue) => v === null || v === '' || (Array.isArray(v) && !v.length)

function show(v: ReviewFieldValue): string {
  if (v === null || v === '') return '—'
  if (typeof v === 'string') return v
  if (!v.length) return '—'
  if (typeof v[0] === 'string') return (v as string[]).join(', ')
  return (v as { name: string; sequence: string | null }[]).map((s) => (s.sequence ? `${s.name} #${s.sequence}` : s.name)).join(', ')
}

async function find() {
  busy.value = 'find'
  error.value = null
  notice.value = null
  try {
    progress.value = await admin.findMatches(libraryId.value, provider.value)
    timer = window.setTimeout(loadMatches, 800)
  } catch (e) {
    error.value = text(e)
  } finally {
    busy.value = null
  }
}

const running = computed(() => !!progress.value && !progress.value.finished)
const count = (m: MatchProposal) => picks.value[m.itemId]!.keys.length + (picks.value[m.itemId]!.cover ? 1 : 0)

function toggle(m: MatchProposal, key: ReviewField['key'], on: boolean) {
  const p = picks.value[m.itemId]!
  p.keys = on ? [...p.keys, key] : p.keys.filter((k) => k !== key)
}

async function approve(m: MatchProposal) {
  const p = picks.value[m.itemId]!
  busy.value = m.itemId
  error.value = null
  try {
    await admin.approveMatch(m, p.keys, p.cover)
    notice.value = `Saved ${count(m)} ${count(m) === 1 ? 'change' : 'changes'} to “${m.title}”.`
    matches.value = matches.value.filter((x) => x.itemId !== m.itemId)
  } catch (e) {
    error.value = `Couldn’t save “${m.title}”: ${text(e)}`
  } finally {
    busy.value = null
  }
}

async function reject(m: MatchProposal) {
  busy.value = m.itemId
  error.value = null
  try {
    await admin.rejectMatch(m.itemId)
    matches.value = matches.value.filter((x) => x.itemId !== m.itemId)
  } catch (e) {
    error.value = text(e)
  } finally {
    busy.value = null
  }
}

async function dismiss(g: DuplicateGroup) {
  busy.value = g.key
  try {
    await admin.dismissDuplicate(g.key)
    groups.value = groups.value?.filter((x) => x.key !== g.key) ?? null
  } catch (e) {
    error.value = text(e)
  } finally {
    busy.value = null
  }
}

async function deleteFiles(g: DuplicateGroup, i: ReviewItem) {
  busy.value = i.id
  error.value = null
  try {
    await admin.deleteItemFiles(i.id)
    confirmDelete.value = null
    notice.value = `Deleted “${i.title}” from ${i.relPath}.`
    const left = g.items.filter((x) => x.id !== i.id)
    groups.value = (groups.value ?? []).flatMap((x) => (x.key !== g.key ? [x] : left.length > 1 ? [{ ...x, items: left }] : []))
  } catch (e) {
    error.value = `Couldn’t delete “${i.title}”: ${text(e)}`
  } finally {
    busy.value = null
  }
}

const cover = (id: string) => `/api/items/${id}/cover?width=96`
const hideBroken = (e: Event) => ((e.target as HTMLImageElement).style.opacity = '0')
const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' })
const facts = (i: ReviewItem) =>
  [formatDuration(i.duration), i.size ? formatBytes(i.size) : '', `${i.numAudioFiles} ${i.numAudioFiles === 1 ? 'file' : 'files'}`, i.hasEbook ? 'ebook' : '', i.addedAt ? `added ${date(i.addedAt)}` : '']
    .filter(Boolean)
    .join(' · ')
</script>

<template>
  <div class="space-y-10">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-xl font-semibold">Review</h2>
      <select v-if="libraries.length > 1" v-model="libraryId" class="input-field w-auto!" aria-label="Library">
        <option v-for="l in libraries" :key="l.id" :value="l.id">{{ l.name }}</option>
      </select>
    </div>
    <p v-if="unsupported" class="text-ink-500">Review needs TaleVault Server: this server doesn’t have it.</p>
    <p v-else-if="!libraries.length && !error" class="text-ink-500">Review works on book libraries, and there are none yet.</p>
    <template v-else>
      <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
      <p v-if="notice" class="text-sm text-emerald-300" role="status">{{ notice }}</p>

      <section class="space-y-3" aria-labelledby="matches-h">
        <h3 id="matches-h" class="text-lg font-semibold">Matches waiting <span v-if="matches.length" class="text-ink-500">{{ matches.length }}</span></h3>
        <p class="text-sm text-ink-500">
          Find matches looks up every book with a metadata provider and keeps what it would change here. Nothing is written until you approve it, and only the
          fields you tick. Blanks it would fill are ticked for you.
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <select v-model="provider" class="input-field w-auto!" aria-label="Provider" :disabled="running">
            <option v-for="p in providers" :key="p.value" :value="p.value">{{ p.text }}</option>
          </select>
          <button class="btn-primary h-9 px-4 text-xs" :disabled="running || busy === 'find' || !libraryId" @click="find">Find matches</button>
          <span v-if="progress && running" class="text-xs text-ink-300" role="status">Looking up {{ progress.done }} of {{ progress.total }} · {{ progress.found }} found</span>
          <span v-else-if="progress?.finished" class="text-xs text-ink-500">
            Last run looked up {{ progress.done }} {{ progress.done === 1 ? 'book' : 'books' }} and found {{ progress.found }} to review{{ progress.error ? ` (stopped: ${progress.error})` : '' }}.
          </span>
        </div>
        <div v-if="progress && running" class="h-1 overflow-hidden rounded-full bg-ink-800">
          <div class="h-1 rounded-full bg-accent transition-all" :style="{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }" />
        </div>
        <p v-if="!matches.length && !running" class="text-ink-500">No matches are waiting.</p>
        <ul v-else class="space-y-3" data-testid="match-list">
          <li v-for="m in matches.slice(0, shown)" :key="m.itemId" class="space-y-3 rounded-xl bg-ink-900 p-4">
            <div class="flex items-center gap-3">
              <span class="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-ink-800"><img :src="cover(m.itemId)" alt="" class="h-full w-full object-cover" loading="lazy" @error="hideBroken" /></span>
              <div class="min-w-0 flex-1">
                <RouterLink :to="{ name: 'item', params: { id: m.itemId } }" class="block truncate text-sm font-medium hover:underline">{{ m.title }}</RouterLink>
                <p class="truncate text-xs text-ink-500">
                  {{ m.author || 'No author' }} · {{ providers.find((p) => p.value === m.provider)?.text ?? m.provider }}<template v-if="m.confidence !== null">
                    · {{ Math.round(m.confidence * 100) }}% sure</template
                  >
                </p>
              </div>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead class="text-left text-xs text-ink-500">
                  <tr>
                    <th class="w-8 py-1 font-normal"><span class="sr-only">Save</span></th>
                    <th class="w-28 py-1 font-normal">Field</th>
                    <th class="py-1 font-normal">Now</th>
                    <th class="py-1 font-normal">Match</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-ink-800 align-top">
                  <tr v-if="m.cover">
                    <td class="py-2"><input type="checkbox" class="h-4 w-4 accent-accent" :aria-label="`Save the cover for ${m.title}`" v-model="picks[m.itemId]!.cover" /></td>
                    <td class="py-2 text-ink-300">Cover</td>
                    <td class="py-2">
                      <span v-if="m.hasCover" class="block h-14 w-14 overflow-hidden rounded bg-ink-800"><img :src="cover(m.itemId)" alt="Now" class="h-full w-full object-cover" @error="hideBroken" /></span>
                      <span v-else class="text-ink-500">—</span>
                    </td>
                    <td class="py-2"><span class="block h-14 w-14 overflow-hidden rounded bg-ink-800"><img :src="m.cover" alt="Match" class="h-full w-full object-cover" referrerpolicy="no-referrer" @error="hideBroken" /></span></td>
                  </tr>
                  <tr v-for="f in m.fields" :key="f.key">
                    <td class="py-2">
                      <input
                        type="checkbox"
                        class="h-4 w-4 accent-accent"
                        :aria-label="`Save ${LABELS[f.key]} for ${m.title}`"
                        :checked="picks[m.itemId]!.keys.includes(f.key)"
                        @change="toggle(m, f.key, ($event.target as HTMLInputElement).checked)"
                      />
                    </td>
                    <td class="py-2 text-ink-300">{{ LABELS[f.key] }}</td>
                    <td class="py-2 pr-3 text-ink-500" :class="{ 'line-clamp-3': f.key === 'description' }">{{ show(f.current) }}</td>
                    <td class="py-2" :class="{ 'line-clamp-3': f.key === 'description' }">{{ show(f.proposed) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button class="btn-primary h-9 px-4 text-xs" :disabled="busy === m.itemId || !count(m)" @click="approve(m)">
                Save {{ count(m) }} {{ count(m) === 1 ? 'change' : 'changes' }}
              </button>
              <button class="btn-quiet" :disabled="busy === m.itemId" @click="reject(m)">Reject</button>
            </div>
          </li>
        </ul>
        <button v-if="matches.length > shown" class="btn-quiet" @click="shown += 10">Show {{ Math.min(10, matches.length - shown) }} more</button>
      </section>

      <section class="space-y-3" aria-labelledby="dupes-h">
        <h3 id="dupes-h" class="text-lg font-semibold">Possible duplicates <span v-if="groups?.length" class="text-ink-500">{{ groups.length }}</span></h3>
        <p class="text-sm text-ink-500">Books that look like the same book, and folders whose files are tagged as different books. Mark the ones that are fine, and they stay off this list.</p>
        <p v-if="groups === null" class="text-ink-500">Loading…</p>
        <p v-else-if="!groups.length" class="text-ink-500">Nothing looks duplicated.</p>
        <ul v-else class="space-y-3" data-testid="duplicate-list">
          <li v-for="g in groups" :key="g.key" class="rounded-xl bg-ink-900">
            <div class="flex flex-wrap items-center gap-2 px-4 pt-3">
              <template v-if="g.kind === 'duplicate'">
                <span v-for="r in g.reasons" :key="r" class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">{{ r }}</span>
              </template>
              <span v-else class="text-xs text-amber-300">One folder, files tagged as {{ g.reasons.length }} books: {{ g.reasons.join(', ') }}</span>
              <button class="btn-quiet ml-auto" :disabled="busy === g.key" @click="dismiss(g)">{{ g.kind === 'duplicate' ? 'Not duplicates' : 'Leave as is' }}</button>
            </div>
            <ul class="divide-y divide-ink-800">
              <li v-for="i in g.items" :key="i.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                <div class="flex min-w-0 flex-1 items-center gap-3">
                  <span class="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-ink-800"><img :src="cover(i.id)" alt="" class="h-full w-full object-cover" loading="lazy" @error="hideBroken" /></span>
                  <div class="min-w-0">
                    <RouterLink :to="{ name: 'item', params: { id: i.id } }" class="block truncate text-sm font-medium hover:underline">{{ i.title }}</RouterLink>
                    <p class="truncate font-mono text-xs text-ink-300">{{ i.relPath }}</p>
                    <p class="text-xs text-ink-500">{{ [i.author, facts(i)].filter(Boolean).join(' · ') }}</p>
                  </div>
                </div>
                <div v-if="confirmDelete === i.id" class="flex flex-wrap items-center gap-2 text-xs">
                  <span class="text-red-300">Delete this folder and its {{ i.numAudioFiles }} {{ i.numAudioFiles === 1 ? 'file' : 'files' }} from disk? It can’t be undone.</span>
                  <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy === i.id" @click="deleteFiles(g, i)">Delete files</button>
                  <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
                </div>
                <button v-else-if="g.kind === 'duplicate'" class="btn-quiet self-start sm:self-auto" @click="confirmDelete = i.id">Delete files</button>
              </li>
            </ul>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
