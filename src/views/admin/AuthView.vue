<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type AuthSettings } from '@/api/admin'
import Icon from '@/components/Icon.vue'

// Authentication: how people sign in. Passwords always, and optionally OpenID Connect (single sign-on) for the
// official apps. TaleVault itself signs in with passwords only, so they can't be turned off from here.
const settings = ref<AuthSettings | null>(null)
const form = ref<AuthSettings | null>(null)
const mobileUris = ref('')
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const notice = ref<{ text: string; ok: boolean } | null>(null)
const message = ref('')
const savedMessage = ref(false)
const showSecret = ref(false)
const algorithms = ref<string[]>([])

const origin = location.origin
const subfolder = computed(() => form.value?.authOpenIDSubfolderForRedirectURLs ?? '')
const redirects = computed(() => [`${origin}${subfolder.value}/auth/openid/callback`, `${origin}${subfolder.value}/auth/openid/mobile-redirect`])

onMounted(async () => {
  try {
    set(await admin.authSettings())
  } catch (e) {
    error.value = text(e)
  } finally {
    loading.value = false
  }
})

function set(s: AuthSettings) {
  settings.value = s
  form.value = { ...s, authOpenIDMobileRedirectURIs: [...s.authOpenIDMobileRedirectURIs] }
  mobileUris.value = s.authOpenIDMobileRedirectURIs.join('\n')
  message.value = s.authLoginCustomMessage ?? ''
  if (s.authOpenIDTokenSigningAlgorithm && !algorithms.value.includes(s.authOpenIDTokenSigningAlgorithm)) algorithms.value = [s.authOpenIDTokenSigningAlgorithm, ...algorithms.value]
}

