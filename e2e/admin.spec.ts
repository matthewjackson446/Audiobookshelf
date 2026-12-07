import { expect, test } from '@playwright/test'
import { abs, api, signIn } from './helpers'

type User = { id: string; username: string; type: string; isActive: boolean; permissions: { download: boolean; accessAllLibraries: boolean }; librariesAccessible: string[] }
type Library = { id: string; name: string; folders: { id: string; fullPath: string }[]; settings: { disableWatcher: boolean; markAsFinishedTimeRemaining: number | null } }

test.beforeEach(({ page }) => signIn(page))

const userNamed = async (name: string) => (await api<{ users: User[] }>('/api/users')).users.find((u) => u.username === name)
const libraries = async () => (await api<{ libraries: Library[] }>('/api/libraries')).libraries
const libraryNamed = async (name: string) => (await libraries()).find((l) => l.name === name)
const libraryById = async (id: string) => (await libraries()).find((l) => l.id === id)

test('create, edit and delete a user', async ({ page }) => {
  const stale = await userNamed('e2e-listener')
  if (stale) await api(`/api/users/${stale.id}`, { method: 'DELETE' })

  await page.getByRole('link', { name: 'Administration' }).click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page.getByTestId('user-list')).toContainText(abs.username)

  await page.getByRole('button', { name: 'New user' }).click()
  const dialog = page.getByRole('dialog', { name: 'New user' })
  await dialog.getByLabel('Username').fill('e2e-listener')
  await dialog.getByLabel('Password').fill('a test password')
  await dialog.getByRole('checkbox', { name: 'Download' }).uncheck()
  await dialog.getByRole('checkbox', { name: 'All libraries' }).uncheck()
  await expect(dialog.getByRole('button', { name: 'Create user' })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Audiobooks' }).check()
  await dialog.getByRole('button', { name: 'Create user' }).click()
  await expect(dialog).toBeHidden()

  const created = (await userNamed('e2e-listener'))!
  expect(created.type).toBe('user')
  expect(created.isActive).toBe(true)
  expect(created.permissions).toMatchObject({ download: false, accessAllLibraries: false })
  expect(created.librariesAccessible).toEqual([abs.bookLibraryId])

  await page.getByTestId('user-list').getByRole('button', { name: /e2e-listener/ }).click()
  const edit = page.getByRole('dialog', { name: 'Edit e2e-listener' })
  // The library access read back from the server.
  await expect(edit.getByRole('checkbox', { name: 'Audiobooks' })).toBeChecked()
  await edit.getByLabel('Account type').selectOption('guest')
  await edit.getByRole('checkbox', { name: 'Enabled' }).uncheck()
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(page.getByTestId('user-list')).toContainText('Disabled')
  await expect.poll(async () => (await userNamed('e2e-listener'))?.type).toBe('guest')
  expect((await userNamed('e2e-listener'))!.isActive).toBe(false)

  await page.getByTestId('user-list').getByRole('button', { name: /e2e-listener/ }).click()
  await edit.getByRole('button', { name: 'Delete user' }).click()
  await edit.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(edit).toBeHidden()
  await expect(page.getByTestId('user-list')).not.toContainText('e2e-listener')
  expect(await userNamed('e2e-listener')).toBeUndefined()
})

test('scan, edit, add and remove libraries', async ({ page }) => {
  const stale = await libraryNamed('E2E Extra')
  if (stale) await api(`/api/libraries/${stale.id}`, { method: 'DELETE' })
  const books = (await libraryById(abs.bookLibraryId))!

  await page.goto('/admin/libraries')
  const list = page.getByTestId('library-list')
  await expect(list).toContainText(books.folders[0].fullPath)

  // A scan reports its results when the server's task finishes.
  const card = list.getByRole('listitem').filter({ hasText: books.folders[0].fullPath }).first()
  await card.getByRole('button', { name: 'Scan', exact: true }).click()
  await expect(card.getByRole('status')).toContainText('Scanned', { timeout: 30_000 })

  // Change a setting and put it back.
  await card.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: `Edit ${books.name}` })
  await edit.getByLabel('Seconds left').fill('30')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect.poll(async () => (await libraryById(abs.bookLibraryId))?.settings.markAsFinishedTimeRemaining).toBe(30)
  await api(`/api/libraries/${books.id}`, { method: 'PATCH', body: { settings: { markAsFinishedTimeRemaining: books.settings.markAsFinishedTimeRemaining } } })

  // A new library on a folder picked from the server's folders, then deleted.
  await page.getByRole('button', { name: 'New library' }).click()
  const create = page.getByRole('dialog', { name: 'New library' })
  await create.getByLabel('Name').fill('E2E Extra')
  const picker = create.getByTestId('folder-picker')
  await picker.getByLabel('Folder path').fill('/podcasts')
  await picker.getByRole('button', { name: 'Go' }).click()
  await picker.getByRole('button', { name: 'Use this folder' }).click()
  await expect(create).toContainText('/podcasts')
  await create.getByRole('checkbox', { name: 'Scan when created' }).uncheck()
  await create.getByRole('button', { name: 'Create library' }).click()
  await expect(create).toBeHidden()
  await expect(list).toContainText('E2E Extra')
  const extra = (await libraryNamed('E2E Extra'))!
  expect(extra.folders.map((f) => f.fullPath)).toEqual(['/podcasts'])
  // It appears in the sidebar too.
  await expect(page.getByRole('navigation', { name: 'E2E Extra' })).toBeVisible()

  await list.getByRole('listitem').filter({ hasText: 'E2E Extra' }).getByRole('button', { name: 'Edit' }).click()
  const del = page.getByRole('dialog', { name: 'Edit E2E Extra' })
  await del.getByRole('button', { name: 'Delete library' }).click()
  await del.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(del).toBeHidden()
  await expect(list).not.toContainText('E2E Extra')
  expect(await libraryNamed('E2E Extra')).toBeUndefined()
})

test('change a server setting', async ({ page }) => {
  const before = (await api<{ serverSettings: { scannerParseSubtitle: boolean } }>('/api/authorize', { method: 'POST' })).serverSettings.scannerParseSubtitle
  await page.goto('/admin/server')
  const box = page.getByRole('checkbox', { name: /Read subtitles from folder names/ })
  await expect(box).toBeChecked({ checked: before })
  await box.click()
  await expect(page.getByText('Saved')).toBeVisible()
  await expect
    .poll(async () => (await api<{ serverSettings: { scannerParseSubtitle: boolean } }>('/api/authorize', { method: 'POST' })).serverSettings.scannerParseSubtitle)
    .toBe(!before)
  await box.click()
  await expect
    .poll(async () => (await api<{ serverSettings: { scannerParseSubtitle: boolean } }>('/api/authorize', { method: 'POST' })).serverSettings.scannerParseSubtitle)
    .toBe(before)
})
