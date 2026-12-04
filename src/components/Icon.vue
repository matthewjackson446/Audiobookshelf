<script lang="ts">
// Small inline icon set (24×24, stroke icons unless marked filled).
const PATHS = {
  play: { d: 'M7 4.5v15l13-7.5z', fill: true },
  pause: { d: 'M6 5h4v14H6zM14 5h4v14h-4z', fill: true },
  back: { d: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5', fill: false },
  forward: { d: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5', fill: false },
  prev: { d: 'M6 5v14M19 5 9 12l10 7z', fill: false },
  next: { d: 'M18 5v14M5 5l10 7-10 7z', fill: false },
  close: { d: 'M6 6l12 12M18 6 6 18', fill: false },
  expand: { d: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7', fill: false },
  down: { d: 'm6 9 6 6 6-6', fill: false },
  up: { d: 'm6 15 6-6 6 6', fill: false },
  home: { d: 'M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10', fill: false },
  books: { d: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-.8 2.6 15.6-3.5.8z', fill: false },
  series: { d: 'M4 7h12v13H4zM8 4h12v13', fill: false },
  authors: { d: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', fill: false },
  mic: { d: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8', fill: false },
  search: { d: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4', fill: false },
  moon: { d: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z', fill: false },
  bookmark: { d: 'M6 3h12v18l-6-4-6 4z', fill: false },
  list: { d: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', fill: false },
  trash: { d: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', fill: false },
  download: { d: 'M12 4v11M7 10l5 5 5-5M5 20h14', fill: false },
  check: { d: 'm5 12 5 5 9-10', fill: false },
  queue: { d: 'M4 6h12M4 12h12M4 18h8M18 15v6M15 18h6', fill: false },
  offline: { d: 'M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.7M19 13a10 10 0 0 0-2.3-1.6M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 10.7 5M12 20h.01', fill: false },
  settings: { d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z', fill: false },
  user: { d: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', fill: false },
  library: { d: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-.8 2.6 15.6-3.5.8z', fill: false },
  collection: { d: 'M3 7h18v13H3zM6 4h12M8 1h8', fill: false },
  playlist: { d: 'M3 6h12M3 12h12M3 18h7M17 17a2 2 0 1 0 4 0V8l-4 1', fill: false },
  read: { d: 'M2 5c3-1.5 7-1.5 10 1 3-2.5 7-2.5 10-1v14c-3-1.5-7-1.5-10 1-3-2.5-7-2.5-10-1zM12 6v14', fill: false },
  edit: { d: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', fill: false },
  plus: { d: 'M12 5v14M5 12h14', fill: false },
  grip: { d: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01', fill: false },
  volume: { d: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11', fill: false },
  volumeLow: { d: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6', fill: false },
  muted: { d: 'M4 9v6h4l5 4V5L8 9zM16 9l5 6M21 9l-5 6', fill: false },
  filter: { d: 'M3 5h18l-7 8v6l-4 2v-8z', fill: false },
  chevronLeft: { d: 'm15 18-6-6 6-6', fill: false },
  chevronRight: { d: 'm9 18 6-6-6-6', fill: false },
  more: { d: 'M12 12h.01M19 12h.01M5 12h.01', fill: false },
  listPlus: { d: 'M11 12H3M16 6H3M16 18H3M18 9v6M21 12h-6', fill: false },
  folderPlus: { d: 'M12 10v6M9 13h6M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z', fill: false },
  circleCheck: { d: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9 12l2 2 4-4', fill: false },
  gauge: { d: 'm12 14 4-4M3.34 19a10 10 0 1 1 17.32 0', fill: false },
  playing: { d: 'M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3', fill: false },
  grid: { d: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z', fill: false },
  rows: { d: 'M3 5h18M3 12h18M3 19h18', fill: false },
  bookmarkPlus: { d: 'M6 3h12v18l-6-4-6 4zM12 7v6M9 10h6', fill: false },
  sort: { d: 'M3 6h18M6 12h12M10 18h4', fill: false },
  clock: { d: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2', fill: false },
  calendar: { d: 'M3 5h18v16H3zM16 3v4M8 3v4M3 10h18', fill: false },
  chapters: { d: 'M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1', fill: false },
  building: { d: 'M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18zM6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2M10 6h4M10 10h4M10 14h4M10 18h4', fill: false },
  globe: { d: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10z', fill: false },
  logout: { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9', fill: false },
  spinner: { d: 'M12 3a9 9 0 1 0 9 9', fill: false }
} as const

export type IconName = keyof typeof PATHS
</script>

<script setup lang="ts">
defineProps<{ name: IconName }>()
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    :class="[PATHS[name].fill ? 'fill-current' : 'fill-none stroke-current stroke-2', { 'animate-spin': name === 'spinner' }]"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path :d="PATHS[name].d" />
  </svg>
</template>