function text(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

const openIdOn = computed(() => !!settings.value?.authActiveAuthMethods.includes('openid'))

async function saveMessage() {
  const value = message.value.trim() || null
  if (value === (settings.value?.authLoginCustomMessage ?? null)) return
  busy.value = 'message'
  error.value = null
  try {
    await admin.updateAuthSettings({ authLoginCustomMessage: value })
    // Only the message: set() would also reset the OpenID form, losing anything typed there since.
    const saved = (await admin.authSettings()).authLoginCustomMessage
    if (settings.value) settings.value.authLoginCustomMessage = saved
    if ((message.value.trim() || null) === value) message.value = saved ?? ''
    savedMessage.value = true
    setTimeout(() => (savedMessage.value = false), 2000)
  } catch (e) {
    error.value = text(e)
  } finally {
    busy.value = null
  }
}

/** Reads the provider's discovery document and fills in its addresses. */
async function discover() {
  const f = form.value
  if (!f?.authOpenIDIssuerURL) return
  busy.value = 'discover'
  notice.value = null
  try {
    const issuer = f.authOpenIDIssuerURL.trim().replace(/\/\.well-known\/openid-configuration\/?$/, '').replace(/\/$/, '')
    const c = await admin.issuerConfig(issuer)
    f.authOpenIDIssuerURL = c.issuer || issuer
    f.authOpenIDAuthorizationURL = c.authorization_endpoint ?? f.authOpenIDAuthorizationURL
    f.authOpenIDTokenURL = c.token_endpoint ?? f.authOpenIDTokenURL
    f.authOpenIDUserInfoURL = c.userinfo_endpoint ?? f.authOpenIDUserInfoURL
    f.authOpenIDJwksURL = c.jwks_uri ?? f.authOpenIDJwksURL
    f.authOpenIDLogoutURL = c.end_session_endpoint ?? f.authOpenIDLogoutURL
    if (c.id_token_signing_alg_values_supported?.length) {
      algorithms.value = c.id_token_signing_alg_values_supported
      if (!f.authOpenIDTokenSigningAlgorithm || !algorithms.value.includes(f.authOpenIDTokenSigningAlgorithm)) f.authOpenIDTokenSigningAlgorithm = algorithms.value[0]!
    }
    notice.value = { text: 'Filled in from the provider. Check them, add the client ID and secret, then save.', ok: true }
  } catch (e) {
    notice.value = { text: `Couldn’t read the provider’s settings: ${text(e)}`, ok: false }
  } finally {
    busy.value = null
  }
}

const REQUIRED: [keyof AuthSettings, string][] = [
  ['authOpenIDIssuerURL', 'issuer'],
  ['authOpenIDAuthorizationURL', 'authorize URL'],
  ['authOpenIDTokenURL', 'token URL'],
  ['authOpenIDUserInfoURL', 'user info URL'],
  ['authOpenIDJwksURL', 'JWKS URL'],
  ['authOpenIDClientID', 'client ID'],
  ['authOpenIDClientSecret', 'client secret'],
  ['authOpenIDTokenSigningAlgorithm', 'signing algorithm']
]

/** Saves the OpenID details, and turns OpenID on or off. Passwords stay on. */
async function saveOpenId(enable: boolean) {
  const f = form.value
  if (!f) return
  notice.value = null
  const uris = mobileUris.value
    .split('\n')
    .map((u) => u.trim())
    .filter(Boolean)
  if (enable) {
    const missing = REQUIRED.filter(([k]) => !String(f[k] ?? '').trim()).map(([, l]) => l)
    if (missing.length) {
      notice.value = { text: `To turn OpenID on, fill in the ${missing.join(', ')}.`, ok: false }
      return
    }
  }
  if (uris.some((u) => u !== '*' && !/^\w+:\/\/[\w.-]+(\/[\w./-]*)*$/i.test(u)) || (uris.includes('*') && uris.length > 1)) {
    notice.value = { text: 'App redirect URIs must look like audiobookshelf://oauth, or be a single *.', ok: false }
    return
  }
  busy.value = 'openid'
  try {
    const { authLoginCustomMessage: _m, authActiveAuthMethods: _a, ...rest } = f
    const trimmed = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as Partial<AuthSettings>
    await admin.updateAuthSettings({
      ...trimmed,
      authOpenIDMobileRedirectURIs: uris,
      authActiveAuthMethods: enable ? ['local', 'openid'] : ['local']
    })
    set(await admin.authSettings())
    notice.value = { text: enable ? 'Saved. OpenID sign-in is on.' : 'Saved. OpenID sign-in is off.', ok: true }
  } catch (e) {
    notice.value = { text: text(e), ok: false }
  } finally {
    busy.value = null
  }
}

const URLS: [keyof AuthSettings, string][] = [
  ['authOpenIDAuthorizationURL', 'Authorize URL'],
  ['authOpenIDTokenURL', 'Token URL'],
  ['authOpenIDUserInfoURL', 'User info URL'],
  ['authOpenIDJwksURL', 'JWKS URL'],
  ['authOpenIDLogoutURL', 'Log-out URL (optional)']
]
</script>

<template>
  <section class="space-y-6" aria-labelledby="auth-h">
    <h2 id="auth-h" class="text-xl font-semibold">Authentication</h2>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <template v-else-if="settings && form">
      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Sign-in</h3>
        <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
          <div class="setting">
            <span>Username and password<small class="block text-ink-500">Always on: TaleVault signs in with passwords, so turning them off would lock everyone out of it.</small></span>
            <span class="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300">On</span>
          </div>
          <div class="setting">
            <span>OpenID Connect (single sign-on)<small class="block text-ink-500">For the official Audiobookshelf apps and web page. Set up below.</small></span>
            <span class="rounded-full px-2.5 py-1 text-xs" :class="openIdOn ? 'bg-emerald-500/10 text-emerald-300' : 'bg-ink-800 text-ink-300'" data-testid="openid-state">{{ openIdOn ? 'On' : 'Off' }}</span>
          </div>
          <form class="space-y-2 px-4 py-3 text-sm" @submit.prevent="saveMessage">
            <label for="login-message" class="block">Sign-in page message<small class="block text-ink-500">Shown under the sign-in form, such as who to ask for an account. Simple HTML is allowed.</small></label>
            <textarea id="login-message" v-model="message" rows="2" class="input-field" @blur="saveMessage" />
            <span v-if="savedMessage" class="text-xs text-emerald-400">Saved</span>
          </form>
        </div>
      </div>

      <form class="space-y-2" @submit.prevent="saveOpenId(true)">
        <h3 class="text-sm font-medium text-ink-300">OpenID Connect</h3>
        <div class="space-y-4 rounded-xl bg-ink-900 p-4 text-sm">
          <div class="space-y-1.5">
            <label for="issuer" class="block text-ink-300">Issuer</label>
            <span class="flex gap-2">
              <input id="issuer" v-model="form.authOpenIDIssuerURL" class="input-field min-w-0 flex-1" placeholder="https://auth.example.com/application/o/shelf" />
              <button type="button" class="btn-quiet" :disabled="!form.authOpenIDIssuerURL || !!busy" @click="discover">
                <Icon v-if="busy === 'discover'" name="spinner" class="h-3.5 w-3.5 animate-spin" />Fill in from issuer
              </button>
            </span>
            <small class="block text-ink-500">Your provider’s issuer address (Authentik, Authelia, Keycloak, Google…). Fill in reads the rest from it.</small>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <label v-for="[k, l] in URLS" :key="k" class="block space-y-1.5">
              <span class="text-ink-300">{{ l }}</span>
              <input v-model="form[k] as string" class="input-field font-mono text-xs" />
            </label>
            <div class="space-y-1.5">
              <label for="algorithm" class="block text-ink-300">Signing algorithm</label>
              <select v-if="algorithms.length" id="algorithm" v-model="form.authOpenIDTokenSigningAlgorithm" class="input-field">
                <option v-for="a in algorithms" :key="a" :value="a">{{ a }}</option>
              </select>
              <input v-else id="algorithm" v-model="form.authOpenIDTokenSigningAlgorithm" class="input-field" placeholder="RS256" />
            </div>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="block space-y-1.5">
              <span class="text-ink-300">Client ID</span>
              <input v-model="form.authOpenIDClientID" class="input-field" autocomplete="off" />
            </label>
            <div class="space-y-1.5">
              <label for="client-secret" class="block text-ink-300">Client secret</label>
              <span class="flex gap-2">
                <input id="client-secret" v-model="form.authOpenIDClientSecret" :type="showSecret ? 'text' : 'password'" class="input-field min-w-0 flex-1" autocomplete="new-password" />
                <button type="button" class="btn-quiet" :aria-pressed="showSecret" @click="showSecret = !showSecret">{{ showSecret ? 'Hide' : 'Show' }}</button>
              </span>
            </div>
          </div>
          <div class="space-y-1.5">
            <p class="text-ink-300">Redirect URLs to give the provider</p>
            <p v-for="r in redirects" :key="r" class="rounded-md bg-ink-800 px-3 py-2 font-mono text-xs break-all select-all">{{ r }}</p>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="block space-y-1.5">
              <span class="text-ink-300">Button text</span>
              <input v-model="form.authOpenIDButtonText" class="input-field" placeholder="Login with OpenId" />
            </label>
            <label class="block space-y-1.5">
              <span class="text-ink-300">Match existing accounts by</span>
              <select v-model="form.authOpenIDMatchExistingBy" class="input-field">
                <option :value="null">Don’t match</option>
                <option value="username">Username</option>
                <option value="email">Email</option>
              </select>
            </label>
          </div>
          <div class="flex flex-wrap gap-x-6 gap-y-2">
            <label class="flex items-center gap-2 text-ink-300">
              <input v-model="form.authOpenIDAutoRegister" type="checkbox" class="h-4 w-4 accent-accent" />
              Make an account for new people who sign in
            </label>
            <label class="flex items-center gap-2 text-ink-300">
              <input v-model="form.authOpenIDAutoLaunch" type="checkbox" class="h-4 w-4 accent-accent" />
              Go straight to the provider from the official sign-in page
            </label>
          </div>
          <details class="space-y-4">
            <summary class="cursor-pointer text-ink-300">More: app redirects, groups and permissions</summary>
            <div class="mt-4 space-y-4">
              <label class="block space-y-1.5">
                <span class="text-ink-300">App redirect URIs</span>
                <textarea v-model="mobileUris" rows="2" class="input-field font-mono text-xs" placeholder="audiobookshelf://oauth" />
                <small class="block text-ink-500">Where the official apps may be sent back to, one per line. audiobookshelf://oauth for the official apps.</small>
              </label>
              <div class="grid gap-4 sm:grid-cols-3">
                <label class="block space-y-1.5">
                  <span class="text-ink-300">Group claim</span>
                  <input v-model="form.authOpenIDGroupClaim" class="input-field" placeholder="groups" />
                </label>
                <label class="block space-y-1.5">
                  <span class="text-ink-300">Permissions claim</span>
                  <input v-model="form.authOpenIDAdvancedPermsClaim" class="input-field" />
                </label>
                <label class="block space-y-1.5">
                  <span class="text-ink-300">Subfolder for redirects</span>
                  <input v-model="form.authOpenIDSubfolderForRedirectURLs" class="input-field" placeholder="None" />
                </label>
              </div>
              <small class="block text-ink-500">With a group claim, the provider’s groups admin, user and guest set each account’s type. A permissions claim sets its permissions too.</small>
            </div>
          </details>
          <div class="flex flex-wrap items-center gap-2 border-t border-ink-800 pt-4">
            <button class="btn-primary h-9 px-4 text-xs" :disabled="!!busy">
              <Icon v-if="busy === 'openid'" name="spinner" class="h-4 w-4 animate-spin" />{{ openIdOn ? 'Save' : 'Save and turn on' }}
            </button>
            <button v-if="openIdOn" type="button" class="btn-quiet h-9 px-4" :disabled="!!busy" @click="saveOpenId(false)">Turn off</button>
            <button v-else type="button" class="btn-quiet h-9 px-4" :disabled="!!busy" @click="saveOpenId(false)">Save without turning on</button>
            <span v-if="notice" class="text-xs" :class="notice.ok ? 'text-emerald-400' : 'text-red-300'" role="status">{{ notice.text }}</span>
          </div>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
@reference '../../styles.css';
.setting {
  @apply flex items-center justify-between gap-4 px-4 py-3 text-sm;
}
</style>
