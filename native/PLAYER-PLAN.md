# TaleVault on Android as a full media player

The goal is for TaleVault's Android app to behave like Audible or Spotify in the hand, on the lock screen, with
headphones and in the car. Windows is unchanged unless a step says otherwise.

**Status (2026-12-09): finished.** Every step below is built and released: stage 1 in v0.3.2, the native player in
v0.4.0 and v0.4.1, the widget in v0.4.2, and Android Auto in v0.5.0, with the book title above the chapter in v0.5.1
(checked in a real car). The native player's rules have unit tests (see Testing). Still to try in the car: voice play
and covers in its lists.

## Where it stood at the start (v0.3.1)

- The audio plays in the WebView (`src/stores/player.ts`, an `<audio>` element).
- `PlaybackService.kt` copies the page's state into Android's media session, which drives the notification, the
  lock screen and headphone buttons. It sends the controls back to the page.
- Downloads are stored in the WebView's Cache Storage, in pieces (`src/stores/downloads.ts`), and are served
  to the `<audio>` element by the service worker.
- Progress is synced by the page (`player.sync`).
- Already there: skip lengths you can set, headphone next/previous mapped to skips, a sleep timer (minutes or end
  of chapter, with fade-out), speed, chapters, bookmarks, a queue, downloads, resuming after calls and notification
  sounds, and pausing when headphones disconnect (uncommitted).

**The limit:** the player only exists while the app's page does. When Android closes the app, nothing is left to
answer a headphone or car "play". For the same reason Android Auto can't start a book, because it can't open the
page. Three of the features below need the audio to play natively instead. That is why the plan has two stages.

## Stage 1: in the WebView player (release v0.3.2) — built and tested on the emulator, 2026-12-08

These are small, and each works with the player as it is.

1. **Headphones disconnect → pause.** Done.
2. **Rewind a little on resume.** After a pause, resume from slightly earlier, depending on how long playback was
   paused:

   | Paused for | Rewind |
   |---|---|
   | under 10 s | none |
   | under 5 min | 3 s |
   | under 1 h | 10 s |
   | longer | 30 s |

   Never before the start of the chapter. The pause time is saved, so this also works after the app was closed.
   There's a setting to turn it off. It goes in `player.ts`, so the web app and Windows get it too.
3. **Chapters on the lock screen and in the car.**
   - The media session's title becomes the chapter name, and the subtitle becomes the book and author.
   - The duration and position become the chapter's, so the lock-screen seek bar covers the current chapter.
     A seek is turned back into a book time.
   - The notification gets the same.
   - This uses the `media_state` fields in `native.ts`, `lib.rs`, `ShelfPlugin.kt` and `PlaybackService.kt`.
   - With no chapters, it stays as it is now.
4. **Shake to extend the sleep timer.**
   - While the timer is running and in its last minute or fading, a shake adds the timer's length again, or
     10 minutes for "end of chapter".
   - It uses the accelerometer (`SensorManager`) in `PlaybackService`, listening only while the timer is close
     to the end, which saves battery and works with the screen off. It calls `extendSleep()` on the page.
   - There's a setting to turn it off.
5. **Volume boost.**
   - A Web Audio gain stage on the `<audio>` element, set per book: off, +50% or +100%, with a limiter so it
     doesn't distort.
   - It works on all platforms.
   - Risk: background audio through Web Audio on Android needs checking on your phone with the screen off. If
     it's unreliable, this moves to stage 2.

## Stage 2: native playback on Android (release v0.4.0)

**Status:** released in v0.4.0. Tested on the emulator: play, pause, seek, speed, the sleep timer and
shake, chapters in the notification, progress sync, finishing a book, downloads into the app's storage, offline play
from them, moving an older download over, resuming from a headphone button with the app closed, and the page picking
up playback when it opens.

The audio moves into the Android service using Media3 (ExoPlayer and MediaSession), Google's own player library.
It's what most Android audiobook apps use, including the official Audiobookshelf app.

- **Player:** the page stays the screen you use. On Android, `player.ts` passes play, pause, seek, speed and the
  track URLs (with the sign-in token) to the native player, and shows the state it reports back. In the browser
  and on Windows it keeps using `<audio>`.
- **Sync:** the native player syncs progress to the server itself (`/api/session/:id/sync`), so listening counts
  while the page is closed. Sessions started offline are queued, as `pendingProgress` does now.
- **Downloads:** they move to files in the app's storage, downloaded by `DownloadService`, which already shows
  progress. Existing Cache Storage downloads are moved across once, the first time the new version runs. Offline
  play then works without the page.

How it's built (worked out 2026-12-08, from the code as it stands):

- **One player, in the service.** `PlaybackService` becomes a Media3 `MediaSessionService` that owns an ExoPlayer
  (`ShelfPlayer.kt`). The book's audio files are joined into one source (`ConcatenatingMediaSource2`), so the
  player's position is the book time. A `ForwardingPlayer` shows the lock screen, notification and car the current
  chapter (title, length, position, seeking within it) and turns next/previous into the skip buttons. ExoPlayer
  handles audio focus (calls and notification sounds) and headphones disconnecting itself, so stage 1's
  WebView workarounds for those go.
- **The page drives it.** On Android, `player.ts` sends load, play, pause, seek, speed, boost, skip-silence and
  sleep commands through one new shell command (`native_player`), and shows the state the service sends back
  through `window.shelfDesktop.nativeState`. The web app and Windows keep the `<audio>` player unchanged.
