# Talevault Server

An Audiobookshelf-compatible server written in TypeScript: same API as the official server (v2.38.0), so Talevault and
the official apps work against it, with a better scanner, metadata, admin and operations on top.
Every route the official server serves is now served: signing in (passwords, API keys and OpenID Connect),
browsing, playback (direct play, HLS transcoding, progress, bookmarks, offline sessions, listening stats), writes
and admin, the scanner and folder watcher, podcasts, metadata providers and matching, RSS feeds, shares, backups,
notifications, email to e-readers, M4B encoding and metadata embedding, and server logs. It can start from an
empty library or from the official server's database. Next come the improvements and an admin UI in Talevault. See [PLAN.md](PLAN.md) for the plan and milestones, and
[docs/api-parity.md](docs/api-parity.md) for which routes are done and where it deliberately differs.

```sh
cd server
npm install
npm run dev     # http://localhost:3333, data in server/.dev
npm test
npm run test:contract   # compares responses with the official server from ../e2e/start-abs.sh
```

## Docker

Like the official image, one container serves the web app (Talevault) and the API on the same port. Releases publish it
as `ghcr.io/matthewjackson446/talevault-server`. To build it yourself, use the repo root, since it carries both:

```sh
docker build -f server/Dockerfile -t talevault-server .
docker run -p 13378:80 -v ./config:/config -v ./metadata:/metadata -v /path/to/audiobooks:/audiobooks talevault-server
```

Open the port in a browser: on a new server, Talevault asks for the root account first. Outside Docker the server
serves a built Talevault (`npm run build` in the repo root) from `SHELF_CLIENT_PATH`, or from `client/` next to `dist/`;
without one it serves only the API. The web app needs the server at `/`, so it isn't served under a
`ROUTER_BASE_PATH`.

## Moving from the official server

The simplest way is a backup: create one in the official server, then restore it in Talevault under Administration →
Backups. Mount your media at the same container paths, so the library folders still match.

Or stop the official server (or copy its database), then import it:

```sh
node dist/index.js import /path/to/config/absdatabase.sqlite -c /path/to/shelf/config
```

Users, passwords, progress, bookmarks, collections, playlists, sessions and settings all come across, and so does
the token secret: apps that were signed in to the official server stay signed in. Point `METADATA_PATH` at the
official server's metadata folder so covers and author images are found; resized copies are cached under
`metadata/cache`. The import refuses to overwrite a
database that already has users unless you add `--force`.

Configuration uses the official server's variables and flags: `PORT`, `HOST`, `CONFIG_PATH` (`-c`),
`METADATA_PATH` (`-m`), `ROUTER_BASE_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`, plus `LOG_LEVEL`. Its database is
`shelf.sqlite` in the config folder, so it never touches an official `absdatabase.sqlite` next to it.
