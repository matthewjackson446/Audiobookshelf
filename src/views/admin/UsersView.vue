<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type AdminLibrary, type AdminUser } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { useAuth } from '@/stores/auth'
import { useLive } from '@/stores/live'
import UserDialog from './UserDialog.vue'

const auth = useAuth()
const live = useLive()
const users = ref<AdminUser[]>([])
const libraries = ref<AdminLibrary[]>([])
const onlineIds = ref<Set<string>>(new Set())
const loading = ref(true)
const error = ref<string | null>(null)
/** The user being edited; null for a new one; undefined when the dialog is shut. */
const editing = ref<AdminUser | null | undefined>(undefined)

const ORDER = { root: 0, admin: 1, user: 2, guest: 3 }
const sorted = computed(() => [...users.value].sort((a, b) => ORDER[a.type] - ORDER[b.type] || a.username.localeCompare(b.username)))
const isOnline = (id: string) => live.presence[id] ?? onlineIds.value.has(id)

onMounted(load)
async function load() {
  loading.value = true
  error.value = null
  try {
    const [u, l, online] = await Promise.all([admin.users(), admin.libraries(), admin.usersOnline()])
    users.value = u
    libraries.value = l
    onlineIds.value = new Set(online.map((o) => o.id))
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

function saved(u: AdminUser) {
  const i = users.value.findIndex((x) => x.id === u.id)
  // The list comes with each user's latest session; a saved user comes without it.
  if (i >= 0) users.value.splice(i, 1, { ...u, latestSession: users.value[i].latestSession })
  else users.value.push(u)
}

const TYPE_LABEL = { root: 'Root', admin: 'Admin', user: 'User', guest: 'Guest' }
function lastSeen(u: AdminUser) {
  if (isOnline(u.id)) return 'Online now'
  if (!u.lastSeen) return 'Never signed in'
  const mins = Math.round((Date.now() - u.lastSeen) / 60000)
  if (mins < 60) return `Seen ${mins <= 1 ? 'just now' : `${mins} min ago`}`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `Seen ${hours} h ago`
  return `Seen ${new Date(u.lastSeen).toLocaleDateString()}`
}
function libraryAccess(u: AdminUser) {
  if (u.type === 'root' || u.permissions.accessAllLibraries) return 'All libraries'
  const names = (u.librariesAccessible ?? []).map((id) => libraries.value.find((l) => l.id === id)?.name).filter(Boolean)
  return names.length ? names.join(', ') : 'No libraries'
}
</script>

<template>
  <section class="space-y-4" aria-labelledby="users-h">
    <div class="flex items-center justify-between gap-3">
      <h2 id="users-h" class="text-xl font-semibold">Users <span v-if="users.length" class="text-base font-normal text-ink-500">{{ users.length }}</span></h2>
      <button class="btn-primary h-9 px-4 text-xs" @click="editing = null"><Icon name="plus" class="h-4 w-4" />New user</button>
    </div>
    <p v-if="error" class="text-red-300">{{ error }}</p>
    <p v-else-if="loading" class="text-ink-500">Loading…</p>
    <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="user-list">
      <li v-for="u in sorted" :key="u.id">
        <button class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-ink-800/60" @click="editing = u">
          <span class="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-700 text-sm font-semibold">
            {{ u.username.slice(0, 1).toUpperCase() }}
            <span v-if="isOnline(u.id)" class="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-ink-900 bg-emerald-400" aria-hidden="true" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="truncate font-medium">{{ u.username }}</span>
              <span v-if="u.id === auth.user?.id" class="text-xs text-ink-500">(you)</span>
              <span class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] text-ink-300">{{ TYPE_LABEL[u.type] }}</span>
              <span v-if="!u.isActive" class="rounded-full bg-red-400/10 px-2 py-0.5 text-[11px] text-red-300">Disabled</span>
            </span>
            <span class="block truncate text-xs text-ink-500">
              {{ lastSeen(u) }} · {{ libraryAccess(u) }}<template v-if="u.latestSession?.displayTitle"> · last played {{ u.latestSession.displayTitle }}<template v-if="u.latestSession.deviceInfo?.clientName"> · {{ u.latestSession.deviceInfo.clientName }}</template></template>
            </span>
          </span>
          <Icon name="chevronRight" class="h-4 w-4 shrink-0 text-ink-500" />
        </button>
      </li>
    </ul>
    <UserDialog v-if="editing !== undefined" :user="editing" :libraries="libraries" @close="editing = undefined" @saved="saved" @deleted="(id) => (users = users.filter((u) => u.id !== id))" />
  </section>
</template>
