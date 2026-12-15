<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { admin, type RssFeed } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { copyText } from '@/lib/insecure'

// Open RSS feeds: books, collections and series published as podcast feeds for other podcast apps.
const feeds = ref<RssFeed[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const confirmClose = ref<string | null>(null)
const copied = ref<string | null>(null)

onMounted(load)

async function load() {
  try {
    feeds.value = (await admin.feeds()).sort((a, b) => b.createdAt - a.createdAt)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

async function close(f: RssFeed) {
  busy.value = f.id
  error.value = null
  try {
    await admin.closeFeed(f.id)
    feeds.value = feeds.value.filter((x) => x.id !== f.id)
    confirmClose.value = null
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = null
  }
}

async function copy(f: RssFeed) {
  await copyText(f.feedUrl)
  copied.value = f.id
  setTimeout(() => copied.value === f.id && (copied.value = null), 2000)
}

const KIND: Record<RssFeed['entityType'], string> = { libraryItem: 'Book or podcast', collection: 'Collection', series: 'Series' }
const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' })
const count = (f: RssFeed) => `${f.episodes.length} ${f.episodes.length === 1 ? 'episode' : 'episodes'}`
</script>

<template>
  <section class="space-y-4" aria-labelledby="feeds-h">
    <h2 id="feeds-h" class="text-xl font-semibold">RSS feeds</h2>
    <p class="text-sm text-ink-500">
      An open feed publishes a book, collection or series as a podcast, so any podcast app can play it without an account. Anyone with the address can listen,
      so close feeds you no longer need.
    </p>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!feeds.length" class="text-ink-500">No feeds are open. The official apps and web page can open one from a book, collection or series.</p>
    <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="feed-list">
      <li v-for="f in feeds" :key="f.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
        <div class="min-w-0 sm:flex-1">
          <p class="flex items-center gap-2 text-sm font-medium">
            {{ f.meta.title }}
            <span class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-normal text-ink-300">{{ KIND[f.entityType] }}</span>
          </p>
          <p class="truncate font-mono text-xs text-ink-300">{{ f.feedUrl }}</p>
          <p class="text-xs text-ink-500">{{ count(f) }} · opened {{ date(f.createdAt) }}<template v-if="f.meta.preventIndexing"> · hidden from podcast directories</template></p>
        </div>
        <div v-if="confirmClose === f.id" class="flex items-center gap-2 text-xs">
          <span class="text-ink-300">Close this feed? Podcast apps using it stop getting it.</span>
          <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy === f.id" @click="close(f)">Close feed</button>
          <button class="btn-quiet" @click="confirmClose = null">Keep</button>
        </div>
        <div v-else class="flex shrink-0 gap-2">
          <button class="btn-quiet" @click="copy(f)"><Icon v-if="copied === f.id" name="check" class="h-3.5 w-3.5" />{{ copied === f.id ? 'Copied' : 'Copy address' }}</button>
          <button class="btn-quiet" @click="confirmClose = f.id">Close</button>
        </div>
      </li>
    </ul>
  </section>
</template>
