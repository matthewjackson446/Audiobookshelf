// Canned metadata providers for the metadata contract test, run inside the official server's container (port
// 8098, its HTTPS_PROXY: see e2e/start-abs.sh) and beside our server (HTTPS_PROXY for the test process).
// - As a proxy: requests with a full URL as the path (axios 0.27 sends https lookups to an http proxy that way)
//   get answers for Audible, Audnexus, Google Books, Open Library, iTunes, FantLab and AudiobookCovers.
// - Directly: /custom/search is a custom metadata provider (it wants "Authorization: Bearer shelf-test"), and
//   /img/<file> serves the images in the folder. Image URLs in answers start with the image base given.
//   node providerServer.cjs <port> <folder> <imageBase>
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

function fixtures(img) {
  const books = [
    {
      asin: 'B0LANTERN1',
      title: 'The First Lantern',
      subtitle: 'A Lantern Cycle Novel',
      authors: [{ asin: 'B0AUTHJANE', name: 'Jane Writer' }],
      narrators: [{ name: 'Nora Reader' }, { name: 'Ned Voice' }],
      publisherName: 'Lamp House',
      summary: '<p>The <b>first</b> lantern is lit.</p><script>x()</script>',
      releaseDate: '2019-03-05T00:00:00.000Z',
      image: `${img}/img/cover.jpg`,
      genres: [
        { asin: '1', name: 'Fantasy', type: 'genre' },
        { asin: '2', name: 'Epic', type: 'tag' },
        { asin: '3', name: 'Epic', type: 'tag' }
      ],
      seriesPrimary: { asin: 'S1', name: 'The Lantern Cycle', position: 'Book 1' },
      language: 'english',
      runtimeLengthMin: 1,
      formatType: 'unabridged',
      isbn: '9781111111111',
      region: 'us',
      rating: '4.5',
      isAdult: false
    },
    {
      asin: 'B0LANTERN2',
      title: 'The Second Lantern',
      authors: [{ asin: 'B0AUTHJANE', name: 'Jane Writer' }],
      narrators: [{ name: 'Nora Reader' }],
      publisherName: 'Lamp House',
      summary: 'The second lantern.',
      releaseDate: '2020-07-01T00:00:00.000Z',
      image: `${img}/img/alt.png`,
      genres: [{ asin: '1', name: 'Fantasy', type: 'genre' }],
      seriesPrimary: { asin: 'S1', name: 'The Lantern Cycle', position: '2, Dramatized Adaptation' },
      seriesSecondary: { asin: 'S2', name: 'Lamp Tales', position: '.5' },
      language: 'english',
      runtimeLengthMin: 14,
      formatType: 'abridged',
      region: 'us',
      isAdult: true
    },
    {
      asin: 'B0LANTERN3',
      title: 'The Second Lantern',
      subtitle: 'Full Cast',
      authors: [{ name: 'Jane Writer' }, { name: 'Cast Member' }],
      publisherName: 'Echo',
      releaseDate: '2021-01-01T00:00:00.000Z',
      runtimeLengthMin: 1,
      region: 'us'
    }
  ]
  const chapters = {
    asin: 'B0LANTERN1',
    brandIntroDurationMs: 2000,
    brandOutroDurationMs: 3000,
    chapters: [
      { lengthMs: 20000, startOffsetMs: 0, startOffsetSec: 0, title: 'Opening Credits' },
      { lengthMs: 20000, startOffsetMs: 20000, startOffsetSec: 20, title: 'Chapter 1' }
    ],
    isAccurate: true,
    region: 'us',
    runtimeLengthMs: 40000,
    runtimeLengthSec: 40
  }
  const authors = [
    { asin: 'B0AUTHJANE', name: 'Jane Writer', description: 'Jane writes about lanterns.', image: `${img}/img/author.jpg`, region: 'us', genres: [] },
    { asin: 'B0AUTHSAMA', name: 'Sam Author', description: 'Sam writes rivers.', image: `${img}/img/author.png`, region: 'us' }
  ]
  const google = [
    {
      id: 'gb-rivers',
      volumeInfo: {
        title: 'Quiet Rivers',
        subtitle: 'A Novel',
        authors: ['Sam Author'],
        publisher: 'River Press',
        publishedDate: '2015-04-01',
        description: 'Rivers, <i>quietly</i>.',
        industryIdentifiers: [
          { type: 'ISBN_10', identifier: '1234567890' },
          { type: 'ISBN_13', identifier: '9781234567897' }
        ],
        categories: ['Fiction', 'Nature']
      }
    },
    {
      id: 'gb-lantern',
      volumeInfo: {
        title: 'The First Lantern',
        authors: ['Jane Writer'],
        description: 'Google lantern.',
        imageLinks: { smallThumbnail: `${img}/img/small.jpg`, thumbnail: `${img}/img/cover.jpg` }
      }
    }
  ]
  const openLibrary = {
    docs: [
      { key: '/works/OL1W', title: 'Quiet Rivers', author_name: ['Sam Author'], first_publish_year: 2015, cover_edition_key: 'OL1M' },
      { key: '/works/OL2W', title: 'Quiet Rivers Revisited', author_name: ['Sam Author'], cover_edition_key: null },
      { key: '/works/OL3W', title: 'Something Else Entirely', author_name: ['Nobody'] }
    ],
    works: {
      OL1W: { covers: [101, -1], description: { value: 'Open river.' }, first_publish_date: '2015' },
      OL2W: { description: 'Again.', first_publish_date: '2016-05-05' },
      OL3W: {}
    }
  }
  const itunesBooks = [
    {
      collectionId: 555,
      artistId: 77,
      collectionName: 'The First Lantern (Unabridged)',
      artistName: 'Jane Writer, PhD & Ned Voice',
      description: 'An iTunes lantern.',
      releaseDate: '2019-03-05T08:00:00Z',
      primaryGenreName: 'Sci-Fi & Fantasy',
      artworkUrl100: `${img}/img/100x100bb.jpg`,
      artworkUrl60: `${img}/img/60x60bb.jpg`
    }
  ]
  const itunesPodcasts = [
    {
      collectionId: 1234567,
      artistId: 99,
      collectionName: 'Matched Show',
      artistName: 'Show Host',
      description: 'A <b>matched</b> show.',
      releaseDate: '2021-02-03T08:00:00Z',
      genres: ['Technology', 'Podcasts'],
      artworkUrl600: `${img}/img/cover.jpg`,
      trackCount: 3,
      feedUrl: 'http://example.com/matched.xml',
      collectionViewUrl: 'https://podcasts.example.com/matched',
      trackExplicitness: 'notExplicit'
    }
  ]
  const custom = [
    {
      title: 'Quiet Rivers',
      subtitle: 'Custom Edition',
      author: ['Sam Author', 'River Guide'],
      narrator: 'Custom Voice',
      publisher: 7,
      publishedYear: 2018,
      description: '<p>Custom <em>rivers</em></p><img src=x onerror=y>',
      cover: `${img}/img/alt.png`,
      isbn: 9780000000001,
      asin: 'B0CUSTOM01',
      genres: 'Nature, Fiction, Nature',
      tags: ['calm', ' water ', ''],
      series: [{ series: 'River Books', sequence: 3 }, { series: 'Bad' + '', sequence: { x: 1 } }, { nope: true }],
      language: 'en',
      duration: '62',
      unknown: 'dropped'
    }
  ]
  return { img, books, chapters, authors, google, openLibrary, itunesBooks, itunesPodcasts, custom }
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
const has = (hay, needle) => String(hay || '').toLowerCase().includes(String(needle || '').toLowerCase())

function provider(url, f, res) {
  const q = url.searchParams
  const host = url.hostname
  const p = url.pathname.replace(/^\/+/, '/')
  if (/^api\.audible\./.test(host) && p === '/1.0/catalog/products') {
    const products = f.books.filter((b) => has(b.title, q.get('title')) && (!q.get('author') || b.authors.some((a) => has(a.name, q.get('author')))))
    return json(res, 200, { products: products.map((b) => ({ asin: b.asin })), total_results: products.length })
  }
  if (host === 'api.audnex.us') {
    let m
    if ((m = /^\/books\/([^/]+)\/chapters$/.exec(p))) return m[1] === f.chapters.asin ? json(res, 200, f.chapters) : json(res, 404, { statusCode: 404, error: 'Not Found' })
    if ((m = /^\/books\/([^/]+)$/.exec(p))) {
      const b = f.books.find((x) => x.asin === m[1])
      return b ? json(res, 200, b) : json(res, 404, { statusCode: 404, error: 'Not Found' })
    }
    if (p === '/authors') return json(res, 200, f.authors.filter((a) => has(a.name, q.get('name')) || has(q.get('name'), a.name)).map((a) => ({ asin: a.asin, name: a.name })))
    if ((m = /^\/authors\/([^/]+)$/.exec(p))) {
      const a = f.authors.find((x) => x.asin === m[1])
      return a ? json(res, 200, a) : json(res, 404, { statusCode: 404, error: 'Not Found' })
    }
  }
  if (host === 'www.googleapis.com' && p === '/books/v1/volumes') {
    const query = q.get('q') || ''
    const title = /intitle:(.*?)(?:\+inauthor:|\s+inauthor:|$)/.exec(query)?.[1] ?? ''
    const items = f.google.filter((g) => has(g.volumeInfo.title, title.trim()))
    return json(res, 200, items.length ? { kind: 'books#volumes', totalItems: items.length, items } : { kind: 'books#volumes', totalItems: 0 })
  }
  if (host === 'openlibrary.org') {
    if (p === '/search.json') return json(res, 200, { numFound: 3, docs: f.openLibrary.docs })
    const m = /^\/works\/([^/]+)\.json$/.exec(p)
    if (m && f.openLibrary.works[m[1]]) return json(res, 200, f.openLibrary.works[m[1]])
    return json(res, 404, { error: 'notfound' })
  }
  if (host === 'itunes.apple.com' && p === '/search') {
    const list = q.get('entity') === 'podcast' ? f.itunesPodcasts : f.itunesBooks
    const term = (q.get('term') || '').toLowerCase()
    const results = list.filter((r) => term.split(/\s+/).some((w) => w && has(r.collectionName, w)))
    return json(res, 200, { resultCount: results.length, results })
  }
  if (host === 'api.fantlab.ru') return json(res, 200, [])
  if (host === 'api.audiobookcovers.com' && p === '/cover/bytext/') {
    const found = ['lantern', 'rivers'].some((w) => has(q.get('q'), w))
    return json(res, 200, found ? [{ id: 'c1', versions: { png: { original: `${f.img}/img/alt.png` } } }] : [])
  }
  json(res, 404, { error: 'no fixture', url: url.href })
}

function createProviderServer(folder, imageBase) {
  const f = fixtures(imageBase)
  return http.createServer((req, res) => {
    const raw = req.url || '/'
    if (/^https?:\/\//.test(raw)) {
      return provider(new URL(raw), f, res)
    }
    const url = new URL(raw, 'http://local')
    if (url.pathname === '/custom/search') {
      if (req.headers.authorization !== 'Bearer shelf-test') return json(res, 401, { error: 'Unauthorized' })
      const query = url.searchParams.get('query') || ''
      if (query === 'malformed') return json(res, 200, { results: [] })
      return json(res, 200, { matches: f.custom.filter((m) => has(m.title, query) || has(query, m.title)), echo: Object.fromEntries(url.searchParams) })
    }
    const file = path.join(folder, path.basename(url.pathname))
    if (url.pathname.startsWith('/img/') && fs.existsSync(file)) {
      res.writeHead(200, { 'content-type': file.endsWith('.png') ? 'image/png' : 'image/jpeg', 'content-length': fs.statSync(file).size })
      return fs.createReadStream(file).pipe(res)
    }
    res.writeHead(404)
    res.end()
  })
}
module.exports = { createProviderServer }

if (require.main === module) {
  const [port, folder, imageBase] = process.argv.slice(2)
  createProviderServer(folder, imageBase).listen(Number(port), '127.0.0.1')
}
