<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { admin, type AdminLibrary, type LibrarySettings } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import FolderPicker from './FolderPicker.vue'

// Create a library (none given) or edit one: name, type, folders, scanning and listening settings, delete.
const props = defineProps<{ library?: AdminLibrary | null }>()
const emit = defineEmits<{ close: []; saved: [AdminLibrary, boolean]; deleted: [string] }>()
const modal = ref<InstanceType<typeof Modal> | null>(null)

const isNew = !props.library
const form = reactive({
  name: props.library?.name ?? '',
  mediaType: props.library?.mediaType ?? ('book' as 'book' | 'podcast'),
  provider: props.library?.provider ?? 'google',
  folders: (props.library?.folders ?? []).map((f) => ({ id: f.id as string | undefined, fullPath: f.fullPath })),
  settings: {
    disableWatcher: props.library?.settings.disableWatcher ?? false,
    autoScanCronExpression: props.library?.settings.autoScanCronExpression ?? null,
    audiobooksOnly: props.library?.settings.audiobooksOnly ?? false,
    hideSingleBookSeries: props.library?.settings.hideSingleBookSeries ?? false,
    onlyShowLaterBooksInContinueSeries: props.library?.settings.onlyShowLaterBooksInContinueSeries ?? false,
    skipMatchingMediaWithAsin: props.library?.settings.skipMatchingMediaWithAsin ?? false,
    skipMatchingMediaWithIsbn: props.library?.settings.skipMatchingMediaWithIsbn ?? false,
    markAsFinishedTimeRemaining: props.library?.settings.markAsFinishedTimeRemaining ?? 10,
    markAsFinishedPercentComplete: props.library?.settings.markAsFinishedPercentComplete ?? null
  } as Partial<LibrarySettings>
})
const picking = ref(isNew)
const scanAfter = ref(true)

const BOOK_PROVIDERS = [
  ['google', 'Google Books'],
  ['openlibrary', 'Open Library'],
  ['itunes', 'iTunes'],
  ['audible', 'Audible.com'],
  ['audible.ca', 'Audible.ca'],
  ['audible.uk', 'Audible.co.uk'],
  ['audible.au', 'Audible.com.au'],
  ['audible.fr', 'Audible.fr'],
  ['audible.de', 'Audible.de'],
  ['audible.jp', 'Audible.co.jp'],
  ['audible.it', 'Audible.it'],
  ['audible.in', 'Audible.in'],
  ['audible.es', 'Audible.es'],
  ['fantlab', 'FantLab.ru']
]
const providers = computed(() => (form.mediaType === 'podcast' ? [['itunes', 'iTunes']] : BOOK_PROVIDERS))

/** How finished is decided: by time left (the default) or by percent listened. */
const finishBy = ref<'time' | 'percent'>(form.settings.markAsFinishedPercentComplete != null ? 'percent' : 'time')

const BOOK_TOGGLES: { key: keyof LibrarySettings; label: string; hint: string }[] = [
  { key: 'audiobooksOnly', label: 'Audiobooks only', hint: 'Ignore folders that only hold ebooks.' },
  { key: 'hideSingleBookSeries', label: 'Hide single-book series', hint: 'Series with one book are left off the series pages and shelves.' },
  { key: 'onlyShowLaterBooksInContinueSeries', label: 'Only later books in Continue Series', hint: 'Skip books earlier in a series than the one being read.' },
  { key: 'skipMatchingMediaWithAsin', label: 'Skip matching books with an ASIN', hint: 'Match all leaves them alone.' },
  { key: 'skipMatchingMediaWithIsbn', label: 'Skip matching books with an ISBN', hint: 'Match all leaves them alone.' }
]

const busy = ref(false)
const error = ref<string | null>(null)
const confirmingDelete = ref(false)
const removedFolders = computed(() => (props.library?.folders ?? []).filter((f) => !form.folders.some((x) => x.id === f.id)))
const valid = computed(() => form.name.trim() && form.folders.length)

function addFolder(p: string) {
  if (!form.folders.some((f) => f.fullPath === p)) form.folders.push({ id: undefined, fullPath: p })
  picking.value = false
}

