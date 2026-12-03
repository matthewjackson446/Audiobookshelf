# Shelf

A modern web client for a self-hosted [Audiobookshelf](https://github.com/advplyr/audiobookshelf) server,
built with Vue 3, Vite, TypeScript and Tailwind CSS 4. It replaces the server's built-in web UI (Nuxt 2 / Vue 2)
and talks to the unchanged official server through its API. See [PROPOSAL.md](PROPOSAL.md) for why.

## What works
- Sign in with a local Audiobookshelf account. The token refreshes automatically.
- **Home:** the library's personalised shelves (Continue listening, Recently added, Recent series, Newest authors, …).
  On phones they scroll sideways.
- **Browse:** books (sorting and infinite scroll), series in reading order (with a Continue/Start button), authors
  (books grouped by series), collections, playlists, and search.
  - Filter a library by progress, genre, narrator or tag. The filter is kept in the address, so it survives a reload.
- **Book page:** chapters, bookmarks, description, series and author links, and marking it finished or not finished.
- **Collections and playlists:** "Add to…" on a book or episode ticks it into existing collections and playlists or
  starts a new one. On a collection or playlist page, Edit renames it, sets a description, reorders and removes
  entries, or deletes it. A collection can be copied into a playlist.
  - Collections are shared by everyone using the library. Changing one needs the account's "update" permission and
    deleting one needs "delete". Playlists are your own. The server deletes a playlist when its last entry is removed.
- **Ebooks:** a reader for EPUB (pages, contents list, text size) and PDF (page by page, zoom). The position is
  saved to the server as the official apps save it, so you can carry on in either. Books that are only an ebook show
  Read instead of Play. Other formats (MOBI, AZW3, comics) can be downloaded from the book page.
- **Podcasts:** per-episode progress, played/unplayed (synced with the server), an episode filter (unplayed, in
  progress, played) and a Latest episodes page across all your podcasts.
- **Offline downloads:** download a book, episode or EPUB/PDF ebook to this device and play or read it with no
  connection. Progress and reading positions made offline are saved and uploaded when you reconnect, unless the
  server already has something newer.
- **Up next:** queue books and episodes, reorder them in the full player, and play a collection or playlist in order.
  When a book in a series finishes, the next one can be offered, played automatically, or ignored.
- **You:** listening stats (today, last 7 days, all time, a 14-day chart and recent sessions), and settings for skip
  lengths, playback speed, queue autoplay and the series behaviour. Settings are saved per device.
- **Player:** direct play and HLS, chapter-aware scrubber, previous/next chapter, ±10/30 s skips, speed.
  - Volume and mute for the app itself (scroll over the slider to adjust, M to mute), remembered per device. Not
    shown on iPhone and iPad, where only the hardware buttons set the volume.
  - Sleep timer: minutes or end of chapter. It fades out and only counts down while playing.
  - Bookmarks are stored on the server, so the official apps see them too.
  - Media keys and the Windows media overlay via the Media Session API. Keyboard: Space, ←, →, M.
- **Phones:** bottom tab bar, compact player bar, and a full-screen player with chapters and bookmarks.
- **Installable app (PWA):** install from Edge/Chrome on Windows, or "Add to Home Screen" on a phone. The app shell
  and covers are cached.
- **Live updates** over socket.io: progress from other devices and apps shows straight away. When nothing is playing,
  the last unfinished book is offered for one-tap resume.
- Progress syncs back like the official client: after 20 s of listening, then every 10 s, and on pause or close.

Not yet: OpenID sign-in and admin/settings pages (use the official UI for those).

Note: the server caches each library's genre, narrator and tag lists for up to 30 minutes, so a metadata edit can
take that long to appear in the filter menu.

## Develop

```sh
npm install
cp .env.example .env.local   # set ABS_SERVER to your server, e.g. http://192.168.1.10:13378
npm run dev                  # http://localhost:5173
```

The dev server proxies the Audiobookshelf paths (`/api`, `/login`, `/auth`, `/public`, `/hls`, …) to
`ABS_SERVER`, so the app and server share one origin. This app's own sign-in page is at `/signin`,
because `/login` belongs to the server.

`npm run build` type-checks and builds to `dist/` (with the service worker). `npm run preview` serves that build,
with the same proxy, to test the installed-app behaviour. The `Build` workflow runs the same checks, plus a Docker
build, on every push and pull request.

### End-to-end tests

```sh
npm run e2e:server   # starts a disposable Audiobookshelf in Docker (container shelf-e2e-abs, port 13378)
npm run test:e2e     # builds the app, serves it with vite preview and runs the Playwright tests
bash e2e/start-abs.sh stop
```

The server gets a root user with a random password, a book library and a podcast library generated from
sine-tone audio, an EPUB and a PDF (`e2e/make-ebooks.mjs`), plus sample genres, narrators, a collection and a
playlist (`e2e/setup-abs.mjs`). Its details are
written to `e2e/.abs.json`, which is gitignored. The tests cover sign-in, home shelves, series order, filters,
collections and playlists (viewing, creating, reordering, renaming, removing and deleting), playback with progress
saved on the server, the queue, podcast played/unplayed, stats and settings, the EPUB and PDF readers, and offline
downloads (a book played offline and an EPUB read offline, each synced on reconnect). The `e2e` job in the `Build`
workflow runs them on every push and pull request.

If every test fails at sign-in after several runs in a row, the server's login rate limit has been hit:
`docker restart shelf-e2e-abs` clears it.

App icons are generated from `public/icon.svg` with `npx pwa-assets-generator`.

## Run next to your server (Docker)

```sh
cp docker-compose.example.yml docker-compose.yml   # set ABS_UPSTREAM
docker compose up -d --build
```

nginx serves the app and forwards server paths to `ABS_UPSTREAM`. Your existing Audiobookshelf container
and the official UI stay as they are.

## Deploy to Tower (Unraid)

```sh
deploy/unraid/deploy.sh   # from the repo root in Git Bash; deploys the committed HEAD
```

The script sends the commit over SSH (`root@tower`, key `~/.ssh/unraid_claude`) to
`/mnt/user/appdata/shelf-source/<sha>`. It then builds and starts the `shelf` container from
`/mnt/user/appdata/shelf/docker-compose.yml` on port 13380, next to the official `audiobookshelf` container
(192.168.1.201). Tower needs no GitHub access. The three newest source snapshots are kept.

Public access is through Nginx Proxy Manager: `shelf.mattjackson.me` → `http://192.168.1.9:13380`,
with Websockets Support on.

## Windows app

`desktop/` is a small [Tauri](https://tauri.app) app: one window showing your deployed Shelf, plus what a browser tab
can't do.
- **Tray icon:** play/pause, skip back/forward, the mini player, launch at login, change server, and quit. Left-click
  shows or hides the window.
- **Closing the window hides it to the tray** and playback carries on. Use Quit in the tray menu to exit.
- **Mini player:** a small borderless always-on-top player in the bottom-right corner, with the cover, scrubber,
  controls and volume. Drag it anywhere; it comes back to the same spot. The expand button returns to the full window
  (at its old size and place), and × hides it to the tray while playback carries on. It stays a mini player when the
  page reloads, e.g. after a deploy.
- **Launch at login:** starts hidden in the tray.
- Media keys and the Windows media overlay work as they do in Edge (WebView2 reports playback to Windows).

The first run asks for your Shelf address (e.g. `https://shelf.mattjackson.me`). It is saved in
`%APPDATA%\me.mattjackson.shelf\settings.json`, and "Change server…" in the tray asks again. The UI is loaded from
that address, so web app changes arrive with each deploy to Tower and the app only needs reinstalling when
`desktop/` changes. The page can call only the app's player commands (mini player, tray tooltip), not change the
server.

Build the installer (needs Rust and the Visual Studio C++ build tools; WebView2 is part of Windows 11):

```sh
cd desktop
npm install
npm run build   # → src-tauri/target/release/bundle/nsis/Shelf_<version>_x64-setup.exe
npm run dev     # run without installing
```

The `Desktop` workflow builds the same installer on Windows when `desktop/` changes (or when run by hand) and
attaches it to the run. It isn't code-signed, so Windows SmartScreen asks for confirmation the first time
("More info" → "Run anyway").

## Keeping up with upstream
`.github/workflows/upstream-watch.yml` runs daily and opens an issue (label `upstream`) for each new release
of `advplyr/audiobookshelf` and `advplyr/audiobookshelf-app`. Each issue is a prompt to check the release notes
for API changes. The official client in `advplyr/audiobookshelf/client` is the reference for how each endpoint
is used.

## Licence
GPL-3.0-or-later. Audiobookshelf is GPL-3.0, and parts of this client's behaviour (playback sessions, sync
timing) follow the official client.
