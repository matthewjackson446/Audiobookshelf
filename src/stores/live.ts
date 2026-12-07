import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { io, type Socket } from 'socket.io-client'
import { get } from '@/api/client'
import type { LogLine, Task } from '@/api/admin'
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
  /** An admin's live log: what to call with each line, and the lowest level wanted. */
  let logWatch: { level: number; onLine: (l: LogLine) => void } | null = null
  const auth = useAuth()

  function authenticate() {
    if (socket?.connected && auth.token) socket.emit('auth', auth.token)
  }

  function connect() {
    if (socket) return
    socket = io({ path: '/socket.io', transports: ['websocket'], upgrade: false, reconnection: true })
    socket.on('connect', authenticate)
    socket.on('init', () => {
      connected.value = true
      if (logWatch) socket?.emit('set_log_listener', logWatch.level)
    })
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
    socket.on('log', (l: LogLine) => logWatch?.onLine(l))
    // Restoring a backup replaces everything this page knows.
    socket.on('backup_applied', () => location.reload())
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

  /** Sends the server's new log lines at level and above to onLine (admins only), until the returned stop is called. */
  function watchLogs(level: number, onLine: (l: LogLine) => void) {
    const watch = { level, onLine }
    logWatch = watch
    if (connected.value) socket?.emit('set_log_listener', level)
    return () => {
      if (logWatch !== watch) return
      logWatch = null
      socket?.emit('remove_log_listener')
    }
  }

  return { connected, tasks, presence, watchLogs }
})
