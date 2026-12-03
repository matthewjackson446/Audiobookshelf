// Initialises a fresh Audiobookshelf server for testing: root user, a book and a podcast library, scanned.
// Usage: node e2e/setup-abs.mjs http://localhost:13378   → writes e2e/.abs.json
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const url = process.argv[2] ?? 'http://localhost:13378'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(url + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`)
  return res.headers.get('content-type')?.includes('json') ? res.json() : res.text()
}

for (let i = 0; ; i++) {
  try {
    await api('/status')
    break
  } catch (e) {
    if (i > 60) throw e
    await sleep(1000)
  }
}

const password = randomBytes(9).toString('base64url')
await api('/init', { method: 'POST', body: { newRoot: { username: 'root', password } } })
const { user } = await api('/login', { method: 'POST', body: { username: 'root', password } })
const token = user.accessToken

const books = await api('/api/libraries', { method: 'POST', token, body: { name: 'Audiobooks', folders: [{ fullPath: '/audiobooks' }], mediaType: 'book' } })
const podcasts = await api('/api/libraries', { method: 'POST', token, body: { name: 'Podcasts', folders: [{ fullPath: '/podcasts' }], mediaType: 'podcast' } })
await api(`/api/libraries/${books.id}/scan`, { method: 'POST', token })
await api(`/api/libraries/${podcasts.id}/scan`, { method: 'POST', token })

for (let i = 0; ; i++) {
  const b = await api(`/api/libraries/${books.id}/items?limit=10`, { token })
  const p = await api(`/api/libraries/${podcasts.id}/items?limit=10`, { token })
  if (b.total >= 6 && p.total >= 1) break
  if (i > 60) throw new Error(`Scan incomplete: ${b.total} books, ${p.total} podcasts`)
  await sleep(1000)
}

// Sample data for filters, collections and playlists.
const bookItems = (await api(`/api/libraries/${books.id}/items?limit=10`, { token })).results
const byTitle = (t) => bookItems.find((i) => i.media.metadata.title === t)
const lantern1 = byTitle('The First Lantern')
const lantern2 = byTitle('The Second Lantern')
for (const item of [lantern1, lantern2]) {
  await api(`/api/items/${item.id}/media`, { method: 'PATCH', token, body: { metadata: { genres: ['Fantasy'], narrators: ['Nora Reader'] } } })
}
await api(`/api/items/${byTitle('Quiet Rivers').id}/media`, { method: 'PATCH', token, body: { metadata: { genres: ['Nature'] } } })
await api('/api/collections', { method: 'POST', token, body: { libraryId: books.id, name: 'Favourites', books: [lantern1.id, byTitle('Quiet Rivers').id] } })
const podcast = (await api(`/api/libraries/${podcasts.id}/items?limit=10`, { token })).results[0]
const episodes = (await api(`/api/items/${podcast.id}?expanded=1`, { token })).media.episodes
await api('/api/playlists', {
  method: 'POST',
  token,
  body: { libraryId: podcasts.id, name: 'Commute', items: episodes.slice(0, 2).map((e) => ({ libraryItemId: podcast.id, episodeId: e.id })) }
})

const out = { url, username: 'root', password, bookLibraryId: books.id, podcastLibraryId: podcasts.id }
writeFileSync(fileURLToPath(new URL('./.abs.json', import.meta.url)), JSON.stringify(out, null, 2))
console.log(`Audiobookshelf test server ready at ${url} (credentials in e2e/.abs.json)`)
