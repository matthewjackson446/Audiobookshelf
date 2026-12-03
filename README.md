# Shelf

A modern web client for a self-hosted [Audiobookshelf](https://github.com/advplyr/audiobookshelf) server,
built with Vue 3, Vite, TypeScript and Tailwind CSS 4. It replaces the server's built-in web UI (Nuxt 2 / Vue 2)
and talks to the unchanged official server through its API. See [PROPOSAL.md](PROPOSAL.md) for why.

## What works
- Sign in with a local Audiobookshelf account. The token refreshes automatically.
- **Home:** the library's personalised shelves (Continue listening, Recently added, Recent series, Newest authors, …).
  On phones they scroll sideways.
- **Browse:** books (sorting and infinite scroll), series in reading order (with a Continue/Start button), authors
  (books grouped by series), and search.
- **Book page:** chapters, bookmarks, description, series and author links, and marking it finished or not finished.
- **Player:** direct play and HLS, chapter-aware scrubber, previous/next chapter, ±10/30 s skips, speed.
  - Sleep timer: minutes or end of chapter. It fades out and only counts down while playing.
  - Bookmarks are stored on the server, so the official apps see them too.
  - Media keys and the Windows media overlay via the Media Session API. Keyboard: Space, ←, →.
- **Phones:** bottom tab bar, compact player bar, and a full-screen player with chapters and bookmarks.
- **Installable app (PWA):** install from Edge/Chrome on Windows, or "Add to Home Screen" on a phone. The app shell
  and covers are cached.
- **Live updates** over socket.io: progress from other devices and apps shows straight away. When nothing is playing,
  the last unfinished book is offered for one-tap resume.
- Progress syncs back like the official client: after 20 s of listening, then every 10 s, and on pause or close.

Not yet: OpenID sign-in, collections and playlists, narrators, ebooks, offline downloads, and admin/settings pages
(use the official UI for those).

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

## Keeping up with upstream
`.github/workflows/upstream-watch.yml` runs daily and opens an issue (label `upstream`) for each new release
of `advplyr/audiobookshelf` and `advplyr/audiobookshelf-app`. Each issue is a prompt to check the release notes
for API changes. The official client in `advplyr/audiobookshelf/client` is the reference for how each endpoint
is used.

## Licence
GPL-3.0-or-later. Audiobookshelf is GPL-3.0, and parts of this client's behaviour (playback sessions, sync
timing) follow the official client.
