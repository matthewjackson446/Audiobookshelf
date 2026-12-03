import { expect, test } from '@playwright/test'
import { abs, api, itemByTitle, signIn } from './helpers'

type Collection = { id: string; name: string; description?: string; books: { id: string }[] }
type Playlist = { id: string; name: string; items: { libraryItemId: string; episodeId?: string }[] }

test.beforeEach(({ page }) => signIn(page))

const collectionNamed = async (name: string) =>
  (await api<{ results: Collection[] }>(`/api/libraries/${abs.bookLibraryId}/collections?limit=100`)).results.find((c) => c.name === name)
const playlistNamed = async (name: string, libraryId = abs.podcastLibraryId) =>
  (await api<{ results: Playlist[] }>(`/api/libraries/${libraryId}/playlists?limit=100`)).results.find((p) => p.name === name)

test('create a collection from a book, add, reorder, rename, remove and delete', async ({ page }) => {
  const rivers = await itemByTitle('Quiet Rivers')
  const tale = await itemByTitle('A Standalone Tale')

  await page.goto(`/item/${rivers.id}`)
  await page.getByRole('button', { name: 'Add to…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to…' })
  // Quiet Rivers is already in the sample "Favourites" collection.
  await expect(dialog.getByRole('checkbox', { name: /Favourites/ })).toBeChecked()
  await dialog.getByLabel('New list type').selectOption('collection')
  await dialog.getByLabel('Name').fill('Road trip')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog.getByRole('checkbox', { name: /Road trip/ })).toBeChecked()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  await page.goto(`/item/${tale.id}`)
  await page.getByRole('button', { name: 'Add to…' }).click()
  await dialog.getByRole('checkbox', { name: /Road trip/ }).check()
  await expect.poll(async () => (await collectionNamed('Road trip'))?.books.map((b) => b.id)).toEqual([rivers.id, tale.id])
  await dialog.getByRole('button', { name: 'Close' }).click()

  const created = (await collectionNamed('Road trip'))!
  await page.goto(`/library/${abs.bookLibraryId}/collections/${created.id}`)
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Move A Standalone Tale up' }).click()
  await expect.poll(async () => (await collectionNamed('Road trip'))?.books.map((b) => b.id)).toEqual([tale.id, rivers.id])

  await page.getByLabel('Name').fill('Long drive')
  await page.getByLabel('Description').fill('For the motorway')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect.poll(async () => (await collectionNamed('Long drive'))?.description).toBe('For the motorway')

  await page.getByRole('button', { name: 'Remove Quiet Rivers' }).click()
  await expect.poll(async () => (await collectionNamed('Long drive'))?.books.map((b) => b.id)).toEqual([tale.id])

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete collection' }).click()
  await expect(page).toHaveURL(new RegExp(`/library/${abs.bookLibraryId}/collections$`))
  expect(await collectionNamed('Long drive')).toBeUndefined()
  // The sample collection is untouched.
  expect((await collectionNamed('Favourites'))?.books).toHaveLength(2)
})

test('add an episode to a new playlist, then removing its last entry deletes it', async ({ page }) => {
  await page.goto(`/item/${(await itemByTitle('The Test Show', abs.podcastLibraryId)).id}`)
  await page.getByLabel('Show episodes').selectOption('all')
  await page.getByRole('listitem').filter({ hasText: 'Episode 2' }).getByRole('button', { name: 'Add to playlist' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to…' })
  // Episodes go in playlists only.
  await expect(dialog.getByLabel('New list type')).toHaveCount(0)
  await dialog.getByLabel('Name').fill('Evening')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog.getByRole('checkbox', { name: /Evening/ })).toBeChecked()
  await dialog.getByRole('button', { name: 'Close' }).click()

  const created = await playlistNamed('Evening')
  expect(created?.items).toHaveLength(1)
  await page.goto(`/library/${abs.podcastLibraryId}/playlists/${created!.id}`)
  await expect(page.getByRole('heading', { name: 'Evening' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Remove Episode 2' }).click()
  await expect(page).toHaveURL(new RegExp(`/library/${abs.podcastLibraryId}/playlists$`))
  expect(await playlistNamed('Evening')).toBeUndefined()
})

test('copy a collection into a playlist', async ({ page }) => {
  const favourites = (await collectionNamed('Favourites'))!
  await page.goto(`/library/${abs.bookLibraryId}/collections/${favourites.id}`)
  await page.getByRole('button', { name: 'Copy to a playlist' }).click()
  await expect(page).toHaveURL(/\/playlists\//)
  await expect(page.getByRole('heading', { name: 'Favourites' })).toBeVisible()
  const copy = (await playlistNamed('Favourites', abs.bookLibraryId))!
  expect(copy.items.map((i) => i.libraryItemId)).toEqual(favourites.books.map((b) => b.id))
  await api(`/api/playlists/${copy.id}`, { method: 'DELETE' })
})
