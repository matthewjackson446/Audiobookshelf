<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import { ApiError } from '@/api/client'
import { useAuth } from '@/stores/auth'

const auth = useAuth()
const route = useRoute()
const router = useRouter()

const username = ref('')
const password = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const serverVersion = ref<string | null>(null)
const openIdAvailable = ref(false)

onMounted(async () => {
  try {
    const status = await abs.status()
    serverVersion.value = status.serverVersion ?? null
    openIdAvailable.value = !!status.authMethods?.includes('openid')
    if (!status.isInit) error.value = 'This server has not been set up yet. Finish setup in the official web UI first.'
  } catch {
    error.value = 'Cannot reach the Audiobookshelf server.'
  }
})

async function submit() {
  busy.value = true
  error.value = null
  try {
    await auth.login(username.value, password.value)
    router.replace(typeof route.query.redirect === 'string' ? route.query.redirect : '/')
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 401 ? 'Wrong username or password.' : e instanceof Error ? e.message : 'Login failed.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex min-h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,_#2a2216,_transparent_60%)] p-6">
    <form class="w-full max-w-sm space-y-5 rounded-2xl border border-ink-800 bg-ink-900/80 p-8 shadow-2xl backdrop-blur" @submit.prevent="submit">
      <div class="flex items-center gap-3">
        <img src="/icon.svg" class="h-10 w-10" alt="" />
        <div>
          <h1 class="text-xl font-semibold">Shelf</h1>
          <p class="text-xs text-ink-500">for Audiobookshelf<template v-if="serverVersion"> · server v{{ serverVersion }}</template></p>
        </div>
      </div>
      <label class="block space-y-1.5">
        <span class="text-sm text-ink-300">Username</span>
        <input v-model="username" autocomplete="username" required class="field" />
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm text-ink-300">Password</span>
        <input v-model="password" type="password" autocomplete="current-password" class="field" />
      </label>
      <p v-if="error" class="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{{ error }}</p>
      <button :disabled="busy" class="w-full rounded-md bg-accent py-2.5 font-medium text-ink-950 transition hover:bg-accent-strong disabled:opacity-60">
        {{ busy ? 'Signing in…' : 'Sign in' }}
      </button>
      <p v-if="openIdAvailable" class="text-center text-xs text-ink-500">Single sign-on isn't supported here yet. Use a local account.</p>
    </form>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.field {
  @apply w-full rounded-md border border-ink-700 bg-ink-800 px-3 py-2 outline-none focus:border-accent;
}
</style>