async function save() {
  if (!valid.value) return
  busy.value = true
  error.value = null
  try {
    const s = { ...form.settings }
    if (finishBy.value === 'time') s.markAsFinishedPercentComplete = null
    else s.markAsFinishedTimeRemaining = null
    s.autoScanCronExpression = s.autoScanCronExpression?.trim() || null
    if (s.autoScanCronExpression) await admin.validateCron(s.autoScanCronExpression).catch(() => Promise.reject(new Error('That schedule isn’t a valid cron expression.')))
    if (form.mediaType === 'podcast') {
      for (const k of ['audiobooksOnly', 'hideSingleBookSeries', 'onlyShowLaterBooksInContinueSeries', 'skipMatchingMediaWithAsin', 'skipMatchingMediaWithIsbn'] as const) delete s[k]
    }
    const folders = form.folders.map((f) => (f.id ? { id: f.id, fullPath: f.fullPath } : { fullPath: f.fullPath }))
    const saved = isNew
      ? await admin.createLibrary({ name: form.name.trim(), mediaType: form.mediaType, icon: form.mediaType === 'podcast' ? 'podcast' : 'audiobookshelf', provider: form.provider, folders, settings: s })
      : await admin.updateLibrary(props.library!.id, { name: form.name.trim(), provider: form.provider, folders, settings: s })
    emit('saved', saved, isNew && scanAfter.value)
    modal.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function remove() {
  busy.value = true
  error.value = null
  try {
    await admin.deleteLibrary(props.library!.id)
    emit('deleted', props.library!.id)
    modal.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    confirmingDelete.value = false
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal ref="modal" :title="isNew ? 'New library' : `Edit ${library!.name}`" wide @close="emit('close')">
    <form id="library-form" class="space-y-5" @submit.prevent="save">
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">Name</span>
          <input v-model="form.name" class="input-field" required />
        </label>
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">Holds</span>
          <select v-model="form.mediaType" class="input-field" :disabled="!isNew" @change="form.provider = form.mediaType === 'podcast' ? 'itunes' : 'google'">
            <option value="book">Books</option>
            <option value="podcast">Podcasts</option>
          </select>
        </label>
        <label class="space-y-1 text-sm sm:col-span-2">
          <span class="text-ink-300">Look up details with</span>
          <select v-model="form.provider" class="input-field">
            <option v-for="[v, l] in providers" :key="v" :value="v">{{ l }}</option>
            <option v-if="!providers.some(([v]) => v === form.provider)" :value="form.provider">{{ form.provider }}</option>
          </select>
        </label>
      </div>

      <fieldset class="space-y-2">
        <legend class="mb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">Folders on the server</legend>
        <ul v-if="form.folders.length" class="divide-y divide-ink-800 rounded-lg bg-ink-800/40 text-sm">
          <li v-for="(f, i) in form.folders" :key="f.fullPath" class="flex items-center gap-2 px-3 py-2">
            <span class="min-w-0 flex-1 truncate font-mono text-xs">{{ f.fullPath }}</span>
            <span v-if="!f.id && !isNew" class="text-[11px] text-accent">new</span>
            <button type="button" class="icon-btn h-7 w-7" :aria-label="`Remove ${f.fullPath}`" @click="form.folders.splice(i, 1)"><Icon name="close" class="h-4 w-4" /></button>
          </li>
        </ul>
        <p v-if="removedFolders.length" class="text-xs text-red-300">
          Saving removes {{ removedFolders.map((f) => f.fullPath).join(', ') }} and every item in {{ removedFolders.length === 1 ? 'it' : 'them' }} from the library. The files stay on disk.
        </p>
        <FolderPicker v-if="picking" @pick="addFolder" @cancel="picking = false" />
        <button v-else type="button" class="btn-quiet" @click="picking = true"><Icon name="plus" class="h-3.5 w-3.5" />Add a folder</button>
      </fieldset>

      <fieldset class="space-y-1">
        <legend class="mb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">Scanning</legend>
        <label class="row">
          <span>Watch for changes<small class="block text-ink-500">Pick up new and changed files as they appear.</small></span>
          <input type="checkbox" class="h-4 w-4 accent-accent" :checked="!form.settings.disableWatcher" @change="form.settings.disableWatcher = !($event.target as HTMLInputElement).checked" />
        </label>
        <label class="row">
          <span>Scheduled scan<small class="block text-ink-500">A cron expression, such as <code>0 3 * * *</code> for 3am daily. Empty for none.</small></span>
          <input v-model="form.settings.autoScanCronExpression" class="input-field w-36 font-mono text-xs" placeholder="None" />
        </label>
        <label v-if="isNew" class="row">
          <span>Scan when created</span>
          <input v-model="scanAfter" type="checkbox" class="h-4 w-4 accent-accent" />
        </label>
      </fieldset>

      <fieldset class="space-y-1">
        <legend class="mb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">Listening</legend>
        <div class="row">
          <span>Mark finished when</span>
          <span class="flex items-center gap-2">
            <select v-model="finishBy" class="input-field w-auto" aria-label="Mark finished by">
              <option value="time">this much is left</option>
              <option value="percent">this much is played</option>
            </select>
            <input
              v-if="finishBy === 'time'"
              v-model.number="form.settings.markAsFinishedTimeRemaining"
              type="number"
              min="0"
              class="input-field w-20"
              aria-label="Seconds left"
            />
            <input v-else v-model.number="form.settings.markAsFinishedPercentComplete" type="number" min="0" max="100" class="input-field w-20" aria-label="Percent played" />
            <span class="text-xs text-ink-500">{{ finishBy === 'time' ? 'sec' : '%' }}</span>
          </span>
        </div>
        <template v-if="form.mediaType === 'book'">
          <label v-for="t in BOOK_TOGGLES" :key="t.key" class="row">
            <span>{{ t.label }}<small class="block text-ink-500">{{ t.hint }}</small></span>
            <input v-model="form.settings[t.key]" type="checkbox" class="h-4 w-4 accent-accent" />
          </label>
        </template>
      </fieldset>
    </form>

    <template #footer>
      <template v-if="confirmingDelete">
        <span class="mr-auto text-sm">Delete {{ library!.name }}? Its items and collections are removed; the files stay on disk.</span>
        <button type="button" class="btn-quiet" :disabled="busy" @click="confirmingDelete = false">Cancel</button>
        <button type="button" class="btn-quiet border-red-400/50 text-red-300 hover:bg-red-400/10 hover:text-red-200" :disabled="busy" @click="remove">Delete</button>
      </template>
      <template v-else>
        <button v-if="!isNew" type="button" class="btn-quiet mr-auto text-red-300 hover:text-red-200" :disabled="busy" @click="confirmingDelete = true">Delete library</button>
        <p v-if="error" class="mr-auto text-sm text-red-300">{{ error }}</p>
        <button type="button" class="btn-quiet ml-auto" :disabled="busy" @click="modal?.close()">Cancel</button>
        <button type="submit" form="library-form" class="btn-primary h-8 px-4 text-xs" :disabled="busy || !valid">{{ isNew ? 'Create library' : 'Save' }}</button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
@reference '../../styles.css';
.row {
  @apply flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-sm hover:bg-ink-800/60;
}
</style>
