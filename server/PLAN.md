# TaleVault Server: plan

A replacement for the official Audiobookshelf server, written from scratch in TypeScript, that speaks the same
API. TaleVault, the official Android/iOS apps and third-party clients point at it without changes. It then improves
on the scanner, metadata, admin and operations.

This reverses the "leave the official server alone" decision in [../PROPOSAL.md](../PROPOSAL.md) (Option D). The
cost named there still applies: upstream fixes no longer arrive by themselves, and we own the library database.
The plan below is shaped to keep that cost down.

## Decisions (2026-12-04)

| Question | Decision |
|---|---|
| Compatibility | **Drop-in.** Same REST routes, request/response JSON, socket.io events and HLS paths as upstream v2.38.0. Improvements are additions (new fields, new routes under `/api/x/…`), never changes to existing shapes. |
| Existing data | **One-way import** from upstream's `absdatabase.sqlite`. Run both servers side by side on the same media until we trust it. |
| Schema | **Upstream's v2.38.0 schema is our starting point**, copied exactly (tables, indexes, triggers). Import is then a row copy, and upstream's queries port directly. Our improvements add tables and columns in later migrations; they never change upstream's. *(Decided in milestone 1, replacing "our own schema".)* |
| Stack | **Node 22 + TypeScript.** Fastify, socket.io 4, SQLite through `better-sqlite3` with plain SQL (Postgres later), ffmpeg/ffprobe for media, Vitest for tests. |
| Improvements first | Scanner, metadata, admin UI in TaleVault, ops and reliability. |
| Licence | GPL-3.0-or-later, as the rest of this repo. Upstream is GPL-3.0 too, so porting its logic is allowed; ported files say so in a header. |
| Where | `server/` in this repo, its own `package.json`, its own Docker image. Shares API types with the TaleVault client. |

## What upstream is (v2.38.0, read 2026-12-04)
- About 53,000 lines of server JavaScript (plus 40,000 lines of vendored libraries), Express + Sequelize + SQLite.
- **210 HTTP routes:** 202 under `/api` (libraries 28, items 26, me 23, podcasts 13, playlists 10, users 9,
  collections 9, …), plus login/OIDC, `/hls`, `/feed` (RSS), `/public/share`, `/status`, `/ping`, `/healthcheck`.
  The full list is the checklist in [docs/api-parity.md](docs/api-parity.md).
- **25 tables:** users, sessions, apiKeys, libraries, libraryFolders, libraryItems, books, podcasts,
  podcastEpisodes, authors, series, bookAuthors, bookSeries, mediaProgresses, playbackSessions, devices,
  collections, collectionBooks, playlists, playlistMediaItems, feeds, feedEpisodes, mediaItemShares,
  customMetadataProviders, settings.
- **Subsystems:** scanner (audio, OPF, NFO, `metadata.json`, folder structure), file watcher, 9 metadata
  providers, cover manager, playback sessions with direct play and HLS transcoding, podcast feeds, downloads and
  auto-download cron, RSS feeds out, backups, notifications (Apprise), email (send to e-reader), shares, OIDC,
  API keys, ab-merge (m4b), metadata embedding, tasks, logs, stats.

## How we keep compatibility honest
1. **Contract tests against the real thing.** The e2e Docker setup already runs a disposable upstream server
   (`e2e/start-abs.sh`). A recorder replays the same requests against upstream and against TaleVault Server and diffs
   the JSON (ignoring ids and timestamps). A route is only ticked in the parity checklist when its contract test
   passes.
2. **TaleVault's own e2e suite** runs against both servers in CI.
3. **Official Android app smoke test** on the emulator (see the Android build notes): sign in, browse, play, sync.
4. **Upstream watch.** The existing `upstream-watch.yml` workflow flags each upstream release. For the server we
   add: diff upstream's routers and models between tags and list route/field changes in the issue.

## Improvements (additions, not changes)
- **Scanner:** incremental scans driven by the watcher with a persistent file index (path, size, mtime, inode),
  so a rescan touches only what changed. Parallel ffprobe with a worker pool. Duplicate and mis-grouped book
  detection with a review queue in the admin UI. A dry-run "what would change" report.
- **Metadata:** provider chain with confidence scores (Audible/Audnexus, Hardcover, OpenLibrary, Google Books,
  iTunes for podcasts), chapter lookup by ASIN, best-cover picking by resolution, series order fixes, a match
  review queue instead of silent overwrites, and per-field locks.
