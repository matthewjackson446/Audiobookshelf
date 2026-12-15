# API parity checklist

Every route the official server (v2.38.0) registers, generated from its routers. Tick a route when Talevault Server
serves it with the same request and response shape, and a test covers it. Routes marked (contract) are also
compared against a live official server by `npm run test:contract`.

## Deliberate differences
Where upstream's behaviour is undefined or plainly a bug, Talevault Server picks something predictable. Each is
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
- **Progress values are numbers.** A non-numeric progress field (say `ebookProgress: 'x'`) is stored as null;
  upstream stores the raw string. A progress payload can only set progress fields, never `id`, `userId`,
  `mediaItemId` or `extraData`.
- **Order of `/api/me` `mediaProgress`.** Upstream's order depends on its in-memory user cache; ours is insertion
  order. The contract tests compare it as a set.
- **Open sessions survive restarts.** Upstream loses open sessions on shutdown and closes stale ones nightly; we
  save open sessions with listening time on shutdown and close stale ones hourly.
- **Continue Series shows the book after the one finished last.** Upstream shows the earliest unfinished book,
  so listening to a series again (every later book still finished from the first time) showed its last book, or
  nothing. We show the book after the most recently finished one, finished before or not; when nothing follows
  it, upstream's pick (a skipped book). `total` counts the series with a book to show.
- **RSS feeds without an author use the feed's title.** Upstream fills in `advplyr`, its developer's name.
- **Session lists tie-break on rowid**, so admin session pages are stable when sort keys tie.
- **Transcoding runs ffmpeg directly**, not through fluent-ffmpeg, with upstream's arguments, segment length and
  playlist; segments come out byte-for-byte the same size.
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
- **RSS feeds** use upstream's own rss and xml libraries (`src/vendor/abs/rss`), and the Feed and FeedEpisode models
  and RssFeedManager ported to raw SQL, quirks included: audiobook episode dates are local time labelled GMT, feed
  episodes come back in id order, a collection's `rssFeed` has no episodes, and a series that empties has its feed
  removed without a `rss_feed_closed` event. Where it differs:
  - **A feed with no cover points at `/Logo.png`**, which the official server serves from its web client; we serve
    no web client, so podcast apps show no artwork for those feeds.
- **Media item shares** are upstream's ShareManager: open shares and their playback sessions live in memory, expiry
  timers included, and the public page sets the same `share_session_id` cookie. Where it differs:
  - **Share track URLs carry no base path by default.** The official server's base path defaults to `/audiobookshelf`
    (set in its index.js, with unprefixed URLs rewritten), so its track URLs start `/audiobookshelf/public/share/`;
    ours has no base path unless `ROUTER_BASE_PATH` is set, and the URLs start `/public/share/`. Both resolve.
- **Podcasts** use upstream's own feed parser, episode matching (Fuse.js), OPML reader and writer and iTunes
  client, copied as `src/vendor/abs/podcast` (iTunes now under `metadata`), with feed HTTP going through our
  SSRF-guarded fetch. Where it differs:
  - **Episode downloads run ffmpeg directly**, not through fluent-ffmpeg, with upstream's arguments and tags.
  - **Auto-download schedules recover from an emptied cron.** Upstream leaves a schedule marked as running once
    every podcast on it has been removed, so a podcast later put back on that schedule is never checked again.
  - **`GET /api/search/podcast`** asks iTunes, so the contract tests compare only its validation, not results.
- **Backups** are upstream's BackupManager: the same zip (the database, `metadata-items`, `metadata-authors` and a
  `details` file), so a backup from either server restores on the other. The database goes in through SQLite's
  online backup instead of a file copy. Restoring imports the backup's database in place and reloads shares,
  notifications and crons without a restart.
