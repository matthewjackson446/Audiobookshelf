<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { admin, defaultPermissions, type AdminLibrary, type AdminUser, type Permissions, type UserType } from '@/api/admin'
import Modal from '@/components/Modal.vue'
import { useAuth } from '@/stores/auth'

// Create a user (no user given) or edit one: account, password, type and permissions, library access, delete.
const props = defineProps<{ user?: AdminUser | null; libraries: AdminLibrary[] }>()
const emit = defineEmits<{ close: []; saved: [AdminUser]; deleted: [string] }>()
const auth = useAuth()
const modal = ref<InstanceType<typeof Modal> | null>(null)

const isNew = !props.user
const isRoot = props.user?.type === 'root'
const isSelf = props.user?.id === auth.user?.id
const form = reactive({
  username: props.user?.username ?? '',
  email: props.user?.email ?? '',
  password: '',
  type: (props.user?.type ?? 'user') as UserType,
  isActive: props.user?.isActive ?? true,
  permissions: props.user
    ? ({ ...props.user.permissions, librariesAccessible: [...(props.user.librariesAccessible ?? [])], itemTagsSelected: [...(props.user.itemTagsSelected ?? [])] } as Permissions)
    : defaultPermissions('user')
})

// A new user's permissions follow its type until one is changed by hand, as the official client does.
const touched = ref(false)
watch(
  () => form.type,
  (t) => {
    if (isNew && !touched.value) form.permissions = defaultPermissions(t)
  }
)

const TOGGLES: { key: keyof Permissions; label: string; hint?: string }[] = [
  { key: 'download', label: 'Download', hint: 'Download books and episodes to their devices.' },
  { key: 'update', label: 'Edit', hint: 'Change item details, collections and covers.' },
  { key: 'delete', label: 'Delete', hint: 'Delete items and collections.' },
  { key: 'upload', label: 'Upload', hint: 'Add books and podcasts to the server.' },
  { key: 'createEreader', label: 'Add e-reader devices', hint: 'Send ebooks to their own e-readers.' },
  { key: 'accessExplicitContent', label: 'Explicit content', hint: 'See items marked explicit.' }
]
const typeLocked = isRoot || isSelf

const busy = ref(false)
const error = ref<string | null>(null)
const confirmingDelete = ref(false)
const valid = computed(() => form.username.trim() && (!isNew || form.password) && (form.permissions.accessAllLibraries || form.permissions.librariesAccessible.length))

function toggleLibrary(id: string, on: boolean) {
  touched.value = true
  const list = form.permissions.librariesAccessible.filter((l) => l !== id)
  form.permissions.librariesAccessible = on ? [...list, id] : list
}

