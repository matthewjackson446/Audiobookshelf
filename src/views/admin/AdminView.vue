<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { online } from '@/lib/network'
import { useAuth } from '@/stores/auth'

// Administration: a header with its sections as tabs, and the section below.
const route = useRoute()
const auth = useAuth()
const sections = [
  { name: 'admin-users', label: 'Users' },
  { name: 'admin-libraries', label: 'Libraries' },
  { name: 'admin-server', label: 'Server' },
  { name: 'admin-stats', label: 'Stats' },
  { name: 'admin-metadata', label: 'Metadata' },
  { name: 'admin-review', label: 'Review' },
  { name: 'admin-sessions', label: 'Sessions' },
  { name: 'admin-api-keys', label: 'API keys' },
  { name: 'admin-notifications', label: 'Notifications' },
  { name: 'admin-email', label: 'Email' },
  { name: 'admin-auth', label: 'Authentication' },
  { name: 'admin-feeds', label: 'RSS feeds' },
  { name: 'admin-backups', label: 'Backups' },
  { name: 'admin-logs', label: 'Logs' }
]
const reachable = computed(() => online.value && !auth.offline)
</script>

<template>
  <div class="max-w-5xl space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header>
      <h1 class="flex items-center gap-2 text-2xl font-extrabold tracking-tight md:text-[26px]">
        <RouterLink to="/you" class="icon-btn -ml-2 h-8 w-8 md:hidden" aria-label="Back to You"><Icon name="chevronLeft" class="h-5 w-5" /></RouterLink>
        Administration
      </h1>
      <p class="text-sm text-ink-500">Accounts, libraries and everything the server does<template v-if="auth.serverVersion"> · server v{{ auth.serverVersion }}</template></p>
    </header>
    <nav class="no-scrollbar flex gap-2 overflow-x-auto md:flex-wrap md:overflow-visible" aria-label="Administration">
      <RouterLink v-for="s in sections" :key="s.name" :to="{ name: s.name }" class="chip" :class="{ 'chip-on': route.name === s.name }">{{ s.label }}</RouterLink>
    </nav>
    <p v-if="!reachable" class="text-ink-500">Administration needs a connection to your server.</p>
    <RouterView v-else />
  </div>
</template>
