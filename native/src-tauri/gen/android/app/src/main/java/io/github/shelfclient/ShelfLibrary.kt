package io.github.shelfclient

import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors

/**
 * What Android Auto (and any other media browser) sees of Shelf: designed in Shelf.pen, "Android Auto · …".
 *
 * Three tabs: Continue (books in progress, as a grid with progress), Downloads (what's on the phone) and Library
 * (each library's recently added books, series, authors, collections and discover). They're read from the server
 * with the token the page last gave the app, using the same API calls as the page. Playing an item starts it in
 * [ShelfPlayer] as a new session (from its download when there is one), and "Hey Google, play … on Shelf" searches
 * every library and plays the best match. Speed, sleep timer and bookmark are extra buttons in the car.
 */
@OptIn(UnstableApi::class)
class ShelfLibrary(private val context: Context, private val shelf: ShelfPlayer) : MediaLibrarySession.Callback {
  companion object {
    private const val ROOT = "root"
    private const val CONTINUE = "continue"
    private const val DOWNLOADS = "downloads"
    private const val LIBRARY = "library"
    private const val SIGN_IN = "sign-in"
    private const val PAGE_LIMIT = 200

    private val SPEED = SessionCommand("shelf.speed", Bundle.EMPTY)
    private val SLEEP = SessionCommand("shelf.sleep", Bundle.EMPTY)
    private val BOOKMARK = SessionCommand("shelf.bookmark", Bundle.EMPTY)
    private val SPEEDS = listOf(1.0, 1.25, 1.5, 1.75, 2.0, 0.8)
    /** Sleep timer steps in minutes; -1 is the end of the chapter. */
    private val SLEEPS = listOf(15, 30, 60, -1)

    private fun b64(s: String) = Base64.encodeToString(s.toByteArray(), Base64.NO_WRAP or Base64.URL_SAFE).trimEnd('=')
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
  }

  private val io = Executors.newFixedThreadPool(2)
  private val main = Handler(Looper.getMainLooper())
  private var sleepStep = -1
  /** The session, once built: the car's buttons are updated through it. */
  var session: MediaLibrarySession? = null

  // ---- Connection and the car's buttons ----

