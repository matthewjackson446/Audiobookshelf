# Proposal: an Audiobookshelf client for Windows (and mobile)

## Goal
A proper desktop client for an existing Audiobookshelf (ABS) server, nicer to use on a PC than the
browser web UI, and possibly also on phones. It should keep up with the official project as it changes.

## What the official project looks like (checked 2026-12-03)

| Repo | What it is | Stack | Licence | Latest |
|---|---|---|---|---|
| `advplyr/audiobookshelf` | Server and the built-in web client | Node.js server, Nuxt 2 / Vue 2 web client | GPL-3.0 | v2.38.0 (2026-11-17) |
| `advplyr/audiobookshelf-app` | Android/iOS app | Nuxt 2 + Capacitor 7, Tailwind, socket.io | GPL-3.0 | v0.14.2-beta (2026-09-27) |

Points that shape the design:
- **There is no official desktop app.** On Windows you only get the web UI in a browser tab.
- **Playback in the mobile app is native.** The app's Vue UI calls Capacitor plugins (an audio player, a downloader
  and a local database) written in Kotlin for Android and Swift for iOS. None of these exist for Windows, so a
  Windows build of that app needs those three pieces rewritten for desktop. That is the bulk of the work.
- **Both repos are GPL-3.0.** A fork or derivative must also be GPL-3.0 and publish its source. Fine for a
  personal or open project. It rules out a closed-source commercial app.
- **Nuxt 2 / Vue 2 is end-of-life.** Building on the upstream code means inheriting that.
- The server has a documented REST API and socket.io events (`api.audiobookshelf.org`). Every client, official
  or not, talks to it.

## Options

### A. Fork `audiobookshelf-app`, add a Windows target
Add Electron (via `@capacitor-community/electron`) to a fork, and write desktop versions of the player, downloader
and database plugins in TypeScript (HTML5 audio or mpv, the file system, SQLite).
- **Upstream sync:** a GitHub Action merges upstream tags into a branch and opens a PR. Conflicts only happen where
  we have changed upstream files.
- **Pros:** Android and iOS come for free. Most new upstream features arrive with a merge.
- **Cons:** a redesigned UI conflicts with every upstream UI change, so "a new face" and "easy sync" pull against
  each other. Stuck on Nuxt 2. Mobile-first layout on a big screen.

### B. Desktop shell around the server's own web client
A small Tauri or Electron app that opens your server's web UI and adds desktop features: tray icon, media keys,
Windows media overlay (SMTC), launch at login, remembered server, mini-player window.
- **Upstream sync:** nothing to sync. It always shows whatever version the server runs.
- **Pros:** very little work (days, not months). Never falls behind.
- **Cons:** the UI is still the web UI. No proper offline downloads. Fixes the "it's a browser tab" problem, not
  a "the UI is rubbish" problem.

### C. New client written against the ABS API
Our own app with our own UI, e.g. **Flutter** (one codebase for Windows, Android and iOS, with good native audio
via `just_audio`/`media_kit`) or Tauri + a modern web framework.
- **Upstream sync:** we follow the *API*, not the code. Watch server releases and changelogs for API changes. This
  is far less churn than following UI code.
- **Pros:** complete freedom on design. Built desktop-first. Modern stack. Licensing is ours to choose (no GPL code
  copied).
- **Cons:** the most up-front work. Every feature (library browse, playback, progress sync, downloads, podcasts,
  ebooks) is ours to build and maintain. Upstream UI features don't arrive automatically.

## Decision (2026-12-03)
**Option D, with Vue 3 + Vite + TypeScript.** The official server stays as it is. Milestone 1 is built (see README).

## Recommendation (before the decision)
- If the main complaint is **"it's a browser tab"** (no media keys, no tray, gets lost among tabs), start with
  **B**. It is a weekend-sized win.
- If the complaint is **the UI itself**, or you want offline downloads on the PC, go with **C (Flutter)**.
  Following a stable API is much easier than merging a Vue 2 codebase you've redesigned, and it covers mobile too.
- **A** only makes sense if you want the *official* mobile UI, unchanged, on Windows.

A reasonable path is **B now, C over time**. B is cheap and useful straight away, and C's API layer can borrow
from B's server login.

### D. Rebuild the server's web client on a modern stack (added after discussion)
The web UI is in `client/` in the server repo: Nuxt 2 / Vue 2, 229 `.vue` files, 42 pages, about 1.9 MB of
Vue/JS. Its only link to the server is the REST API plus socket.io, so it can be replaced on its own.
- **Build:** a new web client (e.g. Vue 3 + Vite + TypeScript, or SvelteKit) against the same API. Run it as its own
  container next to the official server, behind the same reverse proxy so it shares the server's origin.
- **Server:** leave the official server alone. It is about 3.2 MB of code (scanner, metadata providers, ffmpeg
  transcoding, podcasts, OIDC, database migrations), and upstream is already moving it to TypeScript. Rewriting it
  would mean porting every upstream fix by hand and owning your library database. Not worth it.
- **Upstream sync:** same as C. We follow the API, and the official client's source is a reference for how each
  endpoint is used.
- **Bonus:** a modern web client can be a PWA and later be wrapped with Tauri (Windows) or Capacitor (mobile).
  That brings back the original Windows/mobile goal with one codebase.

## Keeping up with upstream (any option)
- A scheduled GitHub Action watches `advplyr/audiobookshelf` (and `-app`) releases and opens an issue in this repo
  with the release notes, flagging API-related changes.
- A supported-server-version range is kept in code. The client checks `/status` / `/ping` on login and warns on
  untested versions.
- For A only: an `upstream` remote and an automated "merge upstream tag" PR.

## First milestone (once an option is picked)
Log in to your server → browse libraries → play a book with progress synced back → media keys and tray on Windows.
