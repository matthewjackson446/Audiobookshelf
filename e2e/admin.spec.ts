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

test('add, change, turn off and delete a notification', async ({ page }) => {
  type Settings = { appriseApiUrl: string | null; maxFailedAttempts: number; maxNotificationQueue: number; notifications: { id: string; eventName: string; urls: string[]; titleTemplate: string; enabled: boolean }[] }
  const settings = async () => (await api<{ settings: Settings }>('/api/notifications')).settings
  const before = await settings()
  for (const n of before.notifications.filter((n) => n.urls.includes('json://e2e.invalid/hook'))) await api(`/api/notifications/${n.id}`, { method: 'DELETE' })

  await page.goto('/admin/notifications')
  await page.getByRole('button', { name: 'New notification' }).click()
  const dialog = page.getByRole('dialog', { name: 'New notification' })
  await dialog.getByLabel('When').selectOption('onBackupCompleted')
  await expect(dialog.getByLabel('Title')).toHaveValue('Backup Completed')
  await dialog.getByLabel('Send to').fill('json://e2e.invalid/hook')
  await dialog.getByLabel('Title').fill('Backed up: ')
  await dialog.getByRole('button', { name: 'backupSize' }).click()
  await expect(dialog.getByLabel('Title')).toHaveValue('Backed up: {{backupSize}}')
  await dialog.getByRole('button', { name: 'Add notification' }).click()
  await expect(dialog).toBeHidden()

  const made = (await settings()).notifications.find((n) => n.urls.includes('json://e2e.invalid/hook'))!
  expect(made).toMatchObject({ eventName: 'onBackupCompleted', titleTemplate: 'Backed up: {{backupSize}}', enabled: true })
  const row = page.getByTestId('notification-list').getByRole('listitem').filter({ hasText: 'Backup finished' })
  // Without an Apprise address there's nothing to test with.
  if (!before.appriseApiUrl) await expect(row.getByRole('button', { name: 'Test' })).toBeDisabled()

  await row.getByRole('checkbox', { name: 'On' }).uncheck()
  await expect(row).toContainText('Off')
  await expect.poll(async () => (await settings()).notifications.find((n) => n.id === made.id)?.enabled).toBe(false)

  await row.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit Backup finished' })
  await edit.getByLabel('Message').fill('Done.')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect.poll(async () => (await settings()).notifications.find((n) => n.id === made.id)?.urls).toEqual(['json://e2e.invalid/hook'])

  await row.getByRole('button', { name: /Delete the Backup finished/ }).click()
  await row.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row).toHaveCount(0)
  expect((await settings()).notifications.some((n) => n.id === made.id)).toBe(false)

  // The Apprise address saves on its own, and goes back afterwards.
  await page.getByLabel('Apprise API address').fill('http://apprise.invalid:8000/notify')
  await page.getByLabel('Apprise API address').blur()
  await expect.poll(async () => (await settings()).appriseApiUrl).toBe('http://apprise.invalid:8000/notify')
  await api('/api/notifications', { method: 'PATCH', body: { appriseApiUrl: before.appriseApiUrl, maxFailedAttempts: before.maxFailedAttempts, maxNotificationQueue: before.maxNotificationQueue } })
})

test('set up outgoing mail and e-readers', async ({ page }) => {
  type Email = { host: string | null; port: number; secure: boolean; fromAddress: string | null; ereaderDevices: { name: string; email: string; availabilityOption: string; users?: string[] }[] }
  const email = async () => (await api<{ settings: Email }>('/api/emails/settings')).settings
  const before = await api<{ settings: Record<string, unknown> }>('/api/emails/settings')

  await page.goto('/admin/email')
  await page.getByLabel('Mail server').fill('smtp.e2e.invalid')
  await page.getByLabel('Port', { exact: true }).fill('587')
  await page.getByLabel(/Encrypted from the start/).uncheck()
  await page.getByLabel('Send from').fill('shelf@e2e.invalid')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  expect(await email()).toMatchObject({ host: 'smtp.e2e.invalid', port: 587, secure: false, fromAddress: 'shelf@e2e.invalid' })

  // Nothing answers there, so the test email fails and says so.
  await page.getByRole('button', { name: 'Send a test email' }).click()
  await expect(page.getByText(/The test email wasn’t sent/)).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Add e-reader' }).click()
  const add = page.getByRole('dialog', { name: 'Add e-reader' })
  await add.getByLabel('Name').fill('E2E Kindle')
  await add.getByLabel('Its email address').fill('e2e@kindle.invalid')
  await add.getByLabel('Who can send to it').selectOption('specificUsers')
  await add.getByRole('checkbox', { name: abs.username }).check()
  await add.getByRole('button', { name: 'Add e-reader' }).click()
  await expect(add).toBeHidden()
  const list = page.getByTestId('ereader-list')
  await expect(list).toContainText(`e2e@kindle.invalid · ${abs.username}`)
  const device = (await email()).ereaderDevices.find((d) => d.name === 'E2E Kindle')!
  expect(device.availabilityOption).toBe('specificUsers')
  expect(device.users).toHaveLength(1)

  const row = list.getByRole('listitem').filter({ hasText: 'E2E Kindle' })
  await row.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit E2E Kindle' })
  await edit.getByLabel('Who can send to it').selectOption('userOrUp')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(row).toContainText('Users and admins')
  await expect.poll(async () => (await email()).ereaderDevices.find((d) => d.name === 'E2E Kindle')?.availabilityOption).toBe('userOrUp')

  await row.getByRole('button', { name: 'Remove E2E Kindle' }).click()
  await row.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(row).toHaveCount(0)
  expect((await email()).ereaderDevices.some((d) => d.name === 'E2E Kindle')).toBe(false)

  const { ereaderDevices: _, id: __, ...restore } = before.settings
  await api('/api/emails/settings', { method: 'PATCH', body: restore })
})

