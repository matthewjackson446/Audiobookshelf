// Serves podcast feeds for the podcast contract test, both inside the official server's container (as
// http://feeds.shelf.test:8099, see e2e/start-abs.sh) and beside our server. Feeds come from feeds.json in the
// served folder, read on each request, with URLs built from the request's Host so each server sees its own.
//   node feedServer.cjs <port> <folder>
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function rss(feed, base) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
<channel>
  <title>${esc(feed.title)}</title>
  <link>https://example.com/${esc(feed.slug)}</link>
  <itunes:author>${esc(feed.author)}</itunes:author>
  <description>${esc(feed.description)}</description>
  <language>en-gb</language>
  <itunes:explicit>false</itunes:explicit>
  <itunes:type>episodic</itunes:type>
  <itunes:image href="${base}/cover.jpg"/>
  <itunes:category text="Technology"><itunes:category text="Software"/></itunes:category>
${feed.episodes
  .map(
    (e) => `  <item>
    <title>${esc(e.title)}</title>
    <itunes:subtitle>${esc(e.subtitle || '')}</itunes:subtitle>
    <description>${esc(e.description || '')}</description>
    <pubDate>${esc(e.date)}</pubDate>
    <guid isPermaLink="false">${esc(e.guid)}</guid>
    ${e.season ? `<itunes:season>${esc(e.season)}</itunes:season>` : ''}
    <itunes:episode>${esc(e.episode)}</itunes:episode>
    <itunes:episodeType>${esc(e.type || 'full')}</itunes:episodeType>
    <itunes:duration>00:00:04</itunes:duration>
    <enclosure url="${base}/${esc(e.file)}" length="${e.length || 1000}" type="audio/mpeg"/>
  </item>`
  )
  .join('\n')}
</channel>
</rss>`
}

function createFeedServer(folder) {
  return http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0]
    const base = `http://${req.headers.host}`
    const feeds = JSON.parse(fs.readFileSync(path.join(folder, 'feeds.json'), 'utf8'))
    const slug = /^\/(\w+)\.xml$/.exec(url)?.[1]
    if (slug && feeds[slug]) {
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' })
      return res.end(rss({ ...feeds[slug], slug }, base))
    }
    const file = path.join(folder, path.basename(url))
    if (url !== '/' && fs.existsSync(file) && !file.endsWith('.json')) {
      res.writeHead(200, { 'content-type': file.endsWith('.jpg') ? 'image/jpeg' : 'audio/mpeg', 'content-length': fs.statSync(file).size })
      return fs.createReadStream(file).pipe(res)
    }
    res.writeHead(404)
    res.end()
  })
}
module.exports = { createFeedServer }

if (require.main === module) {
  const [port, folder] = process.argv.slice(2)
  createFeedServer(folder).listen(Number(port), '127.0.0.1')
}