- **The service owns the session.** It syncs progress itself (`/api/session/:id/sync`, first after 20 s of listening
  then every 10 s, on pause and at the end) and closes the session. When the access token has expired it
  refreshes it with the refresh-token cookie the WebView already holds, and hands the new token to the page.
  Progress that can't be sent (offline, or a downloaded book played offline) is kept by the service and collected
  by the page's existing pending-progress queue, which uploads it when back online.
- **Sleep timer, rewind on resume and shake move into the service**, because the page's timers are throttled once
  it's in the background and nothing is playing in it.
- **Downloads are fetched by the service** into the app's own storage (`files/downloads/<key>/`), with the
  book's details beside them so it can play them with the app closed. The page keeps its list of downloads and
  the progress notification as now. Ebooks and covers stay in the WebView's storage. Audio downloaded by
  earlier versions is fetched again in the background the first time the new version runs, then the old copy is
  removed. Until then such a book streams from the server.
- **Resuming with the app closed.** The service remembers the last book. A headphone or car "play" (Media3's
  playback resumption) starts a new session for it with the saved token, or plays the downloaded copy offline.

What this makes possible:

6. **Play from headphones or the car after the app was closed.** Media3's media button handling restarts the
   service and carries on with the last book.
7. **Skip silence.** ExoPlayer has this built in (`setSkipSilenceEnabled`). It's a switch in the player.
8. **Volume boost, natively:** Android's `LoudnessEnhancer`, if stage 1's Web Audio version had problems.
9. **Home screen widget.** Cover, title, play/pause and the two skips, updated from the native player. It works
   when the app is closed.
   Released in v0.4.2 (designed in Shelf.pen, "Android · Widgets"): 4×1 by default, 4×2 when made taller, and
   "Continue listening" with the last book when nothing is loaded. Tested on the emulator, including starting a book
   from the widget with the app closed. Covers are fetched with the saved token, which the e2e books (no
   covers) couldn't test.
10. **Android Auto.**
   - A `MediaLibraryService` gives the car a browse tree: Continue Listening, Downloads, then each library's
     recent books and series.
   - It's read from the server with the saved token, using the same API the page uses.
   - Play and resume come from the native player, and chapters show as in stage 1.
   - Testing uses the Desktop Head Unit on the PC.
   - To appear in Auto from the Play Store, Google reviews the app. Installed from GitHub releases, it shows up once
     "unknown sources" is turned on in Android Auto's developer settings. That works for you, but other people
     would have to do the same.

   Released in v0.5.0 (designed in Shelf.pen, "Android Auto · …"). `PlaybackService` is now a
   `MediaLibraryService`, and `ShelfLibrary` holds the browse tree and the car's buttons:
   - Tabs: Continue (a grid, with progress), Downloads, and Library. Library lists each library's Recently added,
     Series, Authors, Discover and Collections; a podcast library lists its shows, then their episodes.
   - Search from the car's search button and "play … on TaleVault" by voice. Both search every library.
   - Buttons: skip back and forward beside play/pause, then speed (cycles 1× to 2× and 0.8×), sleep timer (15, 30
     or 60 minutes, end of chapter, off) and bookmark (books only).
   - Signed out, or the server out of reach: a line saying so, and Downloads still play.
   - Tested on an Android Automotive emulator against the e2e server: browsing, playing books and episodes, speed,
     sleep, bookmark (saved on the server) and search; and with a phone in a real car. Not tested yet: voice play
     (the emulator has no Assistant) and covers (the e2e books have none).
   - v0.5.1: the player shows the book as the title with the chapter under it (before, the car showed only the
     chapter). The phone's media controls show the book, then chapter · author.
   - Fixed on the way: starting a podcast episode from the native side used the wrong server address, so resuming
     an episode with the app closed failed too.

## Order and size

| Step | Size | Release |
|---|---|---|
| 2 Rewind on resume | small | 0.3.2 |
| 3 Chapters on lock screen | small | 0.3.2 |
| 4 Shake to extend sleep | small | 0.3.2 |
| 5 Volume boost (Web Audio) | small–medium, phone check | 0.3.2 |
| Native player + native sync | large | 0.4.0 |
| Native downloads + moving old ones | medium | 0.4.0 |
| 6 Resume after closed, 7 skip silence | small once native | 0.4.0 |
| 9 Widget | medium | 0.4.x |
| 10 Android Auto | large | 0.5.0 |

Each release goes through the usual route: tested on the emulator, PR to main, CI, then a tag.

## Testing

- **Emulator:** each change is tested on the emulator through CDP. `adb root` plus `am broadcast` simulates
  headphones disconnecting, `adb emu gsm call` simulates calls, and `adb emu sensor set acceleration` simulates
  a shake.
- **Your phone:** stage 1's volume boost and stage 2's background playback need a check on a real phone with the
  screen off, because Samsung's battery management is stricter than the emulator's.
- **Automated tests:** the e2e playback tests cover the web player. The native player's rules live in
  `PlayerRules.kt`, apart from Android, with JVM unit tests in `app/src/test` (`PlayerRulesTest`): rewind on resume,
  when to sync, pending progress, the sleep timer and shake, the car's speed and sleep buttons, what the lock
  screen and car show, and where tracks stream from. CI runs them in the Android job
  (`./gradlew :app:testUniversalDebugUnitTest` in `native/src-tauri/gen/android`).

## Decisions

- **Native player (stage 2):** it is required for resuming after the app is closed, for Auto and for a widget
  that works when closed. It's the biggest change to the app so far, and it rewrites how downloads are stored.
- **Rewind amounts and shake extension:** as in the table above unless you want different ones.