test('set the sign-in message and set up OpenID', async ({ page }) => {
  type Auth = Record<string, unknown> & { authActiveAuthMethods: string[]; authLoginCustomMessage: string | null }
  const auth = () => api<Auth>('/api/auth-settings')
  const before = await auth()
  const restore = () => {
    const { authOpenIDSamplePermissions: _, ...rest } = before
    return api('/api/auth-settings', { method: 'PATCH', body: { ...rest, authLoginCustomMessage: before.authLoginCustomMessage ?? '' } })
  }
  try {
    await page.goto('/admin/authentication')
    await page.getByLabel(/Sign-in page message/).fill('Ask Matt for an account.')
    await page.getByLabel(/Sign-in page message/).blur()
    await expect.poll(async () => (await auth()).authLoginCustomMessage).toBe('Ask Matt for an account.')
    const status = await (await fetch(`${abs.url}/status`)).json()
    expect(status.authFormData.authLoginCustomMessage).toBe('Ask Matt for an account.')

    // Turning OpenID on needs the provider's details.
    await page.getByLabel('Issuer').fill('http://127.0.0.1:9')
    await page.getByLabel('Client ID').fill('')
    await page.getByRole('button', { name: 'Save and turn on' }).click()
    await expect(page.getByRole('status')).toContainText('To turn OpenID on, fill in the')
    // Nothing answers at that issuer (a closed port, so it fails at once).
    await page.getByRole('button', { name: 'Fill in from issuer' }).click()
    await expect(page.getByRole('status')).toContainText('Couldn’t read the provider’s settings')

    for (const [label, value] of [
      ['Authorize URL', 'https://sso.e2e.invalid/authorize'],
      ['Token URL', 'https://sso.e2e.invalid/token'],
      ['User info URL', 'https://sso.e2e.invalid/userinfo'],
      ['JWKS URL', 'https://sso.e2e.invalid/jwks'],
      ['Client ID', 'shelf-e2e'],
      ['Client secret', 'not-a-real-secret']
    ]) await page.getByLabel(label, { exact: true }).fill(value)
    const alg = page.getByLabel('Signing algorithm')
    if ((await alg.evaluate((e) => e.tagName)) === 'SELECT') await alg.selectOption({ index: 0 })
    else await alg.fill('RS256')
    await expect(page.getByText(/\/auth\/openid\/callback$/)).toBeVisible()
    await page.getByRole('button', { name: 'Save and turn on' }).click()
    await expect(page.getByRole('status')).toContainText('OpenID sign-in is on')
    await expect(page.getByTestId('openid-state')).toHaveText('On')
    expect((await auth()).authActiveAuthMethods.sort()).toEqual(['local', 'openid'])
    expect((await auth()).authOpenIDClientID).toBe('shelf-e2e')

    await page.getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByTestId('openid-state')).toHaveText('Off')
    expect((await auth()).authActiveAuthMethods).toEqual(['local'])
  } finally {
    await restore()
  }
})

test('saving the sign-in message keeps OpenID details being typed', async ({ page }) => {
  type Auth = { authLoginCustomMessage: string | null }
  const before = await api<Auth>('/api/auth-settings')
  // Hold back the answer to the save until the issuer has been typed.
  let release = () => {}
  const typed = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/auth-settings', async (route) => {
    const response = await route.fetch()
    if (route.request().method() === 'PATCH') await typed
    await route.fulfill({ response })
  })
  try {
    await page.goto('/admin/authentication')
    const message = page.getByLabel(/Sign-in page message/)
    await message.fill('Ask Matt, please.')
    await message.blur()
    await page.getByLabel('Issuer').fill('https://sso.e2e.invalid')
    release()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Issuer')).toHaveValue('https://sso.e2e.invalid')
    await expect(message).toHaveValue('Ask Matt, please.')
  } finally {
    release()
    await api('/api/auth-settings', { method: 'PATCH', body: { authLoginCustomMessage: before.authLoginCustomMessage ?? '' } })
  }
})

