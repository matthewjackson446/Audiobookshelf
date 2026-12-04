import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { configureAuth } from './api/client'
import { useAuth } from './stores/auth'
import '@fontsource-variable/inter'
import './styles.css'

const app = createApp(App)
app.use(createPinia())

const auth = useAuth()
configureAuth({
  getToken: () => auth.token,
  setToken: auth.setToken,
  onAuthLost: () => {
    auth.clear()
    router.push({ name: 'login', query: { redirect: router.currentRoute.value.fullPath } })
  }
})

app.use(router)
app.mount('#app')
