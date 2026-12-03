import { readFileSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

// End-to-end tests against a disposable Audiobookshelf server started by e2e/start-abs.sh.
// The tests share one server and change its state, so they run one at a time.
const abs = JSON.parse(readFileSync(new URL('./e2e/.abs.json', import.meta.url), 'utf8')) as { url: string }

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
    // Service workers would serve cached chunks between tests; the offline test doesn't need one.
    serviceWorkers: 'block',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] }
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run build && npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173/signin',
    env: { ABS_SERVER: abs.url, VITE_RELEASES_REPO: 'example/shelf' },
    reuseExistingServer: !process.env.CI,
    timeout: 180_000
  }
})
