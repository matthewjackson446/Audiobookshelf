# API parity checklist

Every route the official server (v2.38.0) registers, generated from its routers. Tick a route when Shelf Server
serves it with the same request and response shape, and a test covers it. Routes marked (contract) are also
compared against a live official server by `npm run test:contract`.

## Deliberate differences
Where upstream's behaviour is undefined or plainly a bug, Shelf Server picks something predictable. Each is
allowed for in the contract tests, and listed here.

- **Order of tied rows.** Upstream sends rows that tie on the sort key (and every row of an unsorted list) in
  whatever order SQLite's query planner produces, which depends on table statistics and the SQLite version. We
  use insertion order, in the sort's direction, so pages don't reshuffle between requests. Search results have no
  order upstream either; ours are in insertion order.
- **`limit` missing on `/api/libraries/:id/series` and `/recent-episodes`.** Upstream returns no results
  (Sequelize turns `limit: 0` into `LIMIT 0`) while still reporting the total. We return every result, as the
  items list does.
- **Filter data is never stale.** Upstream caches `/filterdata` for 30 minutes, so new genres or narrators don't
  appear in the menus until then. We work it out on each request; `loadedAt` is always now.
- **Covers are resized with sharp, not ffmpeg.** The same sizes and formats, and the same cache file names under
  `metadata/cache/covers` and `metadata/cache/images`, but not byte-identical images.
- **RSS feeds and shares** (milestone 8): until then `include=rssfeed` gives `rssFeed: null`, and
  `include=share` adds nothing.
- **Progress values are numbers.** A non-numeric progress field (say `ebookProgress: 'x'`) is stored as null;
  upstream stores the raw string. A progress payload can only set progress fields, never `id`, `userId`,
  `mediaItemId` or `extraData`.
- **Order of `/api/me` `mediaProgress`.** Upstream's order depends on its in-memory user cache; ours is insertion
  order. The contract tests compare it as a set.
- **Open sessions survive restarts.** Upstream loses open sessions on shutdown and closes stale ones nightly; we
  save open sessions with listening time on shutdown and close stale ones hourly.
- **Session lists tie-break on rowid**, so admin session pages are stable when sort keys tie.
- **Transcoding runs ffmpeg directly**, not through fluent-ffmpeg, with upstream's arguments, segment length and
  playlist; segments come out byte-for-byte the same size.
- **Shares** (milestone 8): `/api/sessions/open` returns `shareSessions: []` until then.
- **Fixes from upstream after v2.38.0 are kept.** Some write routes were ported from upstream's code a day past
  the release, which has these fixes; v2.38.0 itself does not:
  - Author descriptions are sanitised like book descriptions (v2.38.0 stores `<script>` as sent).
  - Uploads never overwrite a file, never land inside another item's folder or outside the library folder, and
    are rolled back if they fail. A conflict is a 409 with `{ code, error }` (`UPLOAD_PATH_EXISTS`,
    `UPLOAD_LIBRARY_ITEM_EXISTS`, `UPLOAD_DUPLICATE_FILENAME`); adding files to an existing folder needs update
    permission, and `overwrite: true` needs update and delete. `POST /api/filesystem/pathexists` applies the
    same rules. v2.38.0 writes over whatever is there.
  - Adding a book to a collection twice at once can't fail on the unique pair; playlist batch adds only take
    items from the playlist's library; a series with no books the user can see is a 404.
- **The scanner** is upstream's own code where it can be (file objects, ffprobe parsing, OPF/NFO/EPUB/comic
  parsers, folder grouping, the watcher library, copied as `src/vendor/abs/scan`), and a port of its scanners on
  raw SQL. Where it differs:
  - **CBR comics are not read** (upstream uses node-unrar-js, a WebAssembly unrar); CBZ, CB7 and EPUB are.
  - **OPF files are parsed leniently.** Upstream's xml2js (sax, strict) gives up on malformed XML; ours reads what
    it can, with the same output for well-formed files.
  - **A new library's scan cron starts straight away**, and a deleted library's stops. Upstream starts it only
    on the next restart, and leaves a deleted library's running (it then finds no library).
  - **Filter data during a scan.** Upstream adds each new genre, narrator and so on to its cached `/filterdata`
    as it scans (unsorted, with counts left at 0); ours is always rebuilt (see above).
  - **`cancel_scan`**, `search_covers` and `cancel_cover_search` are the socket events in that we handle so far.
