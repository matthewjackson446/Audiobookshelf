import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { io, type Socket } from 'socket.io-client'
import { get } from '@/api/client'
import type { Task } from '@/api/admin'
import type { MediaProgress, User } from '@/api/types'
import { useAuth } from './auth'

/**
 * Live updates from the server over socket.io, as the official client receives them.
 * The socket authenticates by emitting 'auth' with the access token after connecting.
 * Used for: progress changes from other devices, user changes (bookmarks, progress lists), the server's tasks
 * (library scans), and for admins who comes online.
 */
export const useLive = defineStore('live', () => {
  const connected = ref(false)
  /** Server tasks (library scans and the like) started or finished since connecting, newest last. */
  const tasks = ref<Task[]>([])
  /** Ids of users the server reports coming online or going offline since connecting. */
  const presence = ref<Record<string, boolean>>({})
  let socket: Socket | null = null
  const auth = useAuth()

  function authenticate() {
    if (socket?.connected && auth.token) socket.emit('auth', auth.token)
  }

  function connect() {
    if (socket) return
    socket = io({ path: '/socket.io', transports: ['websocket'], upgrade: false, reconnection: true })
    socket.on('connect', authenticate)
    socket.on('init', () => (connected.value = true))
    socket.on('disconnect', () => (connected.value = false))
    socket.on('auth_failed', async () => {
      connected.value = false
      // Usually an expired access token: any API call refreshes it, and the token watcher re-authenticates.
      await get('/api/me').catch(() => {})
    })
    socket.on('user_item_progress_updated', (p: { id: string; data: MediaProgress | null }) => auth.applyProgress(p.id, p.data))
    socket.on('user_updated', (u: User) => auth.applyUser(u))
    const putTask = (t: Task) => (tasks.value = [...tasks.value.filter((x) => x.id !== t.id), t])
    socket.on('task_started', putTask)
    socket.on('task_finished', putTask)
    socket.on('user_online', (u: { id: string }) => (presence.value = { ...presence.value, [u.id]: true }))
    socket.on('user_offline', (u: { id: string }) => (presence.value = { ...presence.value, [u.id]: false }))
  }

  function disconnect() {
    socket?.disconnect()
    socket = null
    connected.value = false
    tasks.value = []
    presence.value = {}
  }

  watch(() => auth.token, authenticate)
  watch(
    () => auth.isLoggedIn,
    (inNow) => (inNow ? connect() : disconnect()),
    { immediate: true }
  )

  return { connected, tasks, presence }
})
