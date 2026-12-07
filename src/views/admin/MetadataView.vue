<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { admin, type MetadataProvider } from '@/api/admin'
import ValueList from './ValueList.vue'

// Metadata tools: tags and genres across every library, and custom metadata providers for matching.
const providers = ref<MetadataProvider[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const adding = ref(false)
const busy = ref(false)
const confirmDelete = ref<string | null>(null)
const draft = ref({ name: '', mediaType: 'book' as 'book' | 'podcast', url: '', authHeaderValue: '' })

onMounted(async () => {
  try {
    providers.value = await admin.metadataProviders()
  } catch (e) {
    error.value = text(e)
  } finally {
    loading.value = false
  }
})

function text(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

async function add() {
  const d = draft.value
  busy.value = true
  error.value = null
  try {
    const p = await admin.addMetadataProvider({ name: d.name.trim(), mediaType: d.mediaType, url: d.url.trim(), authHeaderValue: d.authHeaderValue.trim() || undefined })
    providers.value.push(p)
    adding.value = false
    draft.value = { name: '', mediaType: 'book', url: '', authHeaderValue: '' }
  } catch (e) {
    error.value = text(e) === 'Invalid url' ? 'That address isn’t a valid URL.' : text(e)
  } finally {
    busy.value = false
  }
}

async function remove(p: MetadataProvider) {
  busy.value = true
  error.value = null
  try {
    await admin.deleteMetadataProvider(p.id)
    providers.value = providers.value.filter((x) => x.id !== p.id)
    confirmDelete.value = null
  } catch (e) {
    error.value = text(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-10">
    <section class="space-y-3" aria-labelledby="tags-h">
      <h2 id="tags-h" class="text-xl font-semibold">Tags</h2>
      <p class="text-sm text-ink-500">Every tag in every library. Rename one to fix it everywhere, or to an existing tag to merge the two.</p>
      <ValueList noun="tag" :load="admin.tags" :rename="admin.renameTag" :remove="admin.deleteTag" />
    </section>

    <section class="space-y-3" aria-labelledby="genres-h">
      <h2 id="genres-h" class="text-xl font-semibold">Genres</h2>
      <ValueList noun="genre" :load="admin.genres" :rename="admin.renameGenre" :remove="admin.deleteGenre" />
    </section>

    <section class="space-y-3" aria-labelledby="providers-h">
      <div class="flex items-center justify-between gap-3">
        <h2 id="providers-h" class="text-xl font-semibold">Custom metadata providers</h2>
        <button v-if="!adding" class="btn-quiet" @click="adding = true">Add provider</button>
      </div>
      <p class="text-sm text-ink-500">
        Your own metadata services, offered next to Google, Audible and the others when matching items and as a library’s default. They must follow
        Audiobookshelf’s custom provider API.
      </p>
      <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
      <form v-if="adding" class="space-y-4 rounded-xl bg-ink-900 p-4" aria-label="New provider" @submit.prevent="add">
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="block space-y-1.5">
            <span class="text-ink-300">Name</span>
            <input v-model="draft.name" class="input-field" required />
          </label>
          <label class="block space-y-1.5">
            <span class="text-ink-300">For</span>
            <select v-model="draft.mediaType" class="input-field">
              <option value="book">Books</option>
              <option value="podcast">Podcasts</option>
            </select>
          </label>
        </div>
        <label class="block space-y-1.5">
          <span class="text-ink-300">URL</span>
          <input v-model="draft.url" class="input-field font-mono text-xs" placeholder="https://metadata.example.com" required />
        </label>
        <label class="block space-y-1.5">
          <span class="text-ink-300">Authorization header (optional)</span>
          <input v-model="draft.authHeaderValue" class="input-field font-mono text-xs" autocomplete="off" placeholder="Bearer …" />
        </label>
        <div class="flex gap-2">
          <button class="btn-primary" :disabled="busy || !draft.name.trim() || !draft.url.trim()">Add provider</button>
          <button type="button" class="btn-quiet" @click="adding = false">Cancel</button>
        </div>
      </form>
      <p v-if="loading" class="text-ink-500">Loading…</p>
      <p v-else-if="!providers.length && !adding" class="text-ink-500">No custom providers.</p>
      <ul v-else-if="providers.length" class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="provider-list">
        <li v-for="p in providers" :key="p.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
          <div class="min-w-0 sm:flex-1">
            <p class="flex items-center gap-2 text-sm font-medium">
              {{ p.name }}
              <span class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-normal text-ink-300">{{ p.mediaType === 'book' ? 'Books' : 'Podcasts' }}</span>
            </p>
            <p class="truncate font-mono text-xs text-ink-300">{{ p.url }}</p>
            <p v-if="p.authHeaderValue" class="text-xs text-ink-500">Sends an authorization header</p>
          </div>
          <div v-if="confirmDelete === p.id" class="flex items-center gap-2 text-xs">
            <span class="text-ink-300">Delete it? Libraries using it go back to the default.</span>
            <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy" @click="remove(p)">Delete provider</button>
            <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
          </div>
          <button v-else class="btn-quiet self-start sm:self-auto" @click="confirmDelete = p.id">Delete</button>
        </li>
      </ul>
    </section>
  </div>
</template>
