package app.talevault

import android.content.Context
import android.content.SharedPreferences
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.audiofx.LoudnessEnhancer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.ConcatenatingMediaSource2
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.sqrt

/**
 * Talevault's audio player on Android: ExoPlayer, run by [PlaybackService], driven by the page through
 * [ShelfPlugin.player] and reporting back through `window.shelfDesktop.nativeState`.
 *
 * It owns the listening session: progress is synced to the server as the official apps do (first after 20 s of
 * listening, then every 10 s, on pause and at the end), and kept for the page to upload later when that fails.
 * The sleep timer, going back a little on resume and shake-to-extend live here too, because the page's own
 * timers are throttled while it's in the background.
 */
@OptIn(UnstableApi::class)
class ShelfPlayer(private val context: Context) {
  companion object {
    private const val PREFS = "shelf_player"
    private const val SHAKE_G = 1.7f
    /** The player while the service is running. */
    var current: ShelfPlayer? = null

    fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Seconds to go back when resuming after a pause this many seconds long (as the page's resumeRewind). */
    fun resumeRewind(pausedFor: Double) = PlayerRules.resumeRewind(pausedFor)

    fun downloadsDir(context: Context) = File(context.filesDir, "downloads")
  }

  private val main = Handler(Looper.getMainLooper())
  private val io = Executors.newSingleThreadExecutor()
  private val prefs = prefs(context)
  private val audioSessionId = Util.generateAudioSessionIdV21(context)
  val exo: ExoPlayer = ExoPlayer.Builder(context)
    .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
    .setHandleAudioBecomingNoisy(true)
    .setWakeMode(C.WAKE_MODE_NETWORK)
    .build()
    .also { it.audioSessionId = audioSessionId }
  val player = ChapterPlayer(exo, this)

  var book: Book? = null
    private set
  /** Speed, the sleep timer or the book changed: the car's buttons show them. */
  var onControlsChanged: (() -> Unit)? = null
  private var error: String? = null
  private var ended = false
  /** The book was opened again after its stream failed, and hasn't played since: don't keep trying. */
  private var reopened = false
  /** A book is being started off the main thread: another play mustn't start a second one. */
  private var resuming = false

  // Settings sent by the page (and saved, for when the service runs without it).
  var skipBack = prefs.getInt("skipBack", 10)
  var skipForward = prefs.getInt("skipForward", 30)
  private var rewindOnResume = prefs.getBoolean("rewindOnResume", true)
  private var shakeToExtend = prefs.getBoolean("shakeToExtend", true)

  // Listening time not yet synced, and when the last sync was.
  private var listened = 0.0
  private var lastSyncTime = 0.0
  private var lastTick = 0L

  // Sleep timer: seconds left (counted while playing), or the end of a chapter; and the length it was set to.
  private var sleepLeft: Double? = null
  private var sleepAt: Double? = null
  private var sleepLength = 0.0

  private var boost = 1.0
  private var enhancer: LoudnessEnhancer? = null

  private val tick = object : Runnable {
    override fun run() {
      onTick()
      main.postDelayed(this, 1000)
    }
  }

  init {
    current = this
    exo.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        lastTick = SystemClock.elapsedRealtime()
        if (isPlaying) reopened = false
        if (!isPlaying && !exo.playWhenReady) {
          // Paused (by the listener, a headphone button or headphones disconnecting): save progress at once.
          prefs.edit().putLong("pausedAt", System.currentTimeMillis()).putString("pausedKey", book?.key).apply()
          sync(force = true)
        }
        report()
      }

      override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_ENDED && book != null && !ended) {
          ended = true
          sync(force = true, at = book!!.duration)
        }
        report()
      }

      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = report()

      override fun onPlayerError(e: PlaybackException) {
        val b = book
        if (b != null && PlayerRules.reopenAfterError(httpStatus(e), b.streamed, reopened)) return reopen(b)
        error = "The audio could not be played (${e.errorCodeName})."
        report()
      }

      override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
        player.chapterMaybeChanged()
        report()
      }
    })
    main.post(tick)
  }

  /** Book time, in seconds. */
  fun time() = exo.currentPosition / 1000.0

  // ---- Commands from the page ----

  fun load(args: JSONObject) {
    val server = args.getString("server").trimEnd('/')
    args.optString("token").takeIf { it.isNotEmpty() }?.let { setToken(it, server) }
    args.optString("deviceId").takeIf { it.isNotEmpty() }?.let { prefs.edit().putString("deviceId", it).apply() }
    settings(args.optJSONObject("settings"))
    reopened = false
    val session = args.optJSONObject("session")
    val downloadKey = args.optString("download").takeIf { it.isNotEmpty() }
    val b = if (session != null && !session.optString("id").startsWith("local:")) bookFromSession(session, server, args.optString("cover").ifEmpty { null }, downloadKey)
    else localBook(downloadKey ?: return fail("This download isn't on the phone yet."), args.optString("cover").ifEmpty { null }, session)
      ?: return fail("This download isn't on the phone yet.")
    start(b, args.optDouble("startAt", 0.0), args.optBoolean("play", true), args.optDouble("rate", 1.0), args.optDouble("boost", 1.0))
  }

  private fun fail(message: String) {
    error = message
    report()
  }

  fun start(b: Book, startAt: Double, play: Boolean, rate: Double, boostLevel: Double) {
    closeSession()
    book = b
    error = null
    ended = false
    listened = 0.0
    lastSyncTime = 0.0
    sleepLeft = null
    sleepAt = null
    prefs.edit().putString("last", lastJson(b, startAt).toString()).apply()

    val http = DefaultHttpDataSource.Factory()
      .setUserAgent("Talevault-Android")
      .setAllowCrossProtocolRedirects(true)
      .setDefaultRequestProperties(token()?.let { mapOf("Authorization" to "Bearer $it") } ?: emptyMap())
    val data = DefaultDataSource.Factory(context, http)
    val item = MediaItem.Builder()
      .setMediaId(b.key)
      .setMediaMetadata(MediaMetadata.Builder().setTitle(b.title).setArtist(b.author).setAlbumTitle(b.title)
        .setArtworkUri(b.cover?.let { Uri.parse(it) }).setIsPlayable(true).setIsBrowsable(false).build())
      .build()
    val joined = ConcatenatingMediaSource2.Builder().setMediaItem(item)
    for (t in b.tracks) {
      val media = MediaItem.fromUri(t.uri)
      val source = if (t.uri.contains(".m3u8") || t.uri.contains("/hls/")) HlsMediaSource.Factory(data).createMediaSource(media)
      else ProgressiveMediaSource.Factory(data).createMediaSource(media)
      joined.add(source, (t.duration * 1000).toLong())
    }
    exo.setMediaSource(joined.build(), ((startAt.coerceIn(0.0, b.duration)) * 1000).toLong())
    exo.setPlaybackSpeed(rate.toFloat())
    prefs.edit().putFloat("rate", rate.toFloat()).apply()
    exo.prepare()
    setBoost(boostLevel)
    exo.playWhenReady = play
    player.chapterMaybeChanged(force = true)
    onControlsChanged?.invoke() // a podcast episode has no bookmark button
    PlaybackService.ensureRunning(context)
    report()
  }

  fun play() {
    if (book == null) return resumeAfterRestart()
    if (exo.playbackState == Player.STATE_ENDED) exo.seekTo(0)
    if (!exo.playWhenReady) rewindForPause()
    if (exo.playbackState == Player.STATE_IDLE) exo.prepare()
    exo.playWhenReady = true
  }

  fun pause() {
    exo.playWhenReady = false
  }

  fun seek(time: Double) {
    val b = book ?: return
    exo.seekTo((time.coerceIn(0.0, (b.duration - 0.5).coerceAtLeast(0.0)) * 1000).toLong())
  }

  fun skip(seconds: Double) = seek(time() + seconds)

  fun setRate(rate: Double) {
    exo.setPlaybackSpeed(rate.toFloat())
    prefs.edit().putFloat("rate", rate.toFloat()).apply()
    report()
    onControlsChanged?.invoke()
  }

  fun setBoost(level: Double) {
    boost = level
    try {
      if (level <= 1.0) {
        enhancer?.enabled = false
      } else {
        val e = enhancer ?: LoudnessEnhancer(audioSessionId).also { enhancer = it }
        // +50% sounds about 3.5 dB louder, +100% about 6 dB; the enhancer keeps peaks from clipping.
        e.setTargetGain(if (level >= 2.0) 600 else 350)
        e.enabled = true
      }
    } catch (e: RuntimeException) {
      enhancer = null
    }
    report()
  }

  fun settings(s: JSONObject?) {
    if (s == null) return
    skipBack = s.optInt("skipBack", skipBack)
    skipForward = s.optInt("skipForward", skipForward)
    rewindOnResume = s.optBoolean("rewindOnResume", rewindOnResume)
    shakeToExtend = s.optBoolean("shakeToExtend", shakeToExtend)
    if (s.has("skipSilence")) exo.skipSilenceEnabled = s.optBoolean("skipSilence")
    prefs.edit().putInt("skipBack", skipBack).putInt("skipForward", skipForward)
      .putBoolean("rewindOnResume", rewindOnResume).putBoolean("shakeToExtend", shakeToExtend)
      .putBoolean("skipSilence", exo.skipSilenceEnabled).apply()
  }

  /** Minutes, or the end of the current chapter (chapter = true), or off (neither). */
  fun setSleep(minutes: Double?, chapter: Boolean) {
    sleepLeft = null
    sleepAt = null
    when {
      chapter -> sleepAt = book?.chapterAt(time())?.end
      minutes != null -> {
        sleepLength = minutes * 60
        sleepLeft = sleepLength
      }
    }
    exo.volume = 1f
    report()
    onControlsChanged?.invoke()
  }

  /** The sleep timer as the car's button shows it, or null when it's off. */
  fun sleepLabel(): String? = PlayerRules.sleepLabel(sleepLeft, sleepAt, sleepLength)

  /** A shake near the end: the timer starts again at its length, or 10 minutes for "end of chapter". */
  fun extendSleep() {
    sleepLeft = PlayerRules.extendedSleep(sleepLeft, sleepAt, sleepLength) ?: return
    sleepAt = null
    exo.volume = 1f
    buzz()
    report()
  }

  /** Stop and close the session (the page's player closed, or another book is starting). */
  fun stop() {
    closeSession()
    book = null
    error = null
    exo.stop()
    exo.clearMediaItems()
    listenForShake(false)
    report()
    PlaybackService.stopIfIdle(context)
  }

  fun release() {
    closeSession()
    // The page may still show the book: tell it the player has gone, so its play button starts it again.
    if (book != null) ShelfPlugin.page("nativeState(${JSONObject().put("loaded", false).put("released", true)})")
    book = null
    main.removeCallbacksAndMessages(null)
    listenForShake(false)
    enhancer?.release()
    exo.release()
    if (current == this) current = null
  }

  // ---- When the player or the server forgot the book ----

  /**
   * Play with nothing loaded: Android stopped the service while the book sat paused (Media3 lets it leave the
   * foreground after a while), so this is a new player, but the page still shows the book. Start the last book
   * again from the server's progress, going back a little as after any long pause.
   */
  private fun resumeAfterRestart() {
    if (resuming) return
    resuming = true
    io.execute {
      try {
        if (!resumeLast()) main.post { fail("Nothing to resume. Open the book again to play it.") }
      } finally {
        main.post { resuming = false }
      }
    }
  }

  /**
   * The stream failed with an HTTP error: the server closed the listening session (it closes sessions left idle
   * for 36 hours, and forgets them all when it restarts) or the token in the stream's requests ran out. Open a new
   * session and carry on from the same place.
   */
  private fun reopen(b: Book) {
    reopened = true
    val at = time()
    val play = exo.playWhenReady
    io.execute {
      val prepared = prepareItem(b.itemId, b.episodeId, b.cover, at)
      main.post {
        if (book !== b) return@post // something else started meanwhile
        if (prepared == null) return@post fail("The audio could not be played: the server can't be reached.")
        start(prepared.first, at, play, exo.playbackParameters.speed.toDouble(), boost)
      }
    }
  }

  private fun httpStatus(e: Throwable): Int? {
    var c: Throwable? = e
    while (c != null) {
      if (c is HttpDataSource.InvalidResponseCodeException) return c.responseCode
      c = c.cause
    }
    return null
  }

  // ---- Going back a little after a pause ----

  private fun rewindForPause() {
    val b = book ?: return
    val at = prefs.getLong("pausedAt", 0)
    if (!rewindOnResume || at == 0L || prefs.getString("pausedKey", null) != b.key) return
    prefs.edit().remove("pausedAt").apply()
    val back = resumeRewind((System.currentTimeMillis() - at) / 1000.0)
    if (back == 0.0) return
    val now = time()
    seek(PlayerRules.rewindTarget(now, back, b.chapterAt(now)?.start))
  }

  // ---- Every second: listening time, sync, sleep timer, the page ----

  private fun onTick() {
    val b = book ?: return
    val now = SystemClock.elapsedRealtime()
    val played = if (exo.isPlaying) (now - lastTick) / 1000.0 else 0.0
    lastTick = now
    listened += played
    sleepLeft?.let { sleepLeft = it - played }
    checkSleep()
    if (PlayerRules.syncDue(listened, lastSyncTime > 0)) sync()
    player.chapterMaybeChanged()
    if (exo.isPlaying) report()
    if (b.isLocal || exo.isPlaying) saveLast()
  }

  private fun sleepRemaining(): Double? =
    PlayerRules.sleepRemaining(sleepLeft, sleepAt, time(), exo.playbackParameters.speed.toDouble())

  private fun checkSleep() {
    val remaining = sleepRemaining() ?: return listenForShake(false)
    // Fade out over the last 10 seconds, then pause.
    exo.volume = PlayerRules.sleepVolume(remaining)
    listenForShake(shakeToExtend && exo.isPlaying && remaining <= 60)
    if (PlayerRules.sleepExpired(remaining)) {
      sleepLeft = null
      sleepAt = null
      pause()
      exo.volume = 1f
      listenForShake(false)
      onControlsChanged?.invoke()
    }
  }

  // ---- Shake to extend the sleep timer ----

  private val sensors by lazy { context.getSystemService(SensorManager::class.java) }
  private var shakeListening = false
  private var lastShake = 0L
  private val shakeListener = object : SensorEventListener {
    override fun onSensorChanged(event: SensorEvent) {
      val (x, y, z) = event.values
      val g = sqrt(x * x + y * y + z * z) / SensorManager.GRAVITY_EARTH
      val now = System.currentTimeMillis()
      if (g - 1f < SHAKE_G || now - lastShake < 2000) return
      lastShake = now
      main.post { extendSleep() }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
  }

  private fun listenForShake(on: Boolean) {
    if (on == shakeListening) return
    val sm: SensorManager = sensors ?: return
    val accelerometer = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
    if (on) sm.registerListener(shakeListener, accelerometer, SensorManager.SENSOR_DELAY_UI)
    else sm.unregisterListener(shakeListener)
    shakeListening = on
  }

  private fun buzz() {
    val vibrator = context.getSystemService(Vibrator::class.java) ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) vibrator.vibrate(VibrationEffect.createOneShot(120, VibrationEffect.DEFAULT_AMPLITUDE))
    else @Suppress("DEPRECATION") vibrator.vibrate(120)
  }

  // ---- State for the page ----

  fun state(): JSONObject {
    val b = book
    val s = JSONObject()
    s.put("loaded", b != null)
    if (b != null) {
      s.put("sessionId", b.sessionId)
      s.put("itemId", b.itemId)
      s.put("episodeId", b.episodeId ?: JSONObject.NULL)
      s.put("time", time())
      s.put("duration", b.duration)
      s.put("playing", exo.playWhenReady && exo.playbackState != Player.STATE_ENDED)
      s.put("buffering", exo.playbackState == Player.STATE_BUFFERING)
      s.put("ended", ended)
      s.put("rate", exo.playbackParameters.speed.toDouble())
      s.put("boost", boost)
      s.put("sleep", sleepRemaining() ?: JSONObject.NULL)
      s.put("sleepChapter", sleepAt != null)
    }
    s.put("error", error ?: JSONObject.NULL)
    return s
  }

  /** The session as the server sent it, for a page that opens while the service is already playing. */
  fun sessionJson(): JSONObject? = book?.session

  fun report() {
    ShelfPlugin.page("nativeState(${state()})")
    ShelfWidget.update(context)
  }

  // ---- Sync, close and the saved state ----

  private fun sync(force: Boolean = false, at: Double? = null) {
    val b = book ?: return
    val time = at ?: time()
    if (!force && Math.abs(time - lastSyncTime) < 1) return
    val seconds = listened.toInt()
    listened -= seconds
    lastSyncTime = time
    saveLast()
    if (b.isLocal) return savePending(b, time)
    val body = PlayerRules.syncBody(time, seconds, b.duration)
    val server = server() ?: return
    io.execute {
      try {
        api("POST", "$server/api/session/${b.sessionId}/sync", body)
      } catch (e: IOException) {
        savePending(b, time)
      }
    }
  }

  private fun closeSession() {
    val b = book ?: return
    val time = time()
    val seconds = listened.toInt()
    listened = 0.0
    saveLast()
    if (b.isLocal) return savePending(b, time)
    val server = server() ?: return
    val body = if (seconds > 0) JSONObject().put("currentTime", time).put("timeListened", seconds) else JSONObject()
    io.execute {
      try {
        api("POST", "$server/api/session/${b.sessionId}/close", body)
      } catch (e: IOException) {
        savePending(b, time)
      }
    }
  }

  private fun savePending(b: Book, time: Double) {
    synchronized(prefs) {
      prefs.edit().putString("pending", PlayerRules.addPending(prefs.getString("pending", null), b, time, ended, System.currentTimeMillis())).apply()
    }
  }

  /** Progress that couldn't be sent, for the page's pending-progress queue; cleared once taken. */
  fun takePending(): JSONObject = synchronized(prefs) {
    val all = JSONObject(prefs.getString("pending", "{}")!!)
    prefs.edit().remove("pending").apply()
    all
  }

  private fun lastJson(b: Book, time: Double) = JSONObject()
    .put("itemId", b.itemId).put("episodeId", b.episodeId ?: JSONObject.NULL).put("title", b.title)
    .put("author", b.author).put("cover", b.cover ?: JSONObject.NULL).put("time", time)
    .put("download", b.downloadKey ?: JSONObject.NULL)

  private fun saveLast() {
    val b = book ?: return
    prefs.edit().putString("last", lastJson(b, time()).toString()).apply()
  }

  // ---- Server ----

  fun server(): String? = ServerApi.server(context)

  fun token(): String? = ServerApi.token(context)

  fun setToken(token: String, server: String? = null) = ServerApi.setToken(context, token, server)

  fun api(method: String, url: String, body: JSONObject?): JSONObject? = ServerApi.api(context, method, url, body)

  fun apiText(method: String, url: String): String? = ServerApi.text(context, method, url, null)

  // ---- Books ----

  /** A book from a session the server started: its files stream from the session's public track URLs. */
  fun bookFromSession(session: JSONObject, server: String, cover: String?, downloadKey: String?): Book {
    val id = session.getString("id")
    val tracks = jsonList(session.optJSONArray("audioTracks")).map { t ->
      val index = t.optInt("index", 1)
      val contentUrl = t.optString("contentUrl")
      val downloaded = downloadKey?.let { downloadedFile(it, index) }
      val uri = PlayerRules.trackUri(server, id, index, contentUrl, downloaded?.let { Uri.fromFile(it).toString() })
      Track(index, t.optDouble("startOffset", 0.0), t.optDouble("duration", 0.0), uri)
    }
    return Book(
      id, session.getString("libraryItemId"), session.optString("episodeId").takeIf { it.isNotEmpty() && it != "null" },
      session.optString("displayTitle"), session.optString("displayAuthor"), cover,
      session.optDouble("duration", tracks.sumOf { it.duration }), tracks, chapters(session.optJSONArray("chapters")),
      session, downloadKey?.takeIf { tracks.all { t -> t.uri.startsWith("file:") } }
    )
  }

  /** A downloaded book played without the server: a local session, its progress kept for the page to upload. */
  fun localBook(key: String, cover: String?, session: JSONObject?): Book? {
    val dir = File(downloadsDir(context), safe(key))
    val meta = File(dir, "meta.json").takeIf { File(dir, ".done").exists() && it.exists() }?.readText()?.let { JSONObject(it) } ?: return null
    val tracks = jsonList(meta.optJSONArray("tracks")).map { t ->
      val index = t.optInt("index", 1)
      Track(index, t.optDouble("startOffset", 0.0), t.optDouble("duration", 0.0), Uri.fromFile(File(dir, "$index")).toString())
    }
    return Book(
      "local:$key", meta.getString("itemId"), meta.optString("episodeId").takeIf { it.isNotEmpty() && it != "null" },
      meta.optString("title"), meta.optString("author"), cover ?: meta.optString("cover").ifEmpty { null },
      meta.optDouble("duration", tracks.sumOf { it.duration }), tracks, chapters(meta.optJSONArray("chapters")), session, key
    )
  }

  private fun downloadedFile(key: String, index: Int): File? {
    val dir = File(downloadsDir(context), safe(key))
    return File(dir, "$index").takeIf { File(dir, ".done").exists() && it.exists() }
  }

  private fun chapters(a: JSONArray?) = jsonList(a).map { Chapter(it.optString("title"), it.optDouble("start"), it.optDouble("end")) }

  /**
   * Headphones or the car asked to play with nothing loaded (the app was closed): start the last book again,
   * from the download if there is one, otherwise as a new session on the server. Runs off the main thread.
   */
  fun resumeLast(): Boolean {
    val last = prefs.getString("last", null)?.let { JSONObject(it) } ?: return false
    val itemId = last.getString("itemId")
    val episodeId = last.optString("episodeId").takeIf { it.isNotEmpty() && it != "null" }
    val cover = last.optString("cover").takeIf { it.isNotEmpty() && it != "null" }
    val (b, startAt) = prepareItem(itemId, episodeId, cover, last.optDouble("time", 0.0)) ?: return false
    main.post {
      start(b, startAt, true, prefs.getFloat("rate", 1f).toDouble(), 1.0)
      rewindForPause()
    }
    return true
  }

  /**
   * A book ready to start, and where: a new session on the server (playing the download's files if it has one),
   * or the download on its own when the server can't be reached. Runs off the main thread.
   */
  fun prepareItem(itemId: String, episodeId: String?, cover: String?, fallbackTime: Double = 0.0): Pair<Book, Double>? {
    val key = if (episodeId != null) "$itemId:$episodeId" else itemId
    val server = server()
    val art = cover ?: server?.let { "$it/api/items/$itemId/cover?width=512" }
    val online = server?.let {
      try {
        val path = if (episodeId != null) "$itemId/play/$episodeId" else "$itemId/play"
        api("POST", "$it/api/items/$path", JSONObject()
          .put("deviceInfo", JSONObject().put("clientName", "Talevault Android").put("deviceId", prefs.getString("deviceId", "") ?: ""))
          .put("supportedMimeTypes", JSONArray(listOf("audio/mpeg", "audio/mp4", "audio/aac", "audio/flac", "audio/ogg", "audio/opus", "audio/x-m4b", "audio/webm", "audio/wav")))
          .put("mediaPlayer", "exoplayer").put("forceDirectPlay", true))
      } catch (e: IOException) {
        android.util.Log.w("ShelfPlayer", "Couldn't start a session for $key", e)
        null
      }
    }
    val b = online?.let { bookFromSession(it, server!!, art, key) } ?: localBook(key, art, null) ?: return null
    return b to (if (online != null) online.optDouble("currentTime", fallbackTime) else fallbackTime)
  }

  /** Start a book prepared by [prepareItem], at the saved speed. Main thread. */
  fun startPrepared(prepared: Pair<Book, Double>) =
    start(prepared.first, prepared.second, true, prefs.getFloat("rate", 1f).toDouble(), 1.0)
}