- **Metadata providers** are upstream's own (Audible, Audnexus, Google Books, Open Library, iTunes, FantLab,
  AudiobookCovers, custom providers, BookFinder, PodcastFinder), copied as `src/vendor/abs/metadata`. Their HTTP
  goes through a stand-in for axios 0.27 (`src/metadata/http.ts`), as upstream's does: no SSRF filter, and
  `https_proxy`/`no_proxy` honoured the same way. Where it differs:
  - **Custom metadata providers** came in with milestone 7, not 8, since matching needs them.
  - **The match review queue** (an improvement) is still to come; matching writes straight away, as upstream.
- **Embed-metadata queue** (milestone 7): `GET /api/tasks?include=queue` gives `embedMetadata: []` until then.
- **Podcasts** use upstream's own feed parser, episode matching (Fuse.js), OPML reader and writer and iTunes
  client, copied as `src/vendor/abs/podcast` (iTunes now under `metadata`), with feed HTTP going through our
  SSRF-guarded fetch. Where it differs:
  - **Episode downloads run ffmpeg directly**, not through fluent-ffmpeg, with upstream's arguments and tags.
  - **Auto-download schedules recover from an emptied cron.** Upstream leaves a schedule marked as running once
    every podcast on it has been removed, so a podcast later put back on that schedule is never checked again.
  - **Notifications for downloaded episodes** wait for notifications (milestone 8).
  - **`GET /api/search/podcast`** asks iTunes, so the contract tests compare only its validation, not results.
- **Item zips** are built by archiver with no compression, as upstream, so the same files in the same order; the
  bytes differ only in entry times.

## Outside /api
- [x] `POST /login` (contract)
- [x] `POST /logout`
- [x] `POST /auth/refresh`
- [ ] `GET /auth/openid`
- [ ] `GET /auth/openid/callback`
- [ ] `GET /auth/openid/mobile-redirect`
- [ ] `GET /auth/openid/config`
- [x] `POST /init`
- [x] `GET /status` (contract)
- [x] `GET /ping`
- [x] `GET /healthcheck`
- [x] `GET /hls/:stream/:file` (contract)
- [ ] `GET /feed/:slug`
- [ ] `GET /feed/:slug/cover*`
- [ ] `GET /feed/:slug/item/:episodeId/*`
- [ ] `GET /public/share/:slug`
- [ ] `GET /public/share/:slug/track/:index`
- [ ] `GET /public/share/:slug/cover`
- [ ] `GET /public/share/:slug/download`
- [ ] `PATCH /public/share/:slug/progress`
- [x] `GET /public/session/:id/track/:index` (contract)
- [x] socket.io in: `auth`, `ping`, `message_all_users` (plus `init`, `auth_failed`, `pong`, `user_online`, `user_offline` out)
- [x] socket.io in: `search_covers`, `cancel_cover_search` (contract)
- [ ] socket.io in: `cancel_scan`, `set_log_listener`, `remove_log_listener`; every other server event out

## /api/api-keys
- [x] `GET /api/api-keys`
- [x] `POST /api/api-keys`
- [x] `PATCH /api/api-keys/:id`
- [x] `DELETE /api/api-keys/:id`

## /api/auth-settings
- [ ] `GET /api/auth-settings`
- [ ] `PATCH /api/auth-settings`

## /api/authorize
- [x] `POST /api/authorize` (contract)

## /api/authors
- [x] `GET /api/authors/:id` (contract)
- [x] `PATCH /api/authors/:id` (contract)
- [x] `DELETE /api/authors/:id` (contract)
- [x] `POST /api/authors/:id/match` (contract)
- [x] `GET /api/authors/:id/image` (contract)
- [x] `POST /api/authors/:id/image` (contract)
- [x] `DELETE /api/authors/:id/image` (contract)

