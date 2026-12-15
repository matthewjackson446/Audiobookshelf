# TaleVault

A modern web client, server and apps for your own audiobooks and podcasts.

The web client (Vue 3, Vite, TypeScript and Tailwind CSS 4) works with a self-hosted
[Audiobookshelf](https://github.com/advplyr/audiobookshelf) server. It replaces the server's built-in web UI
(Nuxt 2 / Vue 2) and talks to the unchanged official server through its API. See [PROPOSAL.md](PROPOSAL.md) for why.
[server/](server/README.md) is TaleVault Server, a compatible server that can run in its place.

TaleVault is an independent project. It isn't affiliated with or endorsed by the Audiobookshelf project.

> TaleVault was called **Shelf** up to v0.5.4. Some internal names still say `shelf` on purpose, so existing installs
> keep their data: the `SHELF_*` deploy settings, the default container and data folder, `shelf.sqlite`, the browser's
> stored settings and the Windows app's internal ID.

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
cp .env.example .env.local   # set ABS_SERVER to your Audiobookshelf server, e.g. http://192.168.1.10:13378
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

Each release publishes an image for amd64 and arm64:

```sh
docker run -d --name talevault -p 13380:80 -e ABS_UPSTREAM=http://192.168.1.10:13378 ghcr.io/<owner>/talevault:latest
```

`ABS_UPSTREAM` is your Audiobookshelf server as this container reaches it. nginx serves the app and forwards server
paths there; your existing Audiobookshelf container and the official UI stay as they are. Open
`http://<host>:13380`. For access from outside your network, put it behind your reverse proxy with websockets on.

To build the image from this repo instead:

```sh
cp docker-compose.example.yml docker-compose.yml   # set ABS_UPSTREAM
docker compose up -d --build
```

### Unraid app

`templates/talevault.xml` is the Unraid template for TaleVault Server, and `ca_profile.xml` describes this repository to
Unraid's Community Apps. The template installs `ghcr.io/<owner>/talevault-server:latest`, which each release publishes.
After changing either file, run Validate and Scan at [ca.unraid.net/submit](https://ca.unraid.net/submit).

### Deploy over SSH (Unraid or any Docker host)

`deploy/unraid/deploy.sh` sends the committed HEAD to a Docker host over SSH, builds it there and starts it. The
host needs no GitHub access.

```sh
cp deploy/unraid/deploy.env.example deploy/unraid/deploy.env   # SSH host, key, ABS_UPSTREAM, port (gitignored)
deploy/unraid/deploy.sh
```

The source goes to `$SHELF_APPDATA/shelf-source/<sha>` (the three newest are kept) and the container runs from
`$SHELF_APPDATA/shelf/docker-compose.yml`.

## Windows and Android apps

`native/` is a small [Tauri](https://tauri.app) app for Windows and Android: one window showing your own TaleVault,
plus what a browser can't do. The first run asks for your TaleVault address (the one you open in a browser). The UI is
loaded from there, so web app changes arrive when you update your TaleVault server, and the app itself rarely changes.
The page can call only the app's player and update commands. The You page shows the app's version, checks for
updates and changes the server.

**Windows**
- **Tray icon:** play/pause, skip back/forward, the mini player, launch at login, change server, and quit. Left-click
  shows or hides the window.
- **Closing the window hides it to the tray** and playback carries on. Use Quit in the tray menu to exit.
- **Mini player:** a small borderless always-on-top player in the bottom-right corner, with the cover, scrubber,
  controls and volume. Drag it anywhere; it comes back to the same spot. The expand button returns to the full window
  (at its old size and place), and × hides it to the tray while playback carries on. It stays a mini player when the
  page reloads, e.g. after a deploy.
- **Launch at login:** starts hidden in the tray.
- Media keys and the Windows media overlay work as they do in Edge (WebView2 reports playback to Windows).

**Android**
- **Background playback** with a media notification and lock-screen controls (play/pause, skip, seek), from a
  foreground media service. Android's WebView doesn't support the Media Session API, so a plain wrapper would lose
  these. Swiping TaleVault away from recent apps stops playback.
- The back button goes back in TaleVault. The page is kept clear of the status bar, navigation bar and keyboard.

**Updates:** release builds check this repository's latest release (`latest.json`) at start-up and every 6 hours,
and show a banner when there's a newer version. On Windows, Update downloads the installer, checks its signature and
restarts into the new version. On Android, Update downloads the APK and opens Android's installer. The first time,
Android asks you to allow installs from TaleVault. Android only accepts the update if it's signed with the same key as the
installed app. The feed is read without signing in, so the repository (or at least its releases) must be public.

**Upgrading from Shelf (v0.5.4 and earlier):** on Windows, the update removes Shelf and carries on with the same server,
sign-in and downloads. Android sees TaleVault as a new app, so it installs beside Shelf: enter your server address, sign in,
download any offline books again, then uninstall Shelf.

**Getting the apps:** the You page in the browser has a "TaleVault apps" section with download links to the latest
release (`Talevault-android.apk` and `Talevault-windows-installer.exe`, published under those names with every release).
The links point at the GitHub repository the web app was built for: release images set it automatically,
`deploy.sh` uses this checkout's `origin`, and other builds take `SHELF_RELEASES_REPO` (Docker build arg) or
`VITE_RELEASES_REPO` (`.env.local`). Without one, the section is hidden.

Neither app is code-signed by Microsoft or Google, so Windows SmartScreen ("More info" → "Run anyway") and Android
("Install unknown apps") ask for confirmation the first time.

Both apps open https:// and http:// servers. With http:// nothing is encrypted, so the setup page warns about it, and
listening offline doesn't work: browsers only let https pages open without a connection. An address typed without
either is taken as http:// on a home network (such as `192.168.1.10:13380` or `tower.local`) and https:// elsewhere.

### Build the apps

Windows needs Rust and the Visual Studio C++ build tools (WebView2 is part of Windows 11). Android also needs the
Android SDK, NDK and JDK 17 ([Tauri's prerequisites](https://tauri.app/start/prerequisites/)).

```sh
cd native
npm install
npm run build                       # Windows → src-tauri/target/release/bundle/nsis/TaleVault_<version>_x64-setup.exe
npm run dev                         # Windows, without installing
npx tauri android build --apk       # Android → src-tauri/gen/android/app/build/outputs/apk/universal/release/
npx tauri android dev               # Android, on a connected phone or emulator
```

Local builds don't update themselves (they have no update feed), and an Android build without a release key is
signed with the debug key. The `Apps` workflow builds both when `native/` changes.

**Google Play** doesn't allow apps to update themselves, so its build is separate: set `TALEVAULT_STORE=play` and build
an app bundle. It has no updater and doesn't ask for permission to install packages; everything else is the same.

```sh
TALEVAULT_STORE=play npx tauri android build --aab   # → …/app/build/outputs/bundle/universalRelease/
```

In PowerShell, run `$env:TALEVAULT_STORE = 'play'` first, and `Remove-Item Env:TALEVAULT_STORE` afterwards.

### Releases

Push a version tag and the `Release` workflow builds the Windows installer, the Android APK and the Docker images
(`talevault`, the web app, and `talevault-server`, the server with the web app), then publishes the apps as a GitHub
release with `latest.json`, the update feed:

```sh
git tag v1.2.0 && git push origin v1.2.0
```

The run also has the Google Play bundle attached, as the artifact `google-play`. It isn't part of the GitHub release:
download it from the run and upload it in the Play Console.

Set up signing once, before the first release. **Keep both keys safe: without them, installed apps can't be updated
and have to be reinstalled.**

1. Updater key (Windows): `npx tauri signer generate -w ~/.tauri/shelf.key`. Add the private key file's contents as
   the secret `TAURI_SIGNING_PRIVATE_KEY` and its password as `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Add the public
   key (`shelf.key.pub`) as the repository **variable** `TAURI_UPDATER_PUBKEY`.
2. Android key: `keytool -genkeypair -v -keystore shelf-release.jks -alias shelf -keyalg RSA -keysize 4096 -validity 36500`.
   Add it base64-encoded as the secret `ANDROID_KEYSTORE` (`base64 -w0 shelf-release.jks`), plus
   `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`shelf`) and `ANDROID_KEY_PASSWORD`.

Without these the workflow still publishes a release, but the apps in it don't update themselves.

## Keeping up with upstream
`.github/workflows/upstream-watch.yml` runs daily and opens an issue (label `upstream`) for each new release
of `advplyr/audiobookshelf` and `advplyr/audiobookshelf-app`. Each issue is a prompt to check the release notes
for API changes. The official client in `advplyr/audiobookshelf/client` is the reference for how each endpoint
is used.

## Licence
Copyright (C) 2026 matthewjackson446. GPL-3.0-or-later: see [LICENSE](LICENSE). Audiobookshelf is GPL-3.0. TaleVault Server
includes code copied and ported from it, credited at the top of each file, and parts of this client's behaviour (playback sessions, sync
timing) follow the official client.
