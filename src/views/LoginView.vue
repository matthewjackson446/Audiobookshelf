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
// The admin's note under the form (HTML, cleaned by the server).
const customMessage = ref<string | null>(null)
// A new server has no accounts: the first one made here is its root account.
const setup = ref(false)
const confirm = ref('')

onMounted(async () => {
  try {
    const status = await abs.status()
    serverVersion.value = status.serverVersion ?? null
    openIdAvailable.value = !!status.authMethods?.includes('openid')
    customMessage.value = status.authFormData?.authLoginCustomMessage || null
    if (!status.isInit) {
      setup.value = true
      username.value = 'root'
    }
  } catch {
    error.value = 'Cannot reach the Audiobookshelf server.'
  }
})

async function submit() {
  error.value = null
  if (setup.value && password.value !== confirm.value) {
    error.value = "The passwords don't match."
    return
  }
  busy.value = true
  try {
    if (setup.value) await abs.init(username.value, password.value)
    await auth.login(username.value, password.value)
    // A new server has no libraries yet: start where they're added.
    if (setup.value) router.replace('/admin/libraries')
    else router.replace(typeof route.query.redirect === 'string' ? route.query.redirect : '/')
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
      <p v-if="setup" class="text-sm text-ink-300">Welcome. This server is new: create its root account, which can manage everything.</p>
      <label class="block space-y-1.5">
        <span class="text-sm text-ink-300">Username</span>
        <input v-model="username" autocomplete="username" required class="field" />
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm text-ink-300">Password</span>
        <input v-model="password" type="password" :autocomplete="setup ? 'new-password' : 'current-password'" :required="setup" class="field" />
      </label>
      <label v-if="setup" class="block space-y-1.5">
        <span class="text-sm text-ink-300">Confirm password</span>
        <input v-model="confirm" type="password" autocomplete="new-password" required class="field" />
      </label>
      <p v-if="error" class="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{{ error }}</p>
      <button :disabled="busy" class="w-full rounded-md bg-accent py-2.5 font-medium text-ink-950 transition hover:bg-accent-strong disabled:opacity-60">
        <template v-if="setup">{{ busy ? 'Setting up…' : 'Create account' }}</template>
        <template v-else>{{ busy ? 'Signing in…' : 'Sign in' }}</template>
      </button>
      <!-- eslint-disable-next-line vue/no-v-html -- the server sanitises it -->
      <div v-if="customMessage && !setup" class="text-center text-sm text-ink-300" data-testid="login-message" v-html="customMessage" />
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