## /api/backups
- [ ] `GET /api/backups`
- [ ] `POST /api/backups`
- [ ] `DELETE /api/backups/:id`
- [ ] `GET /api/backups/:id/download`
- [ ] `GET /api/backups/:id/apply`
- [ ] `POST /api/backups/upload`
- [ ] `PATCH /api/backups/path`

## /api/cache
- [ ] `POST /api/cache/purge`
- [ ] `POST /api/cache/items/purge`

## /api/collections
- [x] `POST /api/collections` (contract)
- [x] `GET /api/collections` (contract)
- [x] `GET /api/collections/:id` (contract)
- [x] `PATCH /api/collections/:id` (contract)
- [x] `DELETE /api/collections/:id` (contract)
- [x] `POST /api/collections/:id/book` (contract)
- [x] `DELETE /api/collections/:id/book/:bookId` (contract)
- [x] `POST /api/collections/:id/batch/add` (contract)
- [x] `POST /api/collections/:id/batch/remove` (contract)

## /api/custom-metadata-providers
- [x] `GET /api/custom-metadata-providers` (contract)
- [x] `POST /api/custom-metadata-providers` (contract)
- [x] `DELETE /api/custom-metadata-providers/:id` (contract)

## /api/emails
- [ ] `GET /api/emails/settings`
- [ ] `PATCH /api/emails/settings`
- [ ] `POST /api/emails/test`
- [ ] `POST /api/emails/ereader-devices`
- [ ] `POST /api/emails/send-ebook-to-device`

## /api/feeds
- [ ] `GET /api/feeds`
- [ ] `POST /api/feeds/item/:itemId/open`
- [ ] `POST /api/feeds/collection/:collectionId/open`
- [ ] `POST /api/feeds/series/:seriesId/open`
- [ ] `POST /api/feeds/:id/close`

## /api/filesystem
- [x] `GET /api/filesystem` (contract)
- [x] `POST /api/filesystem/pathexists` (contract)

## /api/genres
- [x] `GET /api/genres` (contract)
- [x] `POST /api/genres/rename` (contract)
- [x] `DELETE /api/genres/:genre` (contract)

## /api/items
- [x] `POST /api/items/batch/delete` (contract)
- [x] `POST /api/items/batch/update` (contract)
- [x] `POST /api/items/batch/get` (contract)
- [x] `POST /api/items/batch/quickmatch` (contract)
- [x] `POST /api/items/batch/scan` (contract)
- [x] `GET /api/items/:id` (contract)
- [x] `DELETE /api/items/:id`
- [x] `GET /api/items/:id/download` (contract)
- [x] `PATCH /api/items/:id/media` (contract)
- [x] `GET /api/items/:id/cover` (contract)
- [x] `POST /api/items/:id/cover` (contract)
- [x] `PATCH /api/items/:id/cover` (contract)
- [x] `DELETE /api/items/:id/cover` (contract)
- [x] `POST /api/items/:id/match` (contract)
- [x] `POST /api/items/:id/play` (contract)
- [x] `POST /api/items/:id/play/:episodeId` (contract)
- [x] `PATCH /api/items/:id/tracks` (contract)
- [x] `POST /api/items/:id/scan` (contract)
- [x] `GET /api/items/:id/metadata-object` (contract)
- [x] `POST /api/items/:id/chapters` (contract)
- [x] `GET /api/items/:id/ffprobe/:fileid` (contract)
- [x] `GET /api/items/:id/file/:fileid` (contract)
- [x] `DELETE /api/items/:id/file/:fileid`
- [x] `GET /api/items/:id/file/:fileid/download` (contract)
- [x] `GET /api/items/:id/ebook/:fileid?` (contract)
- [x] `PATCH /api/items/:id/ebook/:fileid/status` (contract)

