import { expect, test } from '@playwright/test'
import { abs, signIn } from './helpers'
import type { Page } from '@playwright/test'

/** A book card (its link is named after the title). */
const card = (page: Page, title: string) => page.locator('main').getByRole('link', { name: new RegExp(`^${title}`) })

test.beforeEach(({ page }) => signIn(page))

test('home shows the library shelves', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Audiobooks' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Recently Added' })).toBeVisible()
  await expect(card(page, 'The First Lantern').first()).toBeVisible()
})

test('series page lists books in reading order', async ({ page }) => {
  await page.goto(`/library/${abs.bookLibraryId}/series`)
  await page.getByRole('link', { name: /The Lantern Cycle/ }).first().click()
  const titles = page.locator('main').getByText(/The (First|Second) Lantern/)
  await expect(titles.first()).toHaveText(/First/)
  await expect(page.getByRole('button', { name: /Start|Continue/ })).toBeVisible()
})

test('filters by narrator and genre, kept in the address', async ({ page }) => {
  await page.goto(`/library/${abs.bookLibraryId}`)
  await expect(card(page, 'Quiet Rivers')).toBeVisible()
  await page.getByLabel('Narrator').selectOption({ label: 'Nora Reader' })
  await expect(page).toHaveURL(/filter=narrators/)
  await expect(card(page, 'The Second Lantern')).toBeVisible()
  await expect(card(page, 'Quiet Rivers')).toHaveCount(0)
  await page.reload()
  await expect(card(page, 'The First Lantern')).toBeVisible()
  await expect(card(page, 'A Standalone Tale')).toHaveCount(0)

  await page.getByLabel('Genre').selectOption({ label: 'Nature' })
  await expect(card(page, 'Quiet Rivers')).toBeVisible()
  await expect(card(page, 'The First Lantern')).toHaveCount(0)
})

test('collections and playlists', async ({ page }) => {
  await page.goto(`/library/${abs.bookLibraryId}/collections`)
  await page.getByRole('link', { name: /Favourites/ }).click()
  await expect(page.getByRole('heading', { name: 'Favourites' })).toBeVisible()
  await expect(card(page, 'The First Lantern')).toBeVisible()
  await expect(card(page, 'Quiet Rivers')).toBeVisible()

  await page.goto(`/library/${abs.podcastLibraryId}/playlists`)
  await page.getByRole('link', { name: /Commute/ }).click()
  await expect(page.getByRole('heading', { name: 'Commute' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Play Episode/ })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Play all' })).toBeVisible()
})

test('stats and settings page', async ({ page }) => {
  await page.goto('/you')
  await expect(page.getByText('Time listened per day, last 14 days')).toBeVisible()
  await page.getByRole('button', { name: 'Show as table' }).click()
  await expect(page.getByRole('table')).toBeVisible()
  await page.getByTestId('skip-back').selectOption('15')
  await page.reload()
  await expect(page.getByTestId('skip-back')).toHaveValue('15')
  await page.getByRole('button', { name: 'Reset to defaults' }).click()
  await expect(page.getByTestId('skip-back')).toHaveValue('10')
})

test('links to the Windows and Android apps from the latest release', async ({ page }) => {
  await page.goto('/you')
  const apps = page.getByTestId('get-apps')
  await expect(apps.getByRole('link', { name: 'Download APK' })).toHaveAttribute('href', 'https://github.com/example/shelf/releases/latest/download/Shelf-android.apk')
  await expect(apps.getByRole('link', { name: 'Download installer' })).toHaveAttribute('href', 'https://github.com/example/shelf/releases/latest/download/Shelf-windows-installer.exe')
  await expect(apps).toContainText('http://localhost:4173')
})