- **Admin UI in TaleVault:** users and permissions, libraries and folders, scans and their logs, server settings,
  backups, notifications, API keys, the duplicate and match review queues. The old Nuxt UI is no longer needed.
- **Ops:** structured JSON logs, `/metrics` (Prometheus), real readiness/liveness checks, scheduled backups with
  retention and a tested restore, lower memory (no whole-library in-memory caches), graceful shutdown that saves
  open sessions, Postgres as an option once SQLite is solid.

## Milestones
Each milestone ends with its routes ticked in the checklist, contract tests passing, and something you can run.

0. **Skeleton.** Fastify app, config (env + CLI, same `CONFIG_PATH`/`METADATA_PATH`/`PORT` as upstream), JSON
   logging, SQLite with migrations, `/status`, `/ping`, `/healthcheck`, Dockerfile, CI job. *(done)*
1. **Import and sign in.** Upstream's schema for all 25 tables. `talevault-server import` copies an
   `absdatabase.sqlite` (users with their bcrypt hashes, the token secret so existing app sign-ins keep working,
   and every other table). `/init`, `/login`, `/logout`, `/auth/refresh` with refresh-token rotation and its grace
   period, access tokens, legacy tokens and API keys, `/api/authorize`, `/api/me`, `/api/api-keys`, login rate
   limiting, socket.io `auth`/`init`. Contract tests against a live official server. *(done; OpenID moves to 8)*
