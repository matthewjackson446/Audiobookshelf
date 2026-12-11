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

test('finishing a book offers the next in the series, even one finished before, to play or download', async ({ page }) => {
  // Listening to a series again: the next book is still marked finished from the first time.
  const first = await itemByTitle('The First Lantern')
  const second = await itemByTitle('The Second Lantern')
  await resetProgress(first.id)
  await resetProgress(second.id)
  await api(`/api/me/progress/${second.id}`, { method: 'PATCH', body: { isFinished: true } })
  try {
    await page.goto(`/item/${first.id}`)
    await page.locator('main').getByRole('button', { name: /^(Play|Resume)/ }).click()
    await expect(page.getByRole('button', { name: 'Pause' }).first()).toBeVisible()
    // Skip forward (30 s a press) to the last seconds of the two-minute book.
    await page.waitForTimeout(1500) // let the audio load, so the skips aren't lost
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(300)
    }
    const upNext = page.locator('footer div').filter({ hasText: 'Up next in the series:' }).first()
    await expect(upNext).toContainText('The Second Lantern', { timeout: 30_000 })
    // It can be downloaded from there, to play offline.
    await upNext.getByRole('button', { name: /^Download for offline/ }).click()
    await expect(upNext.getByRole('button', { name: /^Downloaded/ })).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await progressOf(first.id))?.isFinished, { timeout: 15_000 }).toBe(true)
  } finally {
    await resetProgress(first.id)
    await resetProgress(second.id)
  }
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

test('volume and mute: applied to the audio and remembered on this device', async ({ page }) => {
  // The player's <audio> isn't in the page, so keep a handle on it as it's created.
  await page.addInitScript(() => {
    const Original = window.Audio
    const created: HTMLAudioElement[] = ((window as unknown as { __audios: HTMLAudioElement[] }).__audios = [])
    window.Audio = function (src?: string) {
      const a = new Original(src)
      created.push(a)
      return a
    } as unknown as typeof Audio
  })
  const audio = () => page.evaluate(() => {
    const a = (window as unknown as { __audios: HTMLAudioElement[] }).__audios.filter((x) => x.currentSrc).at(-1)
    return a ? { volume: Math.round(a.volume * 100), muted: a.muted } : null
  })

  const book = await itemByTitle('Quiet Rivers')
  await page.goto(`/item/${book.id}`)
  await page.locator('main').getByRole('button', { name: /^(Play|Resume|Continue|Listen again)/ }).click()
  await expect(page.getByRole('button', { name: 'Pause' }).first()).toBeVisible()

  await page.getByRole('slider', { name: 'Volume' }).fill('40')
  await expect.poll(audio).toEqual({ volume: 40, muted: false })

  await page.locator('main h1').click() // focus away from the slider
  await page.keyboard.press('m')
  await expect.poll(audio).toEqual({ volume: 40, muted: true })
  await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveValue('0')

  // Remembered after a reload, and unmuting returns to the same level.
  await page.reload()
  await page.locator('main').getByRole('button', { name: /^(Play|Resume|Continue|Listen again)/ }).click()
  await expect.poll(audio).toEqual({ volume: 40, muted: true })
  await page.getByRole('button', { name: 'Unmute' }).click()
  await expect.poll(audio).toEqual({ volume: 40, muted: false })
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveValue('40')
  await page.getByRole('button', { name: 'Pause' }).first().click()
})
