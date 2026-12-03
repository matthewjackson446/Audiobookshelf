<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { abs } from '@/api/abs'
import type { Collection, LibraryItem, Playlist, PodcastEpisode } from '@/api/types'
import { useAuth } from '@/stores/auth'
import Icon from './Icon.vue'

// "Add to…": tick the collections and playlists a book (or episode) belongs to, or start a new one.
// Collections hold books only; podcast episodes go in playlists. Mount it to open it (v-if); it emits close.
const props = defineProps<{ item: LibraryItem; episode?: PodcastEpisode | null }>()
const emit = defineEmits<{ close: [] }>()
const auth = useAuth()

const dialog = ref<HTMLDialogElement | null>(null)
const collections = ref<Collection[]>([])
const playlists = ref<Playlist[]>([])
const loading = ref(true)
const busy = ref<string | null>(null)
const error = ref<string | null>(null)
const newName = ref('')
const newKind = ref<'playlist' | 'collection'>('playlist')

const episodeId = computed(() => props.episode?.id ?? null)
const allowCollections = computed(() => props.item.mediaType === 'book' && auth.canUpdate)
const ref_ = computed(() => ({ libraryItemId: props.item.id, episodeId: episodeId.value }))

const inCollection = (c: Collection) => c.books.some((b) => b.id === props.item.id)
const inPlaylist = (p: Playlist) => p.items.some((i) => i.libraryItemId === props.item.id && (i.episodeId ?? null) === episodeId.value)

onMounted(async () => {
  dialog.value?.showModal()
  loading.value = true
  try {
    const [c, p] = await Promise.all([allowCollections.value ? abs.collections(props.item.libraryId) : Promise.resolve([]), abs.playlists(props.item.libraryId)])
    collections.value = c
    playlists.value = p
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
})

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

async function run(key: string, fn: () => Promise<void>) {
  busy.value = key
  error.value = null
  try {
    await fn()
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

function toggleCollection(c: Collection) {
  return run(c.id, async () => {
    const next = inCollection(c) ? await abs.removeFromCollection(c.id, props.item.id) : await abs.addToCollection(c.id, props.item.id)
    collections.value = collections.value.map((x) => (x.id === c.id ? next : x))
  })
}

function togglePlaylist(p: Playlist) {
  return run(p.id, async () => {
    if (inPlaylist(p)) {
      const next = await abs.removeFromPlaylist(p.id, ref_.value)
      // The server deletes a playlist once it is empty.
      playlists.value = next.items.length ? playlists.value.map((x) => (x.id === p.id ? next : x)) : playlists.value.filter((x) => x.id !== p.id)
    } else {
      const next = await abs.addToPlaylist(p.id, ref_.value)
      playlists.value = playlists.value.map((x) => (x.id === p.id ? next : x))
    }
  })
}

function create() {
  const name = newName.value.trim()
  if (!name) return
  return run('new', async () => {
    if (newKind.value === 'collection') collections.value = [...collections.value, await abs.createCollection(props.item.libraryId, name, [props.item.id])]
    else playlists.value = [...playlists.value, await abs.createPlaylist(props.item.libraryId, name, [ref_.value])]
    newName.value = ''
  })
}
</script>

<template>
  <dialog
    ref="dialog"
    class="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-100 shadow-2xl backdrop:bg-black/60"
    aria-labelledby="add-to-title"
    @close="emit('close')"
    @click.self="dialog?.close()"
  >
    <div class="space-y-4 p-5">
      <header class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 id="add-to-title" class="text-lg font-semibold">Add to…</h2>
          <p class="truncate text-sm text-ink-500">{{ episode?.title ?? item.media.metadata.title }}</p>
        </div>
        <button class="rounded-full p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-100" aria-label="Close" @click="dialog?.close()"><Icon name="close" class="h-5 w-5" /></button>
      </header>

      <p v-if="loading" class="text-sm text-ink-500">Loading…</p>
      <template v-else>
        <section v-if="allowCollections" class="space-y-1">
          <h3 class="text-xs font-medium tracking-wide text-ink-500 uppercase">Collections</h3>
          <p v-if="!collections.length" class="text-sm text-ink-500">None in this library yet.</p>
          <label v-for="c in collections" :key="c.id" class="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-ink-800">
            <input type="checkbox" class="accent-accent h-4 w-4" :checked="inCollection(c)" :disabled="!!busy" @change="toggleCollection(c)" />
            <Icon name="collection" class="h-4 w-4 text-ink-500" />
            <span class="flex-1 truncate text-sm">{{ c.name }}</span>
            <span class="text-xs text-ink-500">{{ c.books.length }}</span>
          </label>
        </section>

        <section class="space-y-1">
          <h3 class="text-xs font-medium tracking-wide text-ink-500 uppercase">Your playlists</h3>
          <p v-if="!playlists.length" class="text-sm text-ink-500">None in this library yet.</p>
          <label v-for="p in playlists" :key="p.id" class="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-ink-800">
            <input type="checkbox" class="accent-accent h-4 w-4" :checked="inPlaylist(p)" :disabled="!!busy" @change="togglePlaylist(p)" />
            <Icon name="playlist" class="h-4 w-4 text-ink-500" />
            <span class="flex-1 truncate text-sm">{{ p.name }}</span>
            <span class="text-xs text-ink-500">{{ p.items.length }}</span>
          </label>
        </section>

        <form class="space-y-2 border-t border-ink-800 pt-4" @submit.prevent="create">
          <h3 class="text-xs font-medium tracking-wide text-ink-500 uppercase">New</h3>
          <div class="flex gap-2">
            <select v-if="allowCollections" v-model="newKind" class="rounded-md bg-ink-800 px-2 py-2 text-sm" aria-label="New list type">
              <option value="playlist">Playlist</option>
              <option value="collection">Collection</option>
            </select>
            <input v-model="newName" class="min-w-0 flex-1 rounded-md bg-ink-800 px-3 py-2 text-sm placeholder:text-ink-500" :placeholder="newKind === 'collection' ? 'Collection name' : 'Playlist name'" aria-label="Name" />
            <button type="submit" class="rounded-md bg-accent px-3 py-2 text-sm font-medium text-ink-950 hover:bg-accent-strong disabled:opacity-40" :disabled="!newName.trim() || !!busy">Create</button>
          </div>
        </form>
      </template>
      <p v-if="error" class="text-sm text-red-300">{{ error }}</p>
    </div>
  </dialog>
</template>
