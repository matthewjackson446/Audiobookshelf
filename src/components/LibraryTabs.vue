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
    : [t('Books', 'library'), t('Series', 'series-list', ['series']), t('Authors', 'authors'), t('Collections', 'collections', ['collection']), t('Playlists', 'playlists', ['playlist'])]
})
</script>

<template>
  <nav class="-mx-5 flex gap-1 overflow-x-auto px-5 text-sm sm:mx-0 sm:px-0">
    <div class="flex gap-1 rounded-lg bg-ink-900 p-1">
      <RouterLink v-for="t in tabs" :key="t.label" :to="t.to" class="tab" :class="{ 'tab-active': t.active }">{{ t.label }}</RouterLink>
    </div>
  </nav>
</template>

<style scoped>
@reference '../styles.css';
.tab {
  @apply rounded-md px-3 py-1.5 whitespace-nowrap text-ink-300 transition-colors hover:text-ink-100;
}
.tab-active {
  @apply bg-ink-700 text-ink-100;
}
</style>
