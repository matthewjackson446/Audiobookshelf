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
  // The book cards, not the Start/Continue button, which names whichever book is next.
  const titles = page.locator('main').getByRole('link', { name: /^The (First|Second) Lantern/ })
  await expect(titles.first()).toHaveAccessibleName(/^The First Lantern/)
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
  await expect(apps.getByRole('link', { name: 'Download APK' })).toHaveAttribute('href', 'https://github.com/example/shelf/releases/latest/download/Talevault-android.apk')
  await expect(apps.getByRole('link', { name: 'Download installer' })).toHaveAttribute('href', 'https://github.com/example/shelf/releases/latest/download/Talevault-windows-installer.exe')
  await expect(apps).toContainText('http://localhost:4173')
})

test('narrators page opens the library filtered by narrator', async ({ page }) => {
  await page.goto(`/library/${abs.bookLibraryId}/narrators`)
  await expect(page.getByRole('heading', { name: 'Narrators' })).toBeVisible()
  await page.locator('main').getByRole('link', { name: /Nora Reader/ }).click()
  await expect(page).toHaveURL(/filter=narrators/)
  await expect(card(page, 'The First Lantern')).toBeVisible()
  await expect(card(page, 'Quiet Rivers')).toHaveCount(0)
})

test('A–Z index jumps through a big library without loading all of it', async ({ page }) => {
  // A made-up library of 608 books: ten starting with a number, then 23 for each letter.
  const titles = [
    ...Array.from({ length: 10 }, (_, i) => `${i} Things`),
    ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].flatMap((l) => Array.from({ length: 23 }, (_, j) => `${l}ook ${String(j + 1).padStart(2, '0')}`))
  ]
  const books = titles.map((title, i) => ({
    id: `fake-${i}`,
    libraryId: abs.bookLibraryId,
    mediaType: 'book',
    media: { metadata: { title, authorName: 'Some Author' }, duration: 3600 }
  }))
  const pagesAsked = new Set<string>()
  await page.route(/\/api\/libraries\/[^/]+\/items\?/, (route) => {
    const q = new URL(route.request().url()).searchParams
    const limit = Number(q.get('limit'))
    const p = Number(q.get('page'))
    pagesAsked.add(String(p))
    return route.fulfill({ json: { results: books.slice(p * limit, (p + 1) * limit), total: books.length, limit, page: p } })
  })

  await page.goto(`/library/${abs.bookLibraryId}`)
  await expect(card(page, '0 Things')).toBeVisible()
  const index = page.getByRole('navigation', { name: 'Jump to letter' })

  await index.getByRole('button', { name: 'Jump to M' }).click()
  await expect(card(page, 'Mook 01')).toBeInViewport()
  await index.getByRole('button', { name: 'Jump to C' }).click()
  await expect(card(page, 'Cook 01')).toBeInViewport()
  await index.getByRole('button', { name: 'Jump to numbers' }).click()
  await expect(card(page, '0 Things')).toBeInViewport()
  // 13 pages in all; the jumps and the rows on screen need only some of them.
  expect(pagesAsked.size).toBeLessThan(13)
})
