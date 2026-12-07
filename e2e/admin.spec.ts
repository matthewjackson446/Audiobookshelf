import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { abs, api, itemByTitle, resetProgress, signIn } from './helpers'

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

type Backup = { id: string; filename: string }
const backups = async () => (await api<{ backups: Backup[] }>('/api/backups')).backups

test('make, download, upload and delete backups', async ({ page }) => {
  const before = new Set((await backups()).map((b) => b.id))
  await page.goto('/admin/backups')
  await page.getByRole('button', { name: 'Back up now' }).click()
  await expect.poll(async () => (await backups()).filter((b) => !before.has(b.id)).length).toBe(1)
  const made = (await backups()).find((b) => !before.has(b.id))!
  const list = page.getByTestId('backup-list')
  const row = list.getByRole('listitem').filter({ hasText: made.filename })
  await expect(row).toBeVisible()

  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: 'Download' }).click()])
  expect(download.suggestedFilename()).toBe(made.filename)
  const buffer = readFileSync(await download.path())

  // The server refuses a backup it already has, so delete it, then upload it back.
  await row.getByRole('button', { name: /Delete the backup/ }).click()
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row).toBeHidden()
  expect((await backups()).some((b) => b.id === made.id)).toBe(false)
  await page.getByTestId('backup-upload').setInputFiles({ name: made.filename, mimeType: 'application/zip', buffer })
  await expect(row).toBeVisible()

  // The restore dialog warns, and can be left without restoring.
  await row.getByRole('button', { name: 'Restore' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore this backup?' })
  await expect(dialog).toContainText('Anything changed since is lost')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  for (const b of await backups()) if (!before.has(b.id)) await api(`/api/backups/${b.id}`, { method: 'DELETE' })
})

test('read the server log, live and filtered', async ({ page }) => {
  const before = new Set((await backups()).map((b) => b.id))
  await page.goto('/admin/logs')
  const lines = page.getByTestId('log-lines')
  await expect(lines.getByTestId('log-line').first()).toBeVisible()
  // Give the live log a moment to start, then make the server write lines.
  await page.waitForTimeout(1000)
  await api('/api/backups', { method: 'POST' })
  await expect(lines).toContainText('Backup successful')
  await page.getByRole('searchbox', { name: 'Filter the log' }).fill('Backup successful')
  await expect(lines.getByTestId('log-line')).not.toHaveCount(0)
  for (const text of await lines.getByTestId('log-line').allTextContents()) expect(text).toContain('Backup successful')
  await page.getByRole('combobox', { name: 'Lowest level shown' }).selectOption('Errors')
  await expect(lines).not.toContainText('Backup successful')

  for (const b of await backups()) if (!before.has(b.id)) await api(`/api/backups/${b.id}`, { method: 'DELETE' })
})

test('see what is playing, close it, and delete history', async ({ page }) => {
  type Session = { id: string; deviceInfo?: { clientName?: string } }
  const book = await itemByTitle('A Standalone Tale')
  const play = await api<{ id: string }>(`/api/items/${book.id}/play`, { method: 'POST', body: { deviceInfo: { clientName: 'E2E Script', deviceId: 'e2e-script' }, mediaPlayer: 'e2e' } })
  await api(`/api/session/${play.id}/sync`, { method: 'POST', body: { currentTime: 30, timeListened: 30, duration: 0 } })

  await page.goto('/admin/sessions')
  const now = page.getByTestId('open-sessions').getByRole('listitem').filter({ hasText: 'E2E Script' })
  await expect(now).toContainText('A Standalone Tale')
  await now.getByRole('button', { name: 'Close' }).click()
  await expect(now).toBeHidden()
  expect((await api<{ sessions: Session[] }>('/api/sessions/open')).sessions.some((s) => s.id === play.id)).toBe(false)

  const row = page.getByTestId('session-history').getByRole('listitem').filter({ hasText: 'E2E Script' })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('A Standalone Tale')
  await row.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Delete 1' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row).toHaveCount(0)
  const stored = await api<{ sessions: Session[] }>('/api/sessions?itemsPerPage=100&sort=updatedAt&desc=1')
  expect(stored.sessions.some((s) => s.id === play.id)).toBe(false)
  await resetProgress(book.id)
})

test('make an API key, turn it off and delete it', async ({ page }) => {
  const me = (key: string) => fetch(`${abs.url}/api/me`, { headers: { Authorization: `Bearer ${key}` } })
  await page.goto('/admin/api-keys')
  await page.getByRole('button', { name: 'New key' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API key' })
  await dialog.getByLabel('Name').fill('e2e key')
  await dialog.getByLabel('Expires').selectOption('In 30 days')
  await dialog.getByRole('button', { name: 'Make key' }).click()
  const shown = page.getByRole('dialog', { name: 'Key made' })
  const key = (await shown.getByTestId('new-api-key').textContent())!.trim()
  expect(key.length).toBeGreaterThan(20)
  await shown.getByRole('button', { name: 'Done' }).click()
  await expect(shown).toBeHidden()

  const res = await me(key)
  expect(res.status).toBe(200)
  expect((await res.json()).username).toBe(abs.username)

  const row = page.getByTestId('api-key-list').getByRole('listitem').filter({ hasText: 'e2e key' })
  await expect(row).toContainText(`Acts as ${abs.username}`)
  await expect(row).toContainText('expires')
  await row.getByRole('checkbox', { name: 'On' }).uncheck()
  await expect(row).toContainText('Off')
  await expect.poll(async () => (await me(key)).status).toBe(401)

  await row.getByRole('button', { name: 'Delete the key e2e key' }).click()
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row).toHaveCount(0)
  expect((await api<{ apiKeys: { name: string }[] }>('/api/api-keys')).apiKeys.some((k) => k.name === 'e2e key')).toBe(false)
})
