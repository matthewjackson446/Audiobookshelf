<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import type { Collection, LibraryItem, Playlist, PodcastEpisode } from '@/api/types'
import { stripHtml } from '@/lib/format'
import { hasAudio } from '@/lib/media'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { queueEntry } from '@/stores/queue'
import EpisodeRow from '@/components/EpisodeRow.vue'
import Icon from '@/components/Icon.vue'
import ItemCard from '@/components/ItemCard.vue'

// One collection (books) or playlist (books or episodes), with "Play all" and an edit mode:
// rename, describe, reorder, remove entries, delete, and (collections) copy into a playlist.
const props = defineProps<{ libraryId: string; id: string; kind: 'collection' | 'playlist' }>()
const auth = useAuth()
const player = usePlayer()
const router = useRouter()
const collection = ref<Collection | null>(null)
const playlist = ref<Playlist | null>(null)
const error = ref<string | null>(null)
const editing = ref(false)
const busy = ref(false)
const editError = ref<string | null>(null)
const draftName = ref('')
const draftDescription = ref('')

watch(
  () => [props.id, props.kind],
  async () => {
    collection.value = playlist.value = null
    error.value = null
    editing.value = false
    try {
      if (props.kind === 'collection') collection.value = await abs.collection(props.id)
      else playlist.value = await abs.playlist(props.id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const name = computed(() => collection.value?.name ?? playlist.value?.name ?? '')
const description = computed(() => collection.value?.description ?? playlist.value?.description)
// Unfinished entries, in order, for "Play all".
const entries = computed(() => {
  if (collection.value) return collection.value.books.filter((b) => hasAudio(b) && !auth.progressFor(b.id)?.isFinished).map((b) => queueEntry(b))
  return (playlist.value?.items ?? []).filter((i) => (i.episode || hasAudio(i.libraryItem)) && !auth.progressFor(i.libraryItemId, i.episodeId)?.isFinished).map((i) => queueEntry(i.libraryItem, i.episode))
})
const count = computed(() => collection.value?.books.length ?? playlist.value?.items.length ?? 0)
// Collections are shared, so the server checks permissions; playlists are always the user's own.
const canEdit = computed(() => !auth.offline && (props.kind === 'playlist' || auth.canUpdate))
const canDelete = computed(() => props.kind === 'playlist' || auth.canDelete)

/** The entries as one list, for the edit view. */
const rows = computed<{ key: string; item: LibraryItem; episode?: PodcastEpisode | null }[]>(() =>
  collection.value
    ? collection.value.books.map((b) => ({ key: b.id, item: b }))
    : (playlist.value?.items ?? []).map((i) => ({ key: i.libraryItemId + (i.episodeId ?? ''), item: i.libraryItem, episode: i.episode }))
)
const listRoute = computed(() => ({ name: props.kind === 'collection' ? 'collections' : 'playlists', params: { libraryId: props.libraryId } }))

function startEditing() {
  draftName.value = name.value
  draftDescription.value = description.value ?? ''
  editError.value = null
  editing.value = true
}

async function run(fn: () => Promise<void>) {
  busy.value = true
  editError.value = null
  try {
    await fn()
  } catch (e) {
    editError.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function apply(next: Collection | Playlist) {
  if (props.kind === 'collection') collection.value = next as Collection
  else playlist.value = next as Playlist
}

const saveDetails = () =>
  run(async () => {
    const patch = { name: draftName.value.trim() || name.value, description: draftDescription.value.trim() }
    apply(props.kind === 'collection' ? await abs.updateCollection(props.id, patch) : await abs.updatePlaylist(props.id, patch))
  })

function move(index: number, delta: number) {
  const j = index + delta
  if (j < 0 || j >= rows.value.length) return
  return run(async () => {
    if (collection.value) {
      const ids = collection.value.books.map((b) => b.id)
      ;[ids[index], ids[j]] = [ids[j], ids[index]]
      collection.value = await abs.updateCollection(props.id, { books: ids })
    } else if (playlist.value) {
      const refs = playlist.value.items.map((i) => ({ libraryItemId: i.libraryItemId, episodeId: i.episodeId ?? null }))
      ;[refs[index], refs[j]] = [refs[j], refs[index]]
      playlist.value = await abs.updatePlaylist(props.id, { items: refs })
    }
  })
}

function remove(index: number) {
  return run(async () => {
    if (collection.value) {
      collection.value = await abs.removeFromCollection(props.id, collection.value.books[index].id)
    } else if (playlist.value) {
      const i = playlist.value.items[index]
      const next = await abs.removeFromPlaylist(props.id, { libraryItemId: i.libraryItemId, episodeId: i.episodeId })
      // The server deletes a playlist when its last entry goes.
      if (!next.items.length) return void router.replace(listRoute.value)
      playlist.value = next
    }
  })
}

function destroy() {
  const what = props.kind === 'collection' ? 'collection (for everyone using this library)' : 'playlist'
  if (!confirm(`Delete the ${what} "${name.value}"? The books themselves are not affected.`)) return
  return run(async () => {
    if (props.kind === 'collection') await abs.deleteCollection(props.id)
    else await abs.deletePlaylist(props.id)
    router.replace(listRoute.value)
  })
}

const copyToPlaylist = () =>
  run(async () => {
    const p = await abs.createPlaylistFromCollection(props.id)
    router.push({ name: 'playlist', params: { libraryId: props.libraryId, id: p.id } })
  })
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!collection && !playlist" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="space-y-8 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="space-y-3">
      <RouterLink :to="listRoute" class="text-sm text-ink-500 hover:text-ink-100">← {{ kind === 'collection' ? 'Collections' : 'Playlists' }}</RouterLink>

      <form v-if="editing" class="max-w-2xl space-y-3" @submit.prevent="saveDetails">
        <input v-model="draftName" class="w-full rounded-md bg-ink-800 px-3 py-2 text-2xl font-semibold" aria-label="Name" required />
        <textarea v-model="draftDescription" rows="2" class="w-full rounded-md bg-ink-800 px-3 py-2 text-sm text-ink-300 placeholder:text-ink-500" placeholder="Description (optional)" aria-label="Description" />
        <div class="flex flex-wrap items-center gap-2">
          <button type="submit" class="rounded-full bg-accent px-4 py-2 text-sm font-medium text-ink-950 hover:bg-accent-strong disabled:opacity-40" :disabled="busy">Save details</button>
          <button type="button" class="secondary" @click="editing = false">Done</button>
          <button v-if="canDelete" type="button" class="secondary hover:!border-red-400 hover:!text-red-300" :disabled="busy" @click="destroy">
            <Icon name="trash" class="h-4 w-4" />Delete {{ kind }}
          </button>
        </div>
      </form>
      <template v-else>
        <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">{{ name }}</h1>
        <p class="text-sm text-ink-500">{{ count }} {{ kind === 'collection' ? 'books' : 'items' }} · {{ entries.length }} unfinished</p>
        <p v-if="description" class="max-w-3xl text-ink-300">{{ stripHtml(description) }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <button v-if="entries.length" class="flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-medium text-ink-950 hover:bg-accent-strong" @click="player.playAll(entries)">
            <Icon name="play" class="h-4 w-4" /> Play all
          </button>
          <button v-if="canEdit" class="secondary" @click="startEditing"><Icon name="edit" class="h-4 w-4" />Edit</button>
          <button v-if="collection && !auth.offline" class="secondary" :disabled="busy" @click="copyToPlaylist"><Icon name="playlist" class="h-4 w-4" />Copy to a playlist</button>
        </div>
      </template>
      <p v-if="editError" class="text-sm text-red-300">{{ editError }}</p>
    </header>

    <ol v-if="editing" class="divide-y divide-ink-800/70" aria-label="Entries">
      <li v-for="(r, i) in rows" :key="r.key" class="flex items-center gap-3 px-3 py-2">
        <span class="w-6 text-right text-xs text-ink-500 tabular-nums">{{ i + 1 }}</span>
        <img v-if="abs.coverUrl(r.item, 120)" :src="abs.coverUrl(r.item, 120)!" alt="" class="h-10 w-10 shrink-0 rounded object-cover" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm">{{ r.episode?.title ?? r.item.media.metadata.title }}</p>
          <p class="truncate text-xs text-ink-500">{{ r.episode ? r.item.media.metadata.title : r.item.media.metadata.authorName }}</p>
        </div>
        <button class="rounded p-1.5 text-ink-500 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-30" :disabled="busy || i === 0" :aria-label="`Move ${r.episode?.title ?? r.item.media.metadata.title} up`" @click="move(i, -1)"><Icon name="up" class="h-4 w-4" /></button>
        <button class="rounded p-1.5 text-ink-500 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-30" :disabled="busy || i === rows.length - 1" :aria-label="`Move ${r.episode?.title ?? r.item.media.metadata.title} down`" @click="move(i, 1)"><Icon name="down" class="h-4 w-4" /></button>
        <button class="rounded p-1.5 text-ink-500 hover:bg-ink-800 hover:text-red-300 disabled:opacity-30" :disabled="busy" :aria-label="`Remove ${r.episode?.title ?? r.item.media.metadata.title}`" @click="remove(i)"><Icon name="close" class="h-4 w-4" /></button>
      </li>
    </ol>
    <div v-else-if="collection" class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
      <ItemCard v-for="b in collection.books" :key="b.id" :item="b" />
    </div>
    <ul v-else-if="playlist" class="divide-y divide-ink-800/70">
      <template v-for="i in playlist.items" :key="i.libraryItemId + (i.episodeId ?? '')">
        <EpisodeRow v-if="i.episode" :item="i.libraryItem" :episode="i.episode" show-podcast />
        <li v-else class="p-3"><ItemCard :item="i.libraryItem" class="w-28" /></li>
      </template>
    </ul>
    <p v-if="editing && collection && !rows.length" class="text-sm text-ink-500">This collection is empty. Use "Add to…" on a book to add it.</p>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.secondary {
  @apply flex items-center gap-2 rounded-full border border-ink-700 px-4 py-2 text-sm text-ink-300 hover:border-ink-500 hover:text-ink-100 disabled:opacity-40;
}
</style>
