import { expect, test } from '@playwright/test'
import { abs, api, itemByTitle, progressOf, resetProgress, signIn } from './helpers'

test.beforeEach(({ page }) => signIn(page))

test('plays a book and saves progress to the server', async ({ page }) => {
  const book = await itemByTitle('A Standalone Tale')
  await resetProgress(book.id)
  await page.goto(`/item/${book.id}`)
  await page.locator('main').getByRole('button', { name: /^(Play|Resume)/ }).click()
  const pause = page.locator('footer, body').getByRole('button', { name: 'Pause' }).first()
  await expect(pause).toBeVisible()
  await page.waitForTimeout(4000)
  await pause.click() // pausing syncs
  await expect.poll(async () => (await progressOf(book.id))?.currentTime ?? 0, { timeout: 15_000 }).toBeGreaterThan(2)
})

test('queue: add a book, see it in Up next', async ({ page }) => {
  const book = await itemByTitle('Quiet Rivers')
  await page.goto(`/item/${book.id}`)
  await page.getByRole('button', { name: 'Add to queue' }).click()
  await expect(page.getByRole('button', { name: 'Queued' })).toBeVisible()

  const other = await itemByTitle('The Second Lantern')
  await page.goto(`/item/${other.id}`)
  await page.locator('main').getByRole('button', { name: /^(Play|Resume)/ }).click()
  await page.getByRole('button', { name: 'Open player' }).first().click()
  await page.getByRole('button', { name: /^Up next \(1\)/ }).click()
  await expect(page.getByRole('dialog').getByText('Quiet Rivers')).toBeVisible()
})

test('podcast episodes: mark played, latest episodes', async ({ page }) => {
  const show = await itemByTitle('The Test Show', abs.podcastLibraryId)
  const episodes = (await api(`/api/items/${show.id}?expanded=1`)).media.episodes as { id: string; title: string }[]
  const ep = episodes.find((e) => e.title === 'Episode 3')!
  await resetProgress(show.id, ep.id)

  await page.goto(`/item/${show.id}`)
  const row = page.getByRole('listitem').filter({ hasText: 'Episode 3' })
  await row.getByRole('button', { name: 'Mark as played' }).click()
  await expect.poll(async () => (await progressOf(show.id, ep.id))?.isFinished).toBe(true)
  // The default filter hides played episodes.
  await expect(page.getByRole('listitem').filter({ hasText: 'Episode 3' })).toHaveCount(0)

  await page.goto(`/library/${abs.podcastLibraryId}/latest`)
  await expect(page.getByRole('button', { name: 'Play Episode 1' })).toBeVisible()
  // Played episodes are left out.
  await expect(page.getByRole('button', { name: 'Play Episode 3' })).toHaveCount(0)
  // Mark it unplayed on the podcast page and it comes back.
  await page.goto(`/item/${show.id}`)
  await page.getByLabel('Show episodes').selectOption('played')
  await page.getByRole('listitem').filter({ hasText: 'Episode 3' }).getByRole('button', { name: 'Mark as unplayed' }).click()
  await expect.poll(async () => (await progressOf(show.id, ep.id))?.isFinished).toBe(false)
  await page.goto(`/library/${abs.podcastLibraryId}/latest`)
  await expect(page.getByRole('button', { name: 'Play Episode 3' })).toBeVisible()
})
