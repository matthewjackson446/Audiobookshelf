import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// The apps' first page (native/setup/index.html), which asks for the server address. The app's side is a stand-in.
const html = readFileSync(new URL('../native/setup/index.html', import.meta.url), 'utf8')

test('the apps warn about http addresses and fill in the scheme', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any
    w.opened = []
    w.__TAURI__ = { core: { invoke: async (_: string, args: { url: string }) => void w.opened.push(args.url) } }
  })
  await page.route('http://setup.test/**', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('http://setup.test/')
  const address = page.getByLabel('TaleVault address')
  const warning = page.getByText('nothing is encrypted')
  for (const [typed, opened] of [
    ['https://books.example.com', 'https://books.example.com'],
    ['books.example.com', 'https://books.example.com'],
    ['192.168.1.9:13380', 'http://192.168.1.9:13380'],
    ['172.15.0.1', 'https://172.15.0.1'],
    ['tower:13380', 'http://tower:13380'],
    ['tower.local:13380', 'http://tower.local:13380'],
    ['http://books.example.com', 'http://books.example.com'],
    ['https://192.168.1.9', 'https://192.168.1.9']
  ]) {
    await address.fill(typed!)
    await expect(warning).toBeVisible({ visible: opened!.startsWith('http:') })
    await page.getByRole('button', { name: 'Open TaleVault' }).click()
    expect(await page.evaluate(() => (window as any).opened.at(-1))).toBe(opened)
  }
  await page.goto('http://setup.test/?unreachable=' + encodeURIComponent('http://192.168.1.9:13380/'))
  await expect(address).toHaveValue('http://192.168.1.9:13380/')
  await expect(warning).toBeVisible()
})
