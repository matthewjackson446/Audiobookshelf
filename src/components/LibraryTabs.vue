<script setup lang="ts">
defineProps<{ libraryId: string }>()
</script>

<template>
  <nav class="flex gap-1 rounded-lg bg-ink-900 p-1 text-sm">
    <RouterLink :to="{ name: 'library', params: { libraryId } }" class="tab" exact-active-class="tab-active">Books</RouterLink>
    <RouterLink :to="{ name: 'series-list', params: { libraryId } }" class="tab" active-class="tab-active">Series</RouterLink>
    <RouterLink :to="{ name: 'authors', params: { libraryId } }" class="tab" active-class="tab-active">Authors</RouterLink>
  </nav>
</template>

<style scoped>
@reference '../styles.css';
.tab {
  @apply rounded-md px-3 py-1.5 text-ink-300 transition-colors hover:text-ink-100;
}
.tab-active {
  @apply bg-ink-700 text-ink-100;
}
</style>