- **Notifications** keep their settings in memory as upstream does (so a new notification's `type` stays `null`
  until a restart, as upstream's does), and post to Apprise with fetch.
- **Email to e-readers** uses our own SMTP client (`src/email/smtp.ts`: implicit TLS or STARTTLS, AUTH PLAIN or
  LOGIN, MIME with attachments) instead of nodemailer. The contract tests compare the messages both servers send to
  a fake SMTP server.
- **M4B encoding and metadata embedding** run ffmpeg directly with the arguments upstream's fluent-ffmpeg builds.
- **Logs** come from pino (Fastify's logger). Each line is also written to `metadata/logs/daily/YYYY-MM-DD.txt` in
  upstream's format, served by `/api/logger-data`, and sent to admin sockets that `set_log_listener`. Scanner logs
  (`metadata/logs/scans`) are not written.
- **OpenID Connect** uses our own client (`src/auth/oidc.ts`: PKCE, the code exchange with `client_secret_basic`,
  ID tokens checked against the provider's JWKS with node:crypto, userinfo) instead of openid-client and passport.
  The sign-in session is an in-memory store behind a `connect.sid` cookie, as express-session's. Where it differs:
  - **Turning OpenID on needs a complete configuration.** Upstream saves `openid` in `authActiveAuthMethods` even
    with settings missing, and drops it on restart; ours drops it straight away.
  - **A cleared group or permissions claim reads back as `''`.** Upstream keeps `null` until it restarts.
  - **Error redirects keep the base path** (`/audiobookshelf/login?error=…`). Upstream sends `/login?error=…` and
    relies on rewriting unprefixed URLs, which we don't do.
  - **No subfolder setting means no subfolder.** Upstream builds `undefined/auth/openid/callback` when
    `authOpenIDSubfolderForRedirectURLs` was never saved.
  - **`/auth/openid` is refused while OpenID is off** (500 `OpenID Connect is not enabled`). Upstream starts a
    sign-in that its callback then cannot finish.
  - **Rate limiting.** Upstream allows 40 requests per 10 minutes to `/login`, `/auth/refresh` and `/auth/openid*`
    from one address, counting successes too. Ours counts only failed `/login` attempts and doesn't limit the OpenID routes.
- **Item zips** are built by archiver with no compression, as upstream, so the same files in the same order; the
  bytes differ only in entry times.

## Outside /api
- [x] `POST /login` (contract)
- [x] `POST /logout`
- [x] `POST /auth/refresh`
- [x] `GET /auth/openid` (contract)
- [x] `GET /auth/openid/callback` (contract)
- [x] `GET /auth/openid/mobile-redirect` (contract)
- [x] `GET /auth/openid/config` (contract)
- [x] `POST /init`
- [x] `GET /status` (contract)
- [x] `GET /ping`
- [x] `GET /healthcheck`
- [x] `GET /hls/:stream/:file` (contract)
- [x] `GET /feed/:slug` (contract)
- [x] `GET /feed/:slug/cover*` (contract)
- [x] `GET /feed/:slug/item/:episodeId/*` (contract)
- [x] `GET /public/share/:slug` (contract)
- [x] `GET /public/share/:slug/track/:index` (contract)
- [x] `GET /public/share/:slug/cover` (contract)
- [x] `GET /public/share/:slug/download` (contract)
- [x] `PATCH /public/share/:slug/progress` (contract)
- [x] `GET /public/session/:id/track/:index` (contract)
- [x] socket.io in: `auth`, `ping`, `message_all_users` (plus `init`, `auth_failed`, `pong`, `user_online`, `user_offline` out)
- [x] socket.io in: `search_covers`, `cancel_cover_search` (contract)
- [x] socket.io in: `cancel_scan`, `set_log_listener`, `remove_log_listener` (plus `log` out)

## /api/api-keys
- [x] `GET /api/api-keys`
- [x] `POST /api/api-keys`
- [x] `PATCH /api/api-keys/:id`
- [x] `DELETE /api/api-keys/:id`

## /api/auth-settings
- [x] `GET /api/auth-settings` (contract)
- [x] `PATCH /api/auth-settings` (contract)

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
- [x] `GET /api/backups` (contract)
- [x] `POST /api/backups` (contract)
- [x] `DELETE /api/backups/:id` (contract)
- [x] `GET /api/backups/:id/download` (contract)
- [x] `GET /api/backups/:id/apply` (contract)
- [x] `POST /api/backups/upload` (contract)
- [x] `PATCH /api/backups/path` (contract)

## /api/cache
- [x] `POST /api/cache/purge` (contract)
- [x] `POST /api/cache/items/purge` (contract)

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
- [x] `GET /api/emails/settings` (contract)
- [x] `PATCH /api/emails/settings` (contract)
- [x] `POST /api/emails/test` (contract)
- [x] `POST /api/emails/ereader-devices` (contract)
- [x] `POST /api/emails/send-ebook-to-device` (contract)

## /api/feeds
- [x] `GET /api/feeds` (contract)
- [x] `POST /api/feeds/item/:itemId/open` (contract)
- [x] `POST /api/feeds/collection/:collectionId/open` (contract)
- [x] `POST /api/feeds/series/:seriesId/open` (contract)
- [x] `POST /api/feeds/:id/close` (contract)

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
- [x] `GET /api/logger-data`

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
- [x] `POST /api/me/ereader-devices` (contract)

## /api/notificationdata
- [x] `GET /api/notificationdata` (contract)

## /api/notifications
- [x] `GET /api/notifications` (contract)
- [x] `PATCH /api/notifications` (contract)
- [x] `GET /api/notifications/test` (contract)
- [x] `POST /api/notifications` (contract)
- [x] `DELETE /api/notifications/:id` (contract)
- [x] `PATCH /api/notifications/:id` (contract)
- [x] `GET /api/notifications/:id/test` (contract)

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
- [x] `POST /api/share/mediaitem` (contract)
- [x] `DELETE /api/share/mediaitem/:id` (contract)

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
- [x] `POST /api/tools/item/:id/encode-m4b` (contract)
- [x] `DELETE /api/tools/item/:id/encode-m4b` (contract)
- [x] `POST /api/tools/item/:id/embed-metadata` (contract)
- [x] `POST /api/tools/batch/embed-metadata` (contract)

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
