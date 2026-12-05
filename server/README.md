# Shelf Server

An Audiobookshelf-compatible server written in TypeScript: same API as the official server (v2.38.0), so Shelf and
the official apps work against it, with a better scanner, metadata, admin and operations on top.
Every route the official server serves is now served: signing in (passwords, API keys and OpenID Connect),
browsing, playback (direct play, HLS transcoding, progress, bookmarks, offline sessions, listening stats), writes
and admin, the scanner and folder watcher, podcasts, metadata providers and matching, RSS feeds, shares, backups,
notifications, email to e-readers, M4B encoding and metadata embedding, and server logs. It can start from an
empty library or from the official server's database. Next come the improvements and an admin UI in Shelf. See [PLAN.md](PLAN.md) for the plan and milestones, and
[docs/api-parity.md](docs/api-parity.md) for which routes are done and where it deliberately differs.

```sh
cd server
npm install
npm run dev     # http://localhost:3333, data in server/.dev
npm test
npm run test:contract   # compares responses with the official server from ../e2e/start-abs.sh
```

## Moving from the official server

Stop the official server (or copy its database), then import it:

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
