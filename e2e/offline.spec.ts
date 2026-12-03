import { expect, test } from '@playwright/test'
import { itemByTitle, progressOf, resetProgress, signIn } from './helpers'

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
