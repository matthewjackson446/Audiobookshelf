import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// Paths served by the Audiobookshelf server. In development they are proxied so the
// app and the server share one origin (cookies for token refresh work, no CORS).
// /login is the server's login endpoint; this app's own sign-in page is /signin.
const SERVER_PATHS = ['/api', '/login', '/logout', '/auth', '/public', '/hls', '/socket.io', '/status', '/ping', '/feed']

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.ABS_SERVER || 'http://localhost:13378'
  return {
    plugins: [
      vue(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'icon.svg', 'apple-touch-icon-180x180.png'],
        manifest: {
          name: 'Talevault',
          short_name: 'Talevault',
          description: 'Listen to your own audiobook and podcast library',
          theme_color: '#141416',
          background_color: '#0e0e10',
          display: 'standalone',
          start_url: '/',
          icons: [
            { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
            { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
            { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
          // hls.js (transcoded streams) and the ebook readers are only needed sometimes; fetch them on demand instead of precaching.
          globIgnores: ['**/hls-*.js', '**/EpubReader-*.js', '**/PdfReader-*.js'],
          // Never answer server requests with the app shell.
          navigateFallbackDenylist: SERVER_PATHS.map((p) => new RegExp(`^${p.replace('.', '\.')}(/|$)`)),
          runtimeCaching: [
            {
              urlPattern: ({ url }) => /^\/api\/(items|authors)\/[^/]+\/(cover|image)/.test(url.pathname),
              handler: 'StaleWhileRevalidate',
              options: { cacheName: 'covers', expiration: { maxEntries: 500, maxAgeSeconds: 60 * 60 * 24 * 30 } }
            },
            {
              // The ebook readers aren't precached; keep them once used so downloaded ebooks open offline.
              // File names are content-hashed, so a cached copy is never stale.
              urlPattern: ({ url }) => /^\/assets\/(EpubReader|PdfReader|pdf\.worker)/.test(url.pathname),
              handler: 'CacheFirst',
              options: { cacheName: 'readers', expiration: { maxEntries: 12 } }
            }
          ]
        }
      })
    ],
    build: { chunkSizeWarningLimit: 700 }, // hls.js is ~580 kB and only loaded for transcoded streams
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: {
      port: 5173,
      proxy: Object.fromEntries(SERVER_PATHS.map((p) => [p, { target, changeOrigin: true, ws: p === '/socket.io' }]))
    }
  }
})