## /api/libraries
- [x] `POST /api/libraries` (contract)
- [x] `GET /api/libraries` (contract)
- [x] `GET /api/libraries/:id` (contract)
- [x] `PATCH /api/libraries/:id` (contract)
- [x] `DELETE /api/libraries/:id` (contract)
- [x] `GET /api/libraries/:id/items` (contract)
- [x] `DELETE /api/libraries/:id/issues` (contract)
- [x] `GET /api/libraries/:id/episode-downloads` (contract)
- [x] `GET /api/libraries/:id/series` (contract)
- [x] `GET /api/libraries/:id/series/:seriesId` (contract)
- [x] `GET /api/libraries/:id/collections` (contract)
- [x] `GET /api/libraries/:id/playlists` (contract)
- [x] `GET /api/libraries/:id/personalized` (contract)
- [x] `GET /api/libraries/:id/filterdata` (contract)
- [x] `GET /api/libraries/:id/search` (contract)
- [x] `GET /api/libraries/:id/stats` (contract)
- [x] `GET /api/libraries/:id/authors` (contract)
- [x] `GET /api/libraries/:id/narrators` (contract)
- [x] `PATCH /api/libraries/:id/narrators/:narratorId` (contract)
- [x] `DELETE /api/libraries/:id/narrators/:narratorId` (contract)
- [x] `GET /api/libraries/:id/matchall` (contract)
- [x] `POST /api/libraries/:id/scan` (contract)
- [x] `GET /api/libraries/:id/recent-episodes` (contract)
- [x] `GET /api/libraries/:id/opml` (contract)
- [x] `POST /api/libraries/order` (contract)
- [x] `POST /api/libraries/:id/remove-metadata` (contract)
- [x] `GET /api/libraries/:id/podcast-titles` (contract)
- [x] `GET /api/libraries/:id/download` (contract)

## /api/logger-data
- [ ] `GET /api/logger-data`

## /api/me
- [x] `GET /api/me`
- [x] `GET /api/me/sessions`
- [x] `DELETE /api/me/sessions/:id` (contract)
- [x] `GET /api/me/progress` (contract)
- [x] `GET /api/me/bookmarks` (contract)
- [x] `GET /api/me/bookmarks/:libraryItemId` (contract)
- [x] `GET /api/me/listening-sessions` (contract)
- [x] `GET /api/me/item/listening-sessions/:libraryItemId/:episodeId?` (contract)
- [x] `GET /api/me/listening-stats` (contract)
- [x] `GET /api/me/progress/:id/remove-from-continue-listening` (contract)
- [x] `GET /api/me/progress/:id/:episodeId?` (contract)
- [x] `PATCH /api/me/progress/batch/update` (contract)
- [x] `PATCH /api/me/progress/:libraryItemId/:episodeId?` (contract)
- [x] `DELETE /api/me/progress/:id` (contract)
- [x] `POST /api/me/item/:id/bookmark` (contract)
- [x] `PATCH /api/me/item/:id/bookmark` (contract)
- [x] `DELETE /api/me/item/:id/bookmark/:time` (contract)
- [x] `PATCH /api/me/password` (contract)
- [x] `GET /api/me/items-in-progress` (contract)
- [x] `GET /api/me/series/:id/remove-from-continue-listening` (contract)
- [x] `GET /api/me/series/:id/readd-to-continue-listening` (contract)
- [x] `GET /api/me/stats/year/:year` (contract)
- [ ] `POST /api/me/ereader-devices`

## /api/notificationdata
- [ ] `GET /api/notificationdata`

## /api/notifications
- [ ] `GET /api/notifications`
- [ ] `PATCH /api/notifications`
- [ ] `GET /api/notifications/test`
- [ ] `POST /api/notifications`
- [ ] `DELETE /api/notifications/:id`
- [ ] `PATCH /api/notifications/:id`
- [ ] `GET /api/notifications/:id/test`

