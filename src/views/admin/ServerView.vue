<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { admin, type ServerSettings } from '@/api/admin'
import { useAuth } from '@/stores/auth'

// Server-wide settings. Each change saves as it is made.
const auth = useAuth()
const settings = ref<ServerSettings | null>(null)
const error = ref<string | null>(null)
const saving = ref<string | null>(null)
const savedKey = ref<string | null>(null)
const prefixes = ref('')

onMounted(async () => {
  try {
    settings.value = await admin.serverSettings()
    prefixes.value = settings.value.sortingPrefixes.join(', ')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
})

async function save(key: string, fn: () => Promise<ServerSettings>) {
  saving.value = key
  error.value = null
  try {
    settings.value = await fn()
    auth.sortingIgnorePrefix = settings.value.sortingIgnorePrefix
    savedKey.value = key
    setTimeout(() => savedKey.value === key && (savedKey.value = null), 2000)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    settings.value = await admin.serverSettings().catch(() => settings.value)
  } finally {
    saving.value = null
  }
}

function set<K extends keyof ServerSettings>(key: K, value: ServerSettings[K]) {
  return save(key, () => admin.updateServerSettings({ [key]: value }))
}

function savePrefixes() {
  const list = prefixes.value
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  if (!list.length || list.join() === settings.value?.sortingPrefixes.join()) return
  return save('sortingPrefixes', () => admin.updateSortingPrefixes(list))
}

const SCANNER: { key: keyof ServerSettings; label: string; hint: string }[] = [
  { key: 'scannerFindCovers', label: 'Find covers', hint: 'Look a cover up online when a book has none of its own.' },
  { key: 'scannerPreferMatchedMetadata', label: 'Prefer matched details', hint: 'Details from a match replace what the files say when rescanning.' },
  { key: 'scannerParseSubtitle', label: 'Read subtitles from folder names', hint: 'A folder named “Title - Subtitle” keeps the part after the dash as the subtitle.' },
  { key: 'scannerDisableWatcher', label: 'Turn off the folder watcher everywhere', hint: 'Libraries then change only when scanned.' }
]
const STORAGE: { key: keyof ServerSettings; label: string; hint: string }[] = [
  { key: 'storeCoverWithItem', label: 'Keep covers with the books', hint: 'Save covers in each book’s folder instead of the server’s metadata folder.' },
  { key: 'storeMetadataWithItem', label: 'Keep details with the books', hint: 'Write a metadata.json into each book’s folder.' }
]
const LOG_LEVELS = [
  [1, 'Debug'],
  [2, 'Info'],
  [3, 'Warnings']
] as const
</script>

<template>
  <section class="space-y-6" aria-labelledby="server-h">
    <h2 id="server-h" class="sr-only">Server settings</h2>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="!settings" class="text-ink-500">Loading…</p>
    <template v-else>
      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Scanner</h3>
        <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
          <label v-for="t in SCANNER" :key="t.key" class="setting">
            <span>{{ t.label }}<small class="block text-ink-500">{{ t.hint }}</small></span>
            <span class="flex items-center gap-2">
              <span v-if="savedKey === t.key" class="text-xs text-emerald-400">Saved</span>
              <input type="checkbox" class="h-5 w-5 accent-accent" :checked="!!settings[t.key]" :disabled="saving === t.key" @change="set(t.key, ($event.target as HTMLInputElement).checked as never)" />
            </span>
          </label>
        </div>
      </div>

      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Storage</h3>
        <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
          <label v-for="t in STORAGE" :key="t.key" class="setting">
            <span>{{ t.label }}<small class="block text-ink-500">{{ t.hint }}</small></span>
            <span class="flex items-center gap-2">
              <span v-if="savedKey === t.key" class="text-xs text-emerald-400">Saved</span>
              <input type="checkbox" class="h-5 w-5 accent-accent" :checked="!!settings[t.key]" :disabled="saving === t.key" @change="set(t.key, ($event.target as HTMLInputElement).checked as never)" />
            </span>
          </label>
        </div>
      </div>

      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Sorting</h3>
        <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
          <label class="setting">
            <span>Ignore leading words when sorting titles<small class="block text-ink-500">“The Hobbit” sorts under H.</small></span>
            <span class="flex items-center gap-2">
              <span v-if="savedKey === 'sortingIgnorePrefix'" class="text-xs text-emerald-400">Saved</span>
              <input type="checkbox" class="h-5 w-5 accent-accent" :checked="settings.sortingIgnorePrefix" @change="set('sortingIgnorePrefix', ($event.target as HTMLInputElement).checked)" />
            </span>
          </label>
          <form v-if="settings.sortingIgnorePrefix" class="setting" @submit.prevent="savePrefixes">
            <label for="prefixes">Leading words<small class="block text-ink-500">Separated by commas.</small></label>
            <span class="flex items-center gap-2">
              <span v-if="savedKey === 'sortingPrefixes'" class="text-xs text-emerald-400">Saved</span>
              <input id="prefixes" v-model="prefixes" class="input-field w-44" @blur="savePrefixes" />
            </span>
          </form>
        </div>
      </div>

      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Logs</h3>
        <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
          <label class="setting">
            <span>Log level<small class="block text-ink-500">How much the server writes to its log.</small></span>
            <span class="flex items-center gap-2">
              <span v-if="savedKey === 'logLevel'" class="text-xs text-emerald-400">Saved</span>
              <select class="input-field w-auto" :value="settings.logLevel" @change="set('logLevel', Number(($event.target as HTMLSelectElement).value))">
                <option v-for="[v, l] in LOG_LEVELS" :key="v" :value="v">{{ l }}</option>
              </select>
            </span>
          </label>
        </div>
      </div>

      <p class="text-xs text-ink-500">Server version {{ settings.version }}.</p>
    </template>
  </section>
</template>

<style scoped>
@reference '../../styles.css';
.setting {
  @apply flex items-center justify-between gap-4 px-4 py-3 text-sm;
}
</style>
