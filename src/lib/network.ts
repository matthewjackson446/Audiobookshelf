import { ref } from 'vue'

/** Whether the browser thinks it is online; updated by the online/offline events. */
export const online = ref(navigator.onLine)
window.addEventListener('online', () => (online.value = true))
window.addEventListener('offline', () => (online.value = false))