## /api/playlists
- [x] `POST /api/playlists` (contract)
- [x] `GET /api/playlists` (contract)
- [x] `GET /api/playlists/:id` (contract)
- [x] `PATCH /api/playlists/:id` (contract)
- [x] `DELETE /api/playlists/:id` (contract)
- [x] `POST /api/playlists/:id/item` (contract)
- [x] `DELETE /api/playlists/:id/item/:libraryItemId/:episodeId?` (contract)
- [x] `POST /api/playlists/:id/batch/add` (contract)
- [x] `POST /api/playlists/:id/batch/remove` (contract)
- [x] `POST /api/playlists/collection/:collectionId` (contract)

## /api/podcasts
- [x] `POST /api/podcasts` (contract)
- [x] `POST /api/podcasts/feed` (contract)
- [x] `POST /api/podcasts/opml/parse` (contract)
- [x] `POST /api/podcasts/opml/create` (contract)
- [x] `GET /api/podcasts/:id/checknew` (contract)
- [x] `GET /api/podcasts/:id/downloads` (contract)
- [x] `GET /api/podcasts/:id/clear-queue` (contract)
- [x] `GET /api/podcasts/:id/search-episode` (contract)
- [x] `POST /api/podcasts/:id/download-episodes` (contract)
- [x] `POST /api/podcasts/:id/match-episodes` (contract)
- [x] `GET /api/podcasts/:id/episode/:episodeId` (contract)
- [x] `PATCH /api/podcasts/:id/episode/:episodeId` (contract)
- [x] `DELETE /api/podcasts/:id/episode/:episodeId` (contract)

## /api/search
- [x] `GET /api/search/covers` (contract)
- [x] `GET /api/search/books` (contract)
- [x] `GET /api/search/podcast` (contract)
- [x] `GET /api/search/authors` (contract)
- [x] `GET /api/search/chapters` (contract)
- [x] `GET /api/search/providers` (contract)

## /api/series
- [x] `GET /api/series/:id` (contract)
- [x] `PATCH /api/series/:id` (contract)

## /api/session
- [x] `POST /api/session/local` (contract)
- [x] `POST /api/session/local-all` (contract)
- [x] `GET /api/session/:id` (contract)
- [x] `POST /api/session/:id/sync` (contract)
- [x] `POST /api/session/:id/close` (contract)

## /api/sessions
- [x] `GET /api/sessions` (contract)
- [x] `DELETE /api/sessions/:id` (contract)
- [x] `GET /api/sessions/open` (contract)
- [x] `POST /api/sessions/batch/delete` (contract)

## /api/settings
- [x] `PATCH /api/settings` (contract)

## /api/share
- [ ] `POST /api/share/mediaitem`
- [ ] `DELETE /api/share/mediaitem/:id`

## /api/sorting-prefixes
- [x] `PATCH /api/sorting-prefixes` (contract)

## /api/stats
- [x] `GET /api/stats/year/:year` (contract)
- [x] `GET /api/stats/server` (contract)

## /api/tags
- [x] `GET /api/tags` (contract)
- [x] `POST /api/tags/rename` (contract)
- [x] `DELETE /api/tags/:tag` (contract)

## /api/tasks
- [x] `GET /api/tasks` (contract)

## /api/tools
- [ ] `POST /api/tools/item/:id/encode-m4b`
- [ ] `DELETE /api/tools/item/:id/encode-m4b`
- [ ] `POST /api/tools/item/:id/embed-metadata`
- [ ] `POST /api/tools/batch/embed-metadata`

## /api/upload
- [x] `POST /api/upload` (contract)

## /api/users
- [x] `POST /api/users` (contract)
- [x] `GET /api/users` (contract)
- [x] `GET /api/users/online`
- [x] `GET /api/users/:id` (contract)
- [x] `PATCH /api/users/:id` (contract)
- [x] `DELETE /api/users/:id` (contract)
- [x] `PATCH /api/users/:id/openid-unlink` (contract)
- [x] `GET /api/users/:id/listening-sessions` (contract)
- [x] `GET /api/users/:id/listening-stats` (contract)

## /api/validate-cron
- [x] `POST /api/validate-cron` (contract)

## /api/watcher
- [x] `POST /api/watcher/update`
