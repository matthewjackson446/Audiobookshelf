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
- [ ] socket.io in: `cancel_scan`, `search_covers`, `cancel_cover_search`, `set_log_listener`, `remove_log_listener`; every other server event out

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
- [ ] `PATCH /api/authors/:id`
- [ ] `DELETE /api/authors/:id`
- [ ] `POST /api/authors/:id/match`
- [x] `GET /api/authors/:id/image` (contract)
- [ ] `POST /api/authors/:id/image`
- [ ] `DELETE /api/authors/:id/image`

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
- [ ] `POST /api/collections`
- [x] `GET /api/collections` (contract)
- [x] `GET /api/collections/:id` (contract)
- [ ] `PATCH /api/collections/:id`
- [ ] `DELETE /api/collections/:id`
- [ ] `POST /api/collections/:id/book`
- [ ] `DELETE /api/collections/:id/book/:bookId`
- [ ] `POST /api/collections/:id/batch/add`
- [ ] `POST /api/collections/:id/batch/remove`

## /api/custom-metadata-providers
- [ ] `GET /api/custom-metadata-providers`
- [ ] `POST /api/custom-metadata-providers`
- [ ] `DELETE /api/custom-metadata-providers/:id`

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
- [ ] `GET /api/filesystem`
- [ ] `POST /api/filesystem/pathexists`

## /api/genres
- [ ] `GET /api/genres`
- [ ] `POST /api/genres/rename`
- [ ] `DELETE /api/genres/:genre`

## /api/items
- [ ] `POST /api/items/batch/delete`
- [ ] `POST /api/items/batch/update`
- [ ] `POST /api/items/batch/get`
- [ ] `POST /api/items/batch/quickmatch`
- [ ] `POST /api/items/batch/scan`
- [x] `GET /api/items/:id` (contract)
- [ ] `DELETE /api/items/:id`
- [ ] `GET /api/items/:id/download`
- [ ] `PATCH /api/items/:id/media`
- [x] `GET /api/items/:id/cover` (contract)
- [ ] `POST /api/items/:id/cover`
- [ ] `PATCH /api/items/:id/cover`
- [ ] `DELETE /api/items/:id/cover`
- [ ] `POST /api/items/:id/match`
- [x] `POST /api/items/:id/play` (contract)
- [x] `POST /api/items/:id/play/:episodeId` (contract)
- [ ] `PATCH /api/items/:id/tracks`
- [ ] `POST /api/items/:id/scan`
- [ ] `GET /api/items/:id/metadata-object`
- [ ] `POST /api/items/:id/chapters`
- [ ] `GET /api/items/:id/ffprobe/:fileid`
- [x] `GET /api/items/:id/file/:fileid` (contract)
- [ ] `DELETE /api/items/:id/file/:fileid`
- [x] `GET /api/items/:id/file/:fileid/download` (contract)
- [x] `GET /api/items/:id/ebook/:fileid?` (contract)
- [ ] `PATCH /api/items/:id/ebook/:fileid/status`

## /api/libraries
- [ ] `POST /api/libraries`
- [x] `GET /api/libraries` (contract)
- [x] `GET /api/libraries/:id` (contract)
- [ ] `PATCH /api/libraries/:id`
- [ ] `DELETE /api/libraries/:id`
- [x] `GET /api/libraries/:id/items` (contract)
- [ ] `DELETE /api/libraries/:id/issues`
- [ ] `GET /api/libraries/:id/episode-downloads`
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
- [ ] `PATCH /api/libraries/:id/narrators/:narratorId`
- [ ] `DELETE /api/libraries/:id/narrators/:narratorId`
- [ ] `GET /api/libraries/:id/matchall`
- [ ] `POST /api/libraries/:id/scan`
- [x] `GET /api/libraries/:id/recent-episodes` (contract)
- [ ] `GET /api/libraries/:id/opml`
- [ ] `POST /api/libraries/order`
- [ ] `POST /api/libraries/:id/remove-metadata`
- [ ] `GET /api/libraries/:id/podcast-titles`
- [ ] `GET /api/libraries/:id/download`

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
- [ ] `PATCH /api/me/password`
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
- [ ] `POST /api/playlists`
- [x] `GET /api/playlists` (contract)
- [x] `GET /api/playlists/:id` (contract)
- [ ] `PATCH /api/playlists/:id`
- [ ] `DELETE /api/playlists/:id`
- [ ] `POST /api/playlists/:id/item`
- [ ] `DELETE /api/playlists/:id/item/:libraryItemId/:episodeId?`
- [ ] `POST /api/playlists/:id/batch/add`
- [ ] `POST /api/playlists/:id/batch/remove`
- [ ] `POST /api/playlists/collection/:collectionId`

## /api/podcasts
- [ ] `POST /api/podcasts`
- [ ] `POST /api/podcasts/feed`
- [ ] `POST /api/podcasts/opml/parse`
- [ ] `POST /api/podcasts/opml/create`
- [ ] `GET /api/podcasts/:id/checknew`
- [ ] `GET /api/podcasts/:id/downloads`
- [ ] `GET /api/podcasts/:id/clear-queue`
- [ ] `GET /api/podcasts/:id/search-episode`
- [ ] `POST /api/podcasts/:id/download-episodes`
- [ ] `POST /api/podcasts/:id/match-episodes`
- [ ] `GET /api/podcasts/:id/episode/:episodeId`
- [ ] `PATCH /api/podcasts/:id/episode/:episodeId`
- [ ] `DELETE /api/podcasts/:id/episode/:episodeId`

## /api/search
- [ ] `GET /api/search/covers`
- [ ] `GET /api/search/books`
- [ ] `GET /api/search/podcast`
- [ ] `GET /api/search/authors`
- [ ] `GET /api/search/chapters`
- [ ] `GET /api/search/providers`

## /api/series
- [x] `GET /api/series/:id` (contract)
- [ ] `PATCH /api/series/:id`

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
- [ ] `PATCH /api/settings`

## /api/share
- [ ] `POST /api/share/mediaitem`
- [ ] `DELETE /api/share/mediaitem/:id`

## /api/sorting-prefixes
- [ ] `PATCH /api/sorting-prefixes`

## /api/stats
- [ ] `GET /api/stats/year/:year`
- [ ] `GET /api/stats/server`

## /api/tags
- [ ] `GET /api/tags`
- [ ] `POST /api/tags/rename`
- [ ] `DELETE /api/tags/:tag`

## /api/tasks
- [ ] `GET /api/tasks`

## /api/tools
- [ ] `POST /api/tools/item/:id/encode-m4b`
- [ ] `DELETE /api/tools/item/:id/encode-m4b`
- [ ] `POST /api/tools/item/:id/embed-metadata`
- [ ] `POST /api/tools/batch/embed-metadata`

## /api/upload
- [ ] `POST /api/upload`

## /api/users
- [ ] `POST /api/users`
- [ ] `GET /api/users`
- [x] `GET /api/users/online`
- [ ] `GET /api/users/:id`
- [ ] `PATCH /api/users/:id`
- [ ] `DELETE /api/users/:id`
- [ ] `PATCH /api/users/:id/openid-unlink`
- [x] `GET /api/users/:id/listening-sessions` (contract)
- [x] `GET /api/users/:id/listening-stats` (contract)

## /api/validate-cron
- [ ] `POST /api/validate-cron`

## /api/watcher
- [ ] `POST /api/watcher/update`
