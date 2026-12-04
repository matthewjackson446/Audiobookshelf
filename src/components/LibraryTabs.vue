<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useAuth } from '@/stores/auth'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()
const route = useRoute()
const isPodcast = computed(() => auth.libraries.find((l) => l.id === props.libraryId)?.mediaType === 'podcast')

const tabs = computed(() => {
  const p = { libraryId: props.libraryId }
  const t = (label: string, name: string, also: string[] = []) => ({ label, to: { name, params: p }, active: [name, ...also].includes(String(route.name)) })
  return isPodcast.value
    ? [t('Podcasts', 'library'), t('Latest', 'latest'), t('Playlists', 'playlists', ['playlist'])]
    : [t('Books', 'library'), t('Series', 'series-list', ['series']), t('Authors', 'authors'), t('Narrators', 'narrators'), t('Collections', 'collections', ['collection']), t('Playlists', 'playlists', ['playlist'])]
})
</script>

<template>
  <!-- Phones only: on larger screens the sidebar has these links. -->
  <nav class="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 md:hidden" aria-label="Library sections">
    <RouterLink v-for="t in tabs" :key="t.label" :to="t.to" class="tab" :class="{ 'tab-active': t.active }">{{ t.label }}</RouterLink>
  </nav>
</template>

<style scoped>
@reference '../styles.css';
.tab {
  @apply shrink-0 rounded-full bg-ink-800 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-ink-300 transition-colors hover:text-ink-100;
}
.tab-active {
  @apply bg-ink-100 text-ink-950 hover:text-ink-950;
}
</style>
