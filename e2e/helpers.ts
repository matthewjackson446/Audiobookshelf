import { readFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'

export const abs = JSON.parse(readFileSync(new URL('./.abs.json', import.meta.url), 'utf8')) as {
  url: string
  username: string
  password: string
  bookLibraryId: string
  podcastLibraryId: string
}

let token: string | null = null

/** Calls the test server's API directly, as root, to check what the app saved. */
export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!token) {
    const res = await fetch(`${abs.url}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: abs.username, password: abs.password })
    })
    token = (await res.json()).user.accessToken
  }
  const res = await fetch(abs.url + path, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: init.body ? JSON.stringify(init.body) : undefined
  })
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status}`)
  return (res.headers.get('content-type')?.includes('json') ? res.json() : res.text()) as T
}

export async function itemByTitle(title: string, libraryId = abs.bookLibraryId) {
  const { results } = await api<{ results: { id: string; media: { metadata: { title: string } } }[] }>(`/api/libraries/${libraryId}/items?limit=50`)
  const item = results.find((i) => i.media.metadata.title === title)
  if (!item) throw new Error(`No item "${title}"`)
  return item
}

/** Server-side progress for an item (or episode), or null. */
export async function progressOf(itemId: string, episodeId?: string) {
  try {
    return await api<{ currentTime: number; isFinished: boolean }>(`/api/me/progress/${itemId}${episodeId ? `/${episodeId}` : ''}`)
  } catch {
    return null
  }
}

export async function resetProgress(itemId: string, episodeId?: string) {
  const p = await api<{ mediaProgress: { id: string; libraryItemId: string; episodeId?: string }[] }>('/api/me')
  for (const m of p.mediaProgress.filter((m) => m.libraryItemId === itemId && (!episodeId || m.episodeId === episodeId))) {
    await api(`/api/me/progress/${m.id}`, { method: 'DELETE' })
  }
}

export async function signIn(page: Page) {
  await page.goto('/signin')
  await page.getByLabel('Username').fill(abs.username)
  await page.getByLabel('Password').fill(abs.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/$/)
}
