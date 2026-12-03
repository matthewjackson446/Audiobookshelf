import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

// Paths served by the Audiobookshelf server. In development they are proxied so the
// app and the server share one origin (cookies for token refresh work, no CORS).
const SERVER_PATHS = ['/api', '/login', '/logout', '/auth', '/public', '/hls', '/socket.io', '/status', '/ping', '/feed']

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.ABS_SERVER || 'http://localhost:13378'
  return {
    plugins: [vue(), tailwindcss()],
    build: { chunkSizeWarningLimit: 700 }, // hls.js is ~580 kB and only loaded for transcoded streams
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: {
      port: 5173,
      // /login is the server's login endpoint; this app's own sign-in page is /signin.
      proxy: Object.fromEntries(SERVER_PATHS.map((p) => [p, { target, changeOrigin: true, ws: p === '/socket.io' }]))
    }
  }
})
