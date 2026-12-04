<script setup lang="ts">
// A circular skip arrow with the number of seconds inside it, like podcast apps.
defineProps<{ seconds: number; forward?: boolean }>()
</script>

<template>
  <svg viewBox="0 0 24 24" aria-hidden="true" class="fill-none stroke-current" stroke-linecap="round" stroke-linejoin="round">
    <g stroke-width="1.8" :transform="forward ? 'translate(24 0) scale(-1 1)' : undefined">
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </g>
    <text
      x="12"
      y="12.5"
      text-anchor="middle"
      dominant-baseline="middle"
      class="fill-current stroke-none font-bold"
      :font-size="seconds >= 100 ? 6 : 7.5"
    >
      {{ seconds }}
    </text>
  </svg>
</template>