  override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
    val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon().add(SPEED).add(SLEEP).add(BOOKMARK).build()
    return MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller).setAvailableSessionCommands(commands).build()
  }

  /** Skip back and forward beside play/pause, then speed, sleep and bookmark where the car has room. */
  fun buttons(): ImmutableList<CommandButton> {
    val rate = shelf.exo.playbackParameters.speed.toDouble()
    val sleep = shelf.sleepLabel()
    val buttons = mutableListOf(
      CommandButton.Builder(CommandButton.ICON_SKIP_BACK).setDisplayName("Skip back")
        .setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_BACK).setSlots(CommandButton.SLOT_BACK).build(),
      CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD).setDisplayName("Skip forward")
        .setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_FORWARD).setSlots(CommandButton.SLOT_FORWARD).build(),
      CommandButton.Builder(CommandButton.ICON_PLAYBACK_SPEED).setDisplayName("Speed ${formatRate(rate)}")
        .setSessionCommand(SPEED).setSlots(CommandButton.SLOT_OVERFLOW).build(),
      CommandButton.Builder(CommandButton.ICON_UNDEFINED).setCustomIconResId(R.drawable.ic_sleep)
        .setDisplayName(sleep ?: "Sleep timer").setSessionCommand(SLEEP).setSlots(CommandButton.SLOT_OVERFLOW).build()
    )
    // The server keeps bookmarks for books only, not podcast episodes.
    if (shelf.book?.episodeId == null) buttons += CommandButton.Builder(CommandButton.ICON_BOOKMARK_UNFILLED).setDisplayName("Bookmark")
      .setSessionCommand(BOOKMARK).setSlots(CommandButton.SLOT_OVERFLOW).build()
    return ImmutableList.copyOf(buttons)
  }

  fun refreshButtons() {
    session?.setMediaButtonPreferences(buttons())
  }

  private fun formatRate(r: Double) = (if (r % 1.0 == 0.0) "%.0f" else if ((r * 10) % 1.0 == 0.0) "%.1f" else "%.2f").format(r) + "×"

  override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo, command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
    when (command.customAction) {
      SPEED.customAction -> {
        val now = shelf.exo.playbackParameters.speed.toDouble()
        val i = SPEEDS.indexOfFirst { Math.abs(it - now) < 0.01 }
        shelf.setRate(SPEEDS[(i + 1) % SPEEDS.size])
      }
      SLEEP.customAction -> {
        // Off → 15 → 30 → 60 minutes → end of chapter → off.
        sleepStep = if (shelf.sleepLabel() == null) 0 else sleepStep + 1
        when {
          sleepStep >= SLEEPS.size -> { sleepStep = -1; shelf.setSleep(null, false) }
          SLEEPS[sleepStep] < 0 -> shelf.setSleep(null, true)
          else -> shelf.setSleep(SLEEPS[sleepStep].toDouble(), false)
        }
      }
      BOOKMARK.customAction -> bookmark()
      else -> return Futures.immediateFuture(SessionResult(SessionError.ERROR_NOT_SUPPORTED))
    }
    refreshButtons()
    return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
  }

  private fun bookmark() {
    val b = shelf.book ?: return
    if (b.isLocal || b.episodeId != null) return
    val server = shelf.server() ?: return
    val time = Math.floor(shelf.time())
    val title = "${b.chapterAt(time)?.title?.ifEmpty { null } ?: b.title} · ${DateFormat.getDateInstance().format(Date())}"
    io.execute {
      try {
        shelf.api("POST", "$server/api/me/item/${b.itemId}/bookmark", JSONObject().put("time", time).put("title", title))
      } catch (_: Exception) {
      }
    }
  }

  // ---- Playing ----

  /**
   * The headphones or the car asked to play with nothing loaded: the last book. When the system only wants to show
   * it (the media card after a restart), it's described from what was saved, without starting anything.
   */
  override fun onPlaybackResumption(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, isForPlayback: Boolean): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
    shelf.book?.let { return Futures.immediateFuture(loaded(it)) }
    if (!isForPlayback) {
      val last = ShelfPlayer.prefs(context).getString("last", null)?.let { JSONObject(it) }
        ?: return Futures.immediateFailedFuture(UnsupportedOperationException("Nothing to resume"))
      val episode = last.optString("episodeId").takeIf { it.isNotEmpty() && it != "null" }
      val item = MediaItem.Builder().setMediaId(last.getString("itemId") + (episode?.let { ":$it" } ?: "")).setMediaMetadata(
        MediaMetadata.Builder().setTitle(last.optString("title")).setArtist(last.optString("author"))
          .setArtworkUri(last.optString("cover").takeIf { it.isNotEmpty() && it != "null" }?.let { Uri.parse(it) }).build()
      ).build()
      return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(listOf(item), 0, (last.optDouble("time", 0.0) * 1000).toLong()))
    }
    val result = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
    io.execute {
      if (!shelf.resumeLast()) result.setException(UnsupportedOperationException("Nothing to resume"))
      else main.post { shelf.book?.let { result.set(loaded(it)) } ?: result.setException(UnsupportedOperationException("Nothing to resume")) }
    }
    return result
  }

  /**
   * The car picked an item, or asked by voice ("play … on Shelf": a search query and no item). The book is
   * started in [ShelfPlayer] here; the item handed back is the loaded book, which [ChapterPlayer] then ignores.
   */
  override fun onSetMediaItems(session: MediaSession, controller: MediaSession.ControllerInfo, items: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
    val item = items.getOrNull(startIndex.coerceAtLeast(0)) ?: items.firstOrNull()
      ?: return Futures.immediateFailedFuture(UnsupportedOperationException("Nothing to play"))
    val loaded = shelf.book
    if (loaded != null && item.mediaId == loaded.key) return Futures.immediateFuture(loaded(loaded))
    val result = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
    io.execute {
      try {
        val target = when {
          item.mediaId.startsWith("item:") -> item.mediaId.removePrefix("item:").split(":").let { it[0] to it.getOrNull(1) }
          else -> item.requestMetadata.searchQuery?.trim()?.takeIf { it.isNotEmpty() }?.let { bestMatch(it) }
        }
        val prepared = if (target != null) shelf.prepareItem(target.first, target.second, null) else null
        main.post {
          if (prepared != null) shelf.startPrepared(prepared)
          else if (target == null && shelf.book == null) {
            // "Play Shelf" with no title: carry on with the last book.
            io.execute { shelf.resumeLast() }
          }
          main.postDelayed({
            shelf.book?.let { result.set(loaded(it)) } ?: result.setException(UnsupportedOperationException("Couldn't play that"))
          }, if (prepared != null) 0 else 3000)
        }
      } catch (e: Exception) {
        android.util.Log.w("ShelfLibrary", "Couldn't play ${item.mediaId}", e)
        result.setException(e)
      }
    }
    return result
  }

  override fun onAddMediaItems(session: MediaSession, controller: MediaSession.ControllerInfo, items: MutableList<MediaItem>): ListenableFuture<MutableList<MediaItem>> =
    Futures.immediateFuture(items.map { if (it.localConfiguration == null && shelf.book?.key == it.mediaId) loaded(shelf.book!!).mediaItems[0] else it }.toMutableList())

  private fun loaded(b: Book) = MediaSession.MediaItemsWithStartPosition(
    listOf(MediaItem.Builder().setMediaId(b.key).setMediaMetadata(
      MediaMetadata.Builder().setTitle(b.title).setArtist(b.author).setArtworkUri(b.cover?.let { Uri.parse(it) }).setIsPlayable(true).setIsBrowsable(false).build()
    ).build()),
    0, (shelf.time() * 1000).toLong()
  )

  /** The first book (or podcast's latest episode) a search of every library finds for a spoken title. */
  private fun bestMatch(query: String): Pair<String, String?>? {
    val server = shelf.server() ?: return null
    for (lib in libraries(server)) {
      val r = shelf.api("GET", "$server/api/libraries/${lib.getString("id")}/search?q=${enc(query)}&limit=5", null) ?: continue
      jsonList(r.optJSONArray("book")).firstOrNull()?.optJSONObject("libraryItem")?.let { return it.getString("id") to null }
      jsonList(r.optJSONArray("podcast")).firstOrNull()?.optJSONObject("libraryItem")?.let { pod ->
        val full = shelf.api("GET", "$server/api/items/${pod.getString("id")}?expanded=1", null)
        val latest = jsonList(full?.optJSONObject("media")?.optJSONArray("episodes")).maxByOrNull { it.optLong("publishedAt") }
        if (latest != null) return pod.getString("id") to latest.getString("id")
      }
    }
    return null
  }

  // ---- Browsing ----

  override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, params: LibraryParams?): ListenableFuture<LibraryResult<MediaItem>> {
    val extras = Bundle().apply {
      putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
      putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
      putBoolean("android.media.browse.SEARCH_SUPPORTED", true) // Auto shows its search button
    }
    return Futures.immediateFuture(LibraryResult.ofItem(folder(ROOT, "Shelf"), LibraryParams.Builder().setExtras(extras).build()))
  }

  override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, mediaId: String): ListenableFuture<LibraryResult<MediaItem>> {
    val b = shelf.book
    if (b != null && (mediaId == b.key || mediaId == "item:${b.key}")) return Futures.immediateFuture(LibraryResult.ofItem(loaded(b).mediaItems[0], null))
    return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE))
  }

  override fun onGetChildren(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, parentId: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
    val result = SettableFuture.create<LibraryResult<ImmutableList<MediaItem>>>()
    io.execute {
      try {
        val all = children(parentId)
        val from = (page * pageSize).coerceAtMost(all.size)
        result.set(LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, (from + pageSize).coerceAtMost(all.size))), params))
      } catch (e: Exception) {
        // The server is out of reach: say so, and still offer the downloads.
        val list = if (parentId == ROOT) roots() else listOf(note("offline", "Can't reach your Shelf server", "Downloads still play"))
        result.set(LibraryResult.ofItemList(ImmutableList.copyOf(list), params))
      }
    }
    return result
  }

  override fun onSearch(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, params: LibraryParams?): ListenableFuture<LibraryResult<Void>> {
    io.execute {
      val count = try { search(query).size } catch (_: Exception) { 0 }
      session.notifySearchResultChanged(browser, query, count, params)
    }
    return Futures.immediateFuture(LibraryResult.ofVoid())
  }

  override fun onGetSearchResult(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
    val result = SettableFuture.create<LibraryResult<ImmutableList<MediaItem>>>()
    io.execute {
      val all = try { search(query) } catch (_: Exception) { emptyList() }
      val from = (page * pageSize).coerceAtMost(all.size)
      result.set(LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, (from + pageSize).coerceAtMost(all.size))), params))
    }
    return result
  }

  private fun search(query: String): List<MediaItem> {
    val server = shelf.server() ?: return emptyList()
    val progress = progress(server)
    return libraries(server).flatMap { lib ->
      val r = shelf.api("GET", "$server/api/libraries/${lib.getString("id")}/search?q=${enc(query)}&limit=12", null) ?: return@flatMap emptyList()
      (jsonList(r.optJSONArray("book")) + jsonList(r.optJSONArray("podcast"))).mapNotNull { it.optJSONObject("libraryItem")?.let { i -> itemFor(i, server, progress) } }
    }
  }

  private fun roots() = listOf(
    folder(CONTINUE, "Continue", grid = true),
    folder(DOWNLOADS, "Downloads"),
    folder(LIBRARY, "Library")
  )

  /** Every child of a folder (the caller pages them). Runs off the main thread; throws when the server can't be reached. */
  private fun children(parentId: String): List<MediaItem> {
    if (parentId == ROOT) return roots()
    if (parentId == DOWNLOADS) return downloads()
    val server = shelf.server()
    if (server == null || shelf.token() == null) return listOf(note(SIGN_IN, "Open Shelf on your phone to sign in", null))
    val parts = parentId.split(":")
    val progress by lazy { progress(server) }
    return when (parts[0]) {
      CONTINUE -> {
        val r = shelf.api("GET", "$server/api/me/items-in-progress?limit=50", null)
        jsonList(r?.optJSONArray("libraryItems")).mapNotNull { i ->
          val ep = i.optJSONObject("recentEpisode")
          if (ep != null) episodeItem(i, ep, server, progress) else itemFor(i, server, progress, playable = true)
        }
      }
      LIBRARY -> {
        val libs = libraries(server)
        // One library: its sections straight away, rather than a list of one.
        if (libs.size == 1) sections(libs[0]) else libs.map { folder("lib:${it.getString("id")}", it.optString("name")) }
      }
      "lib" -> libraries(server).firstOrNull { it.getString("id") == parts[1] }?.let { sections(it) } ?: emptyList()
      "recent" -> items(server, "/api/libraries/${parts[1]}/items?sort=addedAt&desc=1&minified=1&limit=60", progress)
      "discover" -> {
        val shelves = JSONArray(shelf.apiText("GET", "$server/api/libraries/${parts[1]}/personalized?limit=30") ?: "[]")
        val discover = jsonList(shelves).firstOrNull { it.optString("id") == "discover" }
        jsonList(discover?.optJSONArray("entities")).mapNotNull { itemFor(it, server, progress) }
      }
      "series-list" -> {
        val r = shelf.api("GET", "$server/api/libraries/${parts[1]}/series?sort=name&limit=$PAGE_LIMIT", null)
        jsonList(r?.optJSONArray("results")).map { s ->
          val books = s.optJSONArray("books")?.length() ?: 0
          folder("series:${parts[1]}:${s.getString("id")}", s.optString("name"), subtitle = if (books > 0) "$books books" else null,
            art = s.optJSONArray("books")?.optJSONObject(0)?.optString("id")?.let { cover(server, it) })
        }
      }
      "series" -> items(server, "/api/libraries/${parts[1]}/items?filter=series.${enc(b64(parts[2]))}&sort=item.media.metadata.series.sequence&minified=1&limit=$PAGE_LIMIT", progress)
      "authors" -> {
        val r = shelf.api("GET", "$server/api/libraries/${parts[1]}/authors", null)
        jsonList(r?.optJSONArray("authors")).sortedBy { it.optString("name").lowercase() }.map { a ->
          val n = a.optInt("numBooks")
          folder("author:${parts[1]}:${a.getString("id")}", a.optString("name"), subtitle = if (n > 0) "$n books" else null,
            art = if (a.optString("imagePath").isNotEmpty()) "$server/api/authors/${a.getString("id")}/image?width=300" else null)
        }
      }
      "author" -> items(server, "/api/libraries/${parts[1]}/items?filter=authors.${enc(b64(parts[2]))}&sort=media.metadata.title&minified=1&limit=$PAGE_LIMIT", progress)
      "collections" -> {
        val r = shelf.api("GET", "$server/api/libraries/${parts[1]}/collections?limit=$PAGE_LIMIT", null)
        jsonList(r?.optJSONArray("results")).map { c ->
          val books = c.optJSONArray("books")
          folder("collection:${c.getString("id")}", c.optString("name"), subtitle = "${books?.length() ?: 0} books",
            art = books?.optJSONObject(0)?.optString("id")?.let { cover(server, it) })
        }
      }
      "collection" -> {
        val c = shelf.api("GET", "$server/api/collections/${parts[1]}", null)
        jsonList(c?.optJSONArray("books")).mapNotNull { itemFor(it, server, progress) }
      }
      "podcast" -> {
        val p = shelf.api("GET", "$server/api/items/${parts[1]}?expanded=1", null) ?: return emptyList()
        jsonList(p.optJSONObject("media")?.optJSONArray("episodes")).sortedByDescending { it.optLong("publishedAt") }
          .take(PAGE_LIMIT).map { episodeItem(p, it, server, progress) }
      }
      else -> emptyList()
    }
  }

  private fun sections(lib: JSONObject): List<MediaItem> {
    val id = lib.getString("id")
    val podcasts = lib.optString("mediaType") == "podcast"
    return if (podcasts) listOf(folder("recent:$id", "Podcasts", subtitle = "Newest first"))
    else listOf(
      folder("recent:$id", "Recently added", icon = R.drawable.ic_auto_recent),
      folder("series-list:$id", "Series", icon = R.drawable.ic_auto_series),
      folder("authors:$id", "Authors", icon = R.drawable.ic_auto_author),
      folder("discover:$id", "Discover", subtitle = "Books you haven't started", icon = R.drawable.ic_auto_discover),
      folder("collections:$id", "Collections", icon = R.drawable.ic_auto_collection)
    )
  }

  private fun downloads(): List<MediaItem> {
    val dir = ShelfPlayer.downloadsDir(context)
    return (dir.listFiles() ?: emptyArray()).mapNotNull { d ->
      val meta = File(d, "meta.json").takeIf { File(d, ".done").exists() && it.exists() }?.readText()?.let { JSONObject(it) } ?: return@mapNotNull null
      val key = meta.optString("key")
      playable("item:$key", meta.optString("title"), meta.optString("author"),
        meta.optString("cover").takeIf { it.isNotEmpty() && it != "null" }, null)
    }.sortedBy { it.mediaMetadata.title.toString().lowercase() }
  }

  // ---- Server data ----

  private var cachedLibraries: Pair<Long, List<JSONObject>>? = null
  private var cachedProgress: Pair<Long, Map<String, JSONObject>>? = null

  private fun libraries(server: String): List<JSONObject> {
    cachedLibraries?.let { if (System.currentTimeMillis() - it.first < 5 * 60_000) return it.second }
    val libs = jsonList(shelf.api("GET", "$server/api/libraries", null)?.optJSONArray("libraries")).sortedBy { it.optInt("displayOrder") }
    cachedLibraries = System.currentTimeMillis() to libs
    return libs
  }

  /** The listener's progress, by item (and episode), for the progress bars. */
  private fun progress(server: String): Map<String, JSONObject> {
    cachedProgress?.let { if (System.currentTimeMillis() - it.first < 30_000) return it.second }
    val me = shelf.api("GET", "$server/api/me", null)
    val map = jsonList(me?.optJSONArray("mediaProgress")).associateBy { p ->
      p.optString("libraryItemId") + (p.optString("episodeId").takeIf { it.isNotEmpty() && it != "null" }?.let { ":$it" } ?: "")
    }
    cachedProgress = System.currentTimeMillis() to map
    return map
  }

  private fun items(server: String, path: String, progress: Map<String, JSONObject>): List<MediaItem> =
    jsonList(shelf.api("GET", "$server$path", null)?.optJSONArray("results")).mapNotNull { itemFor(it, server, progress) }

  private fun cover(server: String, itemId: String) = "$server/api/items/$itemId/cover?width=400"

  /** A book (playable, if it has audio) or a podcast (a folder of its episodes). */
  private fun itemFor(i: JSONObject, server: String, progress: Map<String, JSONObject>, playable: Boolean = false): MediaItem? {
    val id = i.optString("id").ifEmpty { return null }
    val media = i.optJSONObject("media") ?: return null
    val meta = media.optJSONObject("metadata") ?: JSONObject()
    val title = meta.optString("title")
    if (i.optString("mediaType") == "podcast") return folder("podcast:$id", title, subtitle = meta.optString("author").ifEmpty { null }, art = cover(server, id))
    // Ebook-only books have nothing to play.
    if (!playable && media.optDouble("duration", 0.0) <= 0 && media.optInt("numTracks", 0) == 0 && media.optInt("numAudioFiles", 0) == 0) return null
    val author = meta.optString("authorName").ifEmpty { jsonList(meta.optJSONArray("authors")).joinToString(", ") { it.optString("name") } }
    return playable("item:$id", title, author, cover(server, id), progress[id])
  }

  private fun episodeItem(podcast: JSONObject, ep: JSONObject, server: String, progress: Map<String, JSONObject>): MediaItem {
    val id = podcast.getString("id")
    val show = podcast.optJSONObject("media")?.optJSONObject("metadata")?.optString("title") ?: ""
    return playable("item:$id:${ep.getString("id")}", ep.optString("title"), show, cover(server, id), progress["$id:${ep.getString("id")}"])
  }

  private fun playable(mediaId: String, title: String, subtitle: String?, art: String?, progress: JSONObject?): MediaItem {
    val extras = Bundle()
    if (progress != null) {
      val finished = progress.optBoolean("isFinished")
      val done = progress.optDouble("progress", 0.0)
      extras.putInt(MediaConstants.EXTRAS_KEY_COMPLETION_STATUS, when {
        finished -> MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_FULLY_PLAYED
        done > 0 -> MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_PARTIALLY_PLAYED
        else -> MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_NOT_PLAYED
      })
      if (!finished && done > 0) extras.putDouble(MediaConstants.EXTRAS_KEY_COMPLETION_PERCENTAGE, done.coerceIn(0.0, 1.0))
    }
    return MediaItem.Builder().setMediaId(mediaId).setMediaMetadata(
      MediaMetadata.Builder().setTitle(title).setArtist(subtitle).setSubtitle(subtitle)
        .setArtworkUri(art?.let { Uri.parse(it) }).setIsPlayable(true).setIsBrowsable(false)
        .setMediaType(MediaMetadata.MEDIA_TYPE_AUDIO_BOOK).setExtras(extras).build()
    ).build()
  }

  private fun folder(id: String, title: String, subtitle: String? = null, art: String? = null, grid: Boolean = false, icon: Int? = null): MediaItem {
    val extras = Bundle()
    if (grid) extras.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM)
    val artUri = art?.let { Uri.parse(it) } ?: icon?.let { iconUri(it) }
    return MediaItem.Builder().setMediaId(id).setMediaMetadata(
      MediaMetadata.Builder().setTitle(title).setSubtitle(subtitle).setArtworkUri(artUri)
        .setIsPlayable(false).setIsBrowsable(true).setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).setExtras(extras).build()
    ).build()
  }

  /** A drawable as the car's media app reads one: by type and name (it can't look one up by number). */
  private fun iconUri(id: Int) = Uri.parse(
    "android.resource://${context.packageName}/${context.resources.getResourceTypeName(id)}/${context.resources.getResourceEntryName(id)}"
  )

  /** A line of text in a list (signed out, offline): neither playable nor a folder. */
  private fun note(id: String, title: String, subtitle: String?) = MediaItem.Builder().setMediaId(id).setMediaMetadata(
    MediaMetadata.Builder().setTitle(title).setSubtitle(subtitle).setIsPlayable(false).setIsBrowsable(false).build()
  ).build()
}
