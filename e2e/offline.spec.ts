import { expect, test } from '@playwright/test'
import { api, itemByTitle, progressOf, resetProgress, signIn } from './helpers'

test('downloads a book, plays it offline, and syncs progress on reconnect', async ({ page, context }) => {
  await signIn(page)
  const book = await itemByTitle('The First Lantern')
  await resetProgress(book.id)

  await page.goto(`/item/${book.id}`)
  await page.getByRole('button', { name: 'Download for offline' }).click()
  await expect(page.getByRole('button', { name: /^Downloaded/ })).toBeVisible({ timeout: 30_000 })

  // Load the downloads page (and its code) before the connection drops.
  await page.getByRole('link', { name: 'Downloads' }).first().click()
  await expect(page.getByTestId('downloads').getByText('The First Lantern')).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByText("You're offline.")).toBeVisible()
  await page.getByRole('button', { name: 'Play The First Lantern' }).click()
  const pause = page.getByRole('button', { name: 'Pause' }).first()
  await expect(pause).toBeVisible()
  await page.waitForTimeout(4000)
  await pause.click()
  await expect(page.getByText(/offline progress update/)).toBeVisible()
  expect((await progressOf(book.id))?.currentTime ?? 0).toBe(0)

  await context.setOffline(false)
  await expect.poll(async () => (await progressOf(book.id))?.currentTime ?? 0, { timeout: 20_000 }).toBeGreaterThan(2)
  await expect(page.getByText(/offline progress update/)).toHaveCount(0)
})

test('downloads an ebook, reads it offline, and syncs the position on reconnect', async ({ page, context }) => {
  await signIn(page)
  const book = await itemByTitle('The Paper Garden')
  await resetProgress(book.id)
  const reading = async () => (await api<{ ebookProgress?: number }>(`/api/me/progress/${book.id}`).catch(() => null))?.ebookProgress ?? 0

  await page.goto(`/item/${book.id}`)
  await page.getByRole('button', { name: 'Download ebook for offline' }).click()
  await expect(page.getByRole('button', { name: /^Downloaded ebook/ })).toBeVisible({ timeout: 30_000 })

  await page.getByRole('link', { name: 'Downloads' }).first().click()
  const row = page.getByTestId('downloads').getByRole('listitem').filter({ hasText: 'The Paper Garden' })
  await expect(row.getByText(/EPUB · Not started/)).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByText("You're offline.")).toBeVisible()
  await row.getByRole('link', { name: 'Read The Paper Garden' }).click()
  const pages = page.getByTestId('epub-view').frameLocator('iframe')
  await expect(pages.getByRole('heading', { name: 'Seeds' })).toBeVisible()
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('navigation', { name: 'Contents' }).getByRole('button', { name: 'Folding' }).click()
  await expect(pages.getByRole('heading', { name: 'Folding' })).toBeVisible()
  await page.getByRole('button', { name: 'Close reader' }).click()

  await expect(row.getByText(/EPUB · \d+% read/)).toBeVisible()
  await expect(page.getByText(/offline progress update/)).toBeVisible()
  expect(await reading()).toBe(0)

  await context.setOffline(false)
  await expect.poll(reading, { timeout: 20_000 }).toBeGreaterThan(0.2)
  await expect(page.getByText(/offline progress update/)).toHaveCount(0)
  await resetProgress(book.id)
})
