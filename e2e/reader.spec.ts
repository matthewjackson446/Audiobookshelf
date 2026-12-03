import { expect, test } from '@playwright/test'
import { api, itemByTitle, resetProgress, signIn } from './helpers'

type Progress = { ebookLocation?: string | null; ebookProgress?: number | null }
const readingProgress = (itemId: string) => api<Progress>(`/api/me/progress/${itemId}`).catch(() => null)

test.beforeEach(({ page }) => signIn(page))

test('an ebook-only book offers Read, not Play', async ({ page }) => {
  const book = await itemByTitle('The Paper Garden')
  await page.goto(`/item/${book.id}`)
  await expect(page.getByRole('link', { name: /^Read|Continue reading/ })).toBeVisible()
  await expect(page.locator('main').getByRole('button', { name: /^(Play|Resume|Continue)/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add to queue' })).toHaveCount(0)
})

test('reads an EPUB, saves the position to the server and reopens there', async ({ page }) => {
  const book = await itemByTitle('The Paper Garden')
  await resetProgress(book.id)
  await page.goto(`/item/${book.id}`)
  await page.getByRole('link', { name: 'Read' }).click()
  await expect(page.getByTestId('epub-view').locator('iframe')).toBeVisible()
  await expect(page.getByTestId('epub-view').frameLocator('iframe').getByRole('heading', { name: 'Seeds' })).toBeVisible()

  // Jump to the middle chapter from the contents list.
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('navigation', { name: 'Contents' }).getByRole('button', { name: 'Folding' }).click()
  await expect(page.getByTestId('epub-view').frameLocator('iframe').getByRole('heading', { name: 'Folding' })).toBeVisible()
  await expect.poll(async () => (await readingProgress(book.id))?.ebookProgress ?? 0, { timeout: 15_000 }).toBeGreaterThan(0.2)
  const saved = (await readingProgress(book.id))!.ebookLocation
  expect(saved).toMatch(/^epubcfi\(/)

  await page.reload()
  await expect(page.getByTestId('epub-view').frameLocator('iframe').getByRole('heading', { name: 'Folding' })).toBeVisible()

  await page.getByRole('button', { name: 'Close reader' }).click()
  await expect(page.getByRole('link', { name: /Continue reading · \d+%/ })).toBeVisible()
  await resetProgress(book.id)
})

test('reads a PDF page by page and saves the page number', async ({ page }) => {
  const book = await itemByTitle('Field Notes')
  await resetProgress(book.id)
  await page.goto(`/read/${book.id}`)
  await expect(page.getByTestId('pdf-page')).toHaveText('Page 1 of 3')
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('pdf-page')).toHaveText('Page 3 of 3')
  await expect.poll(async () => (await readingProgress(book.id))?.ebookLocation, { timeout: 15_000 }).toBe('3')
  expect((await readingProgress(book.id))?.ebookProgress).toBe(1)

  await page.reload()
  await expect(page.getByTestId('pdf-page')).toHaveText('Page 3 of 3')
  await resetProgress(book.id)
})