test('see open RSS feeds and close one', async ({ page }) => {
  type Feed = { id: string; slug: string }
  const feeds = async () => (await api<{ feeds: Feed[] }>('/api/feeds')).feeds
  for (const f of (await feeds()).filter((f) => f.slug === 'e2e-feed')) await api(`/api/feeds/${f.id}/close`, { method: 'POST' })
  const book = await itemByTitle('A Standalone Tale')
  await api(`/api/feeds/item/${book.id}/open`, { method: 'POST', body: { serverAddress: abs.url, slug: 'e2e-feed' } })

  await page.goto('/admin/feeds')
  const row = page.getByTestId('feed-list').getByRole('listitem').filter({ hasText: 'A Standalone Tale' })
  await expect(row).toContainText('/feed/e2e-feed')
  await expect(row).toContainText('Book or podcast')
  await row.getByRole('button', { name: 'Close', exact: true }).click()
  await row.getByRole('button', { name: 'Close feed' }).click()
  await expect(row).toHaveCount(0)
  expect((await feeds()).some((f) => f.slug === 'e2e-feed')).toBe(false)
})

test('rename and delete a tag, and add a metadata provider', async ({ page }) => {
  type Item = { id: string; media: { tags: string[]; metadata: { genres: string[] } } }
  const book = await itemByTitle('A Standalone Tale')
  const tagsOf = async () => (await api<Item>(`/api/items/${book.id}`)).media.tags
  const before = await tagsOf()
  type Provider = { id: string; name: string }
  const providers = async () => (await api<{ providers: Provider[] }>('/api/custom-metadata-providers')).providers
  for (const p of (await providers()).filter((p) => p.name === 'E2E metadata')) await api(`/api/custom-metadata-providers/${p.id}`, { method: 'DELETE' })
  await api(`/api/items/${book.id}/media`, { method: 'PATCH', body: { tags: [...before.filter((t) => !t.startsWith('e2e')), 'e2e tag'] } })
  try {
    await page.goto('/admin/metadata')
    const tags = page.getByTestId('tag-list')
    await page.getByLabel('Filter tags').fill('e2e')
    const row = tags.getByRole('listitem').filter({ hasText: 'e2e tag' })
    await row.getByRole('button', { name: 'Rename' }).click()
    await page.getByLabel('New name for e2e tag').fill('e2e tag renamed')
    await page.getByRole('button', { name: 'Rename', exact: true }).first().click()
    await expect(page.getByRole('status')).toContainText('Renamed “e2e tag” to “e2e tag renamed” on 1 item.')
    expect(await tagsOf()).toContain('e2e tag renamed')

    const renamed = tags.getByRole('listitem').filter({ hasText: 'e2e tag renamed' })
    await renamed.getByRole('button', { name: 'Delete' }).click()
    await renamed.getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByRole('status')).toContainText('Removed “e2e tag renamed” from 1 item.')
    expect((await tagsOf()).some((t) => t.startsWith('e2e'))).toBe(false)

    await page.getByRole('button', { name: 'Add provider' }).click()
    const form = page.getByRole('form', { name: 'New provider' })
    await form.getByLabel('Name').fill('E2E metadata')
    await form.getByLabel('URL').fill('not a url')
    await form.getByRole('button', { name: 'Add provider' }).click()
    await expect(page.getByRole('alert')).toContainText('isn’t a valid URL')
    await form.getByLabel('URL').fill('https://metadata.e2e.invalid')
    await form.getByRole('button', { name: 'Add provider' }).click()
    const provider = page.getByTestId('provider-list').getByRole('listitem').filter({ hasText: 'E2E metadata' })
    await expect(provider).toContainText('https://metadata.e2e.invalid')
    expect((await providers()).some((p) => p.name === 'E2E metadata')).toBe(true)
    await provider.getByRole('button', { name: 'Delete' }).click()
    await provider.getByRole('button', { name: 'Delete provider' }).click()
    await expect(provider).toHaveCount(0)
    expect((await providers()).some((p) => p.name === 'E2E metadata')).toBe(false)
  } finally {
    await api(`/api/items/${book.id}/media`, { method: 'PATCH', body: { tags: before } })
  }
})

test('see server, library and yearly stats', async ({ page }) => {
  const server = await api<{ total: { numItems: number } }>('/api/stats/server')
  await page.goto('/admin/stats')
  await expect(page.getByTestId('server-stats').getByRole('row', { name: /Total/ })).toContainText(server.total.numItems.toLocaleString())
  await expect(page.getByTestId('library-stats')).toContainText('Items')
  await expect(page.getByText('Longest')).toBeVisible()
  await page.getByRole('combobox', { name: 'Library' }).selectOption({ label: 'Podcasts' })
  await expect(page.getByTestId('library-stats')).not.toContainText('Authors')
  await expect(page.getByTestId('year-stats')).toContainText('Listened')
  await page.getByRole('combobox', { name: 'Year' }).selectOption(String(new Date().getFullYear() - 1))
  await expect(page.getByText(`books added, in ${new Date().getFullYear() - 1}`)).toBeVisible()
})

test('the review page says it needs Talevault Server', async ({ page }) => {
  await page.goto('/admin/review')
  await expect(page.getByText('Review needs Talevault Server')).toBeVisible()
})
