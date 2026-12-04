# Shelf Server

An Audiobookshelf-compatible server written in TypeScript: same API as the official server (v2.38.0), so Shelf and
the official apps work against it, with a better scanner, metadata, admin and operations on top.
Early days: see [PLAN.md](PLAN.md) for the plan and milestones, and [docs/api-parity.md](docs/api-parity.md) for
which routes are done.

```sh
cd server
npm install
npm run dev     # http://localhost:3333, data in server/.dev
npm test
```

Configuration uses the official server's variables and flags: `PORT`, `HOST`, `CONFIG_PATH` (`-c`),
`METADATA_PATH` (`-m`), `ROUTER_BASE_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`, plus `LOG_LEVEL`. Its database is
`shelf.sqlite` in the config folder, so it never touches an official `absdatabase.sqlite` next to it.
