import { expect, test } from '@playwright/test'
import { api, itemByTitle, progressOf, resetProgress, signIn } from './helpers'

// A new server is usually opened at a plain http:// address, where browsers hold back some features. The other tests
// use localhost, which browsers treat as secure, so these use an address that isn't (it never leaves this machine).
test.use({
  baseURL: 'http://10.9.8.7:4173',
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP 10.9.8.7 localhost'] }
})

// One test with one sign-in: the server only allows so many in a row.
test('play, download and copy at an http address', async ({ page }) => {
  await signIn(page)
  expect(await page.evaluate(() => isSecureContext)).toBe(false)

  // Plays, and saves progress.
  const book = await itemByTitle('A Standalone Tale')
  await resetProgress(book.id)
  await page.goto(`/item/${book.id}`)
  await page.locator('main').getByRole('button', { name: /^(Play|Resume)/ }).click()
  const pause = page.getByRole('button', { name: 'Pause' }).first()
  await expect(pause).toBeVisible()
  await page.waitForTimeout(4000)
  await pause.click()
  await expect.poll(async () => (await progressOf(book.id))?.currentTime ?? 0, { timeout: 15_000 }).toBeGreaterThan(2)

  // Downloads need https: says why.
  const said = page.waitForEvent('dialog').then(async (d) => {
    await d.accept()
    return d.message()
  })
  await page.getByRole('button', { name: 'Download for offline' }).click()
  expect(await said).toContain('https://')
  await page.goto('/downloads')
  await expect(page.getByTestId('needs-https')).toBeVisible()

  // Copies an API key.
  await page.goto('/admin/api-keys')
  await page.getByRole('button', { name: 'New key' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API key' })
  await dialog.getByLabel('Name').fill('e2e http key')
  await dialog.getByRole('button', { name: 'Make key' }).click()
  const shown = page.getByRole('dialog', { name: 'Key made' })
  const key = (await shown.getByTestId('new-api-key').textContent())!.trim()
  try {
    await shown.getByRole('button', { name: /^Copy/ }).click()
    await expect(shown.getByText('Copied')).toBeVisible()
    await shown.getByRole('button', { name: 'Done' }).click()
    const search = page.getByPlaceholder(/Search/).first()
    await search.focus()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(search).toHaveValue(key)
  } finally {
    const { apiKeys } = await api<{ apiKeys: { id: string; name: string }[] }>('/api/api-keys')
    for (const k of apiKeys.filter((k) => k.name === 'e2e http key')) await api(`/api/api-keys/${k.id}`, { method: 'DELETE' })
  }
})