async function save() {
  if (!valid.value) return
  busy.value = true
  error.value = null
  try {
    const permissions = { ...form.permissions, librariesAccessible: form.permissions.accessAllLibraries ? [] : form.permissions.librariesAccessible }
    const body = { username: form.username.trim(), email: form.email.trim() || null, isActive: form.isActive, permissions }
    const saved = isNew
      ? await admin.createUser({ ...body, password: form.password, type: form.type })
      : await admin.updateUser(props.user!.id, {
          ...body,
          ...(typeLocked ? {} : { type: form.type }),
          ...(form.password ? { password: form.password } : {})
        })
    emit('saved', saved)
    modal.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function remove() {
  busy.value = true
  error.value = null
  try {
    await admin.deleteUser(props.user!.id)
    emit('deleted', props.user!.id)
    modal.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    confirmingDelete.value = false
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal ref="modal" :title="isNew ? 'New user' : `Edit ${user!.username}`" :subtitle="isRoot ? 'The root account' : undefined" wide @close="emit('close')">
    <form id="user-form" class="space-y-5" @submit.prevent="save">
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">Username</span>
          <input v-model="form.username" class="input-field" autocomplete="off" required />
        </label>
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">Email <span class="text-ink-500">(optional)</span></span>
          <input v-model="form.email" type="email" class="input-field" autocomplete="off" />
        </label>
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">{{ isNew ? 'Password' : 'New password' }}</span>
          <input v-model="form.password" type="password" class="input-field" autocomplete="new-password" :required="isNew" :placeholder="isNew ? '' : 'Leave empty to keep it'" />
        </label>
        <label class="space-y-1 text-sm">
          <span class="text-ink-300">Account type</span>
          <select v-model="form.type" class="input-field" :disabled="typeLocked">
            <option v-if="isRoot" value="root">Root</option>
            <option value="admin">Admin</option>
            <option value="user">User</option>
            <option value="guest">Guest</option>
          </select>
        </label>
      </div>
      <p v-if="form.type === 'guest'" class="text-xs text-ink-500">Guests can listen, but the server doesn't save their progress.</p>

      <label class="flex items-center justify-between gap-4 rounded-lg bg-ink-800/60 px-3 py-2.5 text-sm">
        <span>
          Enabled
          <small class="block text-ink-500">A disabled user can't sign in.</small>
        </span>
        <input v-model="form.isActive" type="checkbox" class="h-5 w-5 accent-accent" :disabled="isRoot || isSelf" />
      </label>

      <div v-if="!isRoot" class="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <fieldset class="space-y-0.5">
          <legend class="mb-1 text-[11px] font-semibold tracking-wider text-ink-500 uppercase">Can</legend>
          <label v-for="t in TOGGLES" :key="t.key" class="row" :title="t.hint">
            <span>{{ t.label }}</span>
            <input v-model="form.permissions[t.key]" type="checkbox" class="h-4 w-4 accent-accent" @change="touched = true" />
          </label>
        </fieldset>
        <fieldset class="space-y-0.5">
          <legend class="mb-1 text-[11px] font-semibold tracking-wider text-ink-500 uppercase">Libraries</legend>
          <label class="row">
            <span>All libraries</span>
            <input v-model="form.permissions.accessAllLibraries" type="checkbox" class="h-4 w-4 accent-accent" @change="touched = true" />
          </label>
          <template v-if="!form.permissions.accessAllLibraries">
            <label v-for="l in libraries" :key="l.id" class="row pl-5">
              <span>{{ l.name }}</span>
              <input
                type="checkbox"
                class="h-4 w-4 accent-accent"
                :checked="form.permissions.librariesAccessible.includes(l.id)"
                @change="toggleLibrary(l.id, ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <p v-if="!form.permissions.librariesAccessible.length" class="pl-5 text-xs text-red-300">Pick at least one library.</p>
          </template>
        </fieldset>
      </div>
    </form>

    <template #footer>
      <template v-if="confirmingDelete">
        <span class="mr-auto text-sm">Delete {{ user!.username }}? Their progress and playlists go too.</span>
        <button type="button" class="btn-quiet" :disabled="busy" @click="confirmingDelete = false">Cancel</button>
        <button type="button" class="btn-quiet border-red-400/50 text-red-300 hover:bg-red-400/10 hover:text-red-200" :disabled="busy" @click="remove">Delete</button>
      </template>
      <template v-else>
        <button v-if="!isNew && !isRoot && !isSelf" type="button" class="btn-quiet mr-auto text-red-300 hover:text-red-200" :disabled="busy" @click="confirmingDelete = true">Delete user</button>
        <p v-if="error" class="mr-auto text-sm text-red-300">{{ error }}</p>
        <button type="button" class="btn-quiet ml-auto" :disabled="busy" @click="modal?.close()">Cancel</button>
        <button type="submit" form="user-form" class="btn-primary h-8 px-4 text-xs" :disabled="busy || !valid">{{ isNew ? 'Create user' : 'Save' }}</button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
@reference '../../styles.css';
.row {
  @apply flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-sm hover:bg-ink-800/60;
}
</style>