2. **Browse (read-only).** Libraries, items, the personalised shelves, filters/sorts/pagination (the hard part:
   upstream's `libraryItemsBookFilters` and friends), series, authors, narrators, genres, tags, search,
   collections and playlists (read), covers (with resizing and cache). TaleVault runs fully against it for browsing. *(done: 23 GET routes, 461 contract checks against the
   official server; deliberate differences are listed in the parity checklist)*
3. **Playback and progress.** `/api/items/:id/play`, sessions, direct play with range requests, HLS transcoding
   via ffmpeg, progress and bookmarks, session sync (including offline sessions from the apps), listening stats,
   live socket events. The official Android app works end to end. *(done: 39 routes, 8 playback contract groups
   against the official server, HLS checked segment by segment in Docker, and the official Android app (0.14.2-beta)
   run end to end: sign in, home shelves, streaming, seeking across tracks, bookmarks, closing, downloading,
   offline play synced on reconnect, and stats)*
4. **Writes.** Collections, playlists, item metadata edits, covers upload, mark finished, delete items, user
   admin, library admin, server settings, uploads. *(done: 65 routes, compared with the official server by 11
   contract groups that put back what they change; cover and author-image URLs are fetched through an SSRF
   guard; uploads keep upstream's post-release safety rules)*
5. **Scanner.** Folder scan for books and podcasts (audio tags, OPF, NFO, `metadata.json`, folder names), the
   watcher, and the incremental index. From here TaleVault Server can run without a prior upstream database.
   *(done: library, item and batch scans, the watcher (and `/api/watcher/update`), scan crons, tasks and their
   socket events, raw ffprobe. Upstream's parsers and file objects are vendored as-is; its scanners are ported to
   raw SQL. A contract test scans a corpus covering every metadata source and naming rule on both servers and
   compares items, authors, series, rescans, missing and new items, and forced rescans. Rescans are incremental
   the way upstream's are (unchanged folders and files are skipped by mtime and inode); the persistent file index
   and parallel ffprobe in the improvements above are still to come.)*
6. **Podcasts.** Feed parsing, episode downloads, auto-download cron, iTunes search, OPML.
   *(done: 17 routes, the download queue with its socket events and tasks, ffmpeg-tagged downloads with the
   untagged retry, episode checks with the failed-check limit, auto-download crons that follow schedule edits,
   `maxEpisodesToKeep`, quick match, and OPML import and export. Upstream's feed parser, Fuse.js matching, OPML
   and iTunes code are vendored. A contract test serves the same feeds to both servers (inside the official
   server's container, whitelisted past its SSRF filter) and compares feeds, created podcasts, downloaded and
   tagged episodes, new-episode checks, episode edits, matching, OPML import and export.)*
7. **Metadata providers and matching** with the review queue.
   *(done: 13 routes and the cover-search socket events: book, cover, author and chapter search, the provider
   list, custom metadata providers, item, batch and library-wide quick match, author match, and cover search during
   scans (`scannerFindCovers`). Upstream's providers are vendored, with a stand-in for axios that honours the same
   proxy settings. A contract test points both servers at canned providers (through that proxy) and compares
   searches, matches, authors and series after matching, match-all, cover search and author matching. The review
   queue, where matches wait for approval instead of writing straight away, is still to come.)*
8. **The rest of parity:** RSS feeds out, shares, backups, notifications, email to e-reader, OIDC, ab-merge,
   metadata embedding, tools, logs, cache.
   *(done: every route upstream registers is now served. RSS feeds use upstream's rss library; shares, backups
   (the same zip format both ways, restore without a restart), notifications through Apprise, email to e-readers
   through our own SMTP client, M4B encoding and metadata embedding with ffmpeg, daily logs with live socket
   listeners, cache purges, and OpenID Connect sign-in with our own client (no openid-client or passport). Contract
   tests compare feeds, shares, backups, notifications and email (against fake Apprise and SMTP servers in the
   official server's container), tools (probing the encoded files), and auth settings and the OpenID routes with the
   official server; whole OpenID sign-ins, web and mobile, run against a fake provider in the unit tests.)*
9. **Admin UI in TaleVault** (can start alongside 4 and grow with each milestone).
   *(started 2026-12-07: Administration in the TaleVault client, for admin and root accounts, designed in `Shelf.pen`
   (`Desktop · Admin · Users`, `· Edit User`, `· Libraries`, `Mobile · Admin · Users`). Done: users (create, edit,
   permissions, library access, disable, delete, who is online), libraries (create with a server folder picker,
   edit folders and settings, scan and full rescan with live results, reorder, delete) and server settings
   (scanner, storage, sorting, log level), backups (make, download, upload, restore, delete, schedule, how many to
   keep, folder), logs (today's log, live, filtered by level and text), listening sessions (playing now, with
   close; history by account, sorted, paged, with delete), API keys (make, shown once, on/off, delete),
   notifications (Apprise address, add and edit with template details, on/off, test, delete) and email (SMTP,
   test email, e-readers and who may send to them), authentication (sign-in page message; OpenID details filled in
   from the issuer, on and off, for the official apps, since TaleVault itself still signs in with passwords) and open
   RSS feeds (copy address, close), stats (server totals, a library in detail, a year in review) and metadata
   (rename, merge and delete tags and genres; custom metadata providers). `e2e/admin.spec.ts` runs them against the
   official server. The review queues are TaleVault Server's own (`/api/shelf/review/*`, kept in
   `metadata/shelf/review.json`, not the database): possible duplicates by title and author, ASIN or ISBN, folders
   whose files are tagged as several books, each dismissable or deletable; and matches found in the background,
   shown field by field, written only for the fields ticked. Against the official server the page says it needs
   TaleVault Server.)*
10. **Cut over** on Unraid: run against a copy of the real library for a few weeks, then switch.
    *(trial ran 2026-12-07 to 12-08 next to the official container on an imported copy of its data. Since 2026-12-08
    `deploy/unraid/server.sh` runs the committed server with the web app as the main `shelf` container on port 13380,
    starting empty (root setup, then restore a backup), with the library read-only while the official server still runs
    on it; `LIBRARY_MODE=rw` once it is gone.)*

Rough size: milestones 0–3 are what makes it usable day to day; 4–8 are most of the remaining code.

## Layout
```
server/
  src/
    index.ts          entry: config, db, http, socket
    config.ts         env + CLI
    app.ts            Fastify instance and route registration
    db/               migrations (upstream's schema), SQL functions, importer from upstream
    models/           row loading and the JSON every client reads
    queries/          filters, sorts, shelves, search (upstream's Sequelize queries as plain SQL)
    routes/           one file per upstream controller (auth, libraries, items, me, …)
    socket/           socket.io auth and events
    scanner/          scan, probe, watcher, file index
    playback/         playback sessions, progress, HLS via ffmpeg
    net/              outgoing downloads behind the SSRF guard
    covers.ts         cover upload, download and validation
    uploads.ts        upload destination rules
    providers/        metadata providers
    shared/           API types shared with the client
  test/               unit tests and contract tests
  docs/api-parity.md  route checklist
```
