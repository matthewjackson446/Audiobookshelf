package io.github.shelfclient

import org.json.JSONArray
import org.json.JSONObject

/** One audio file of a book: where it starts in the book, and where it is. */
class Track(val index: Int, val startOffset: Double, val duration: Double, val uri: String)

class Chapter(val title: String, val start: Double, val end: Double)

/**
 * What is loaded: a listening session on the server (or a local one for a download played offline), its files
 * and chapters. [session] is the session as the server sent it, so the page can pick it up after the service
 * started it on its own (resuming from headphones with the app closed).
 */
class Book(
  val sessionId: String,
  val itemId: String,
  val episodeId: String?,
  val title: String,
  val author: String,
  val cover: String?,
  val duration: Double,
  val tracks: List<Track>,
  val chapters: List<Chapter>,
  val session: JSONObject?,
  val downloadKey: String?
) {
  val isLocal get() = sessionId.startsWith("local:")
  val key get() = if (episodeId != null) "$itemId:$episodeId" else itemId
  /** Plays from the server's session rather than from files on the phone. */
  val streamed get() = !isLocal && tracks.any { !it.uri.startsWith("file:") }
  fun chapterAt(time: Double) = chapters.firstOrNull { time >= it.start && time < it.end }
}

/** The two lines the lock screen and the car show: [title] over [subtitle]; [artist] is the phone's second line. */
class NowPlaying(val title: String, val subtitle: String, val artist: String)

/**
 * The native player's decisions, kept apart from Android so the unit tests can check them: rewinding on resume,
 * when to sync, the sleep timer, what the lock screen and car show, the car's buttons and where tracks stream from.
 */
object PlayerRules {
  /** Seconds to go back when resuming after a pause this many seconds long (as the page's resumeRewind). */
  fun resumeRewind(pausedFor: Double) = when {
    pausedFor < 10 -> 0.0
    pausedFor < 5 * 60 -> 3.0
    pausedFor < 60 * 60 -> 10.0
    else -> 30.0
  }

  /** Where to resume after going [back] seconds from [now]: never before the chapter's start or the book's. */
  fun rewindTarget(now: Double, back: Double, chapterStart: Double?) =
    maxOf(now - back, minOf(chapterStart ?: 0.0, now), 0.0)

  /**
   * After the stream failed with this HTTP status, open a new session on the server and carry on: the old one is
   * gone (404, or 400/403/410 from servers that answer differently) or the token in its requests expired (401).
   * Only once until it plays again, so a server that keeps refusing ends in an error rather than a loop.
   */
  fun reopenAfterError(status: Int?, streamed: Boolean, alreadyReopened: Boolean) =
    streamed && !alreadyReopened && status in setOf(400, 401, 403, 404, 410)

  /** Progress is synced first after 20 s of listening, then every 10 s, as the official apps do. */
  fun syncDue(listened: Double, syncedBefore: Boolean) = listened >= (if (syncedBefore) 10 else 20)

  /** Seconds left on the sleep timer: counted down while playing, or until the chapter ends at this speed. */
  fun sleepRemaining(left: Double?, chapterEnd: Double?, time: Double, speed: Double): Double? =
    left ?: chapterEnd?.let { (it - time) / speed }

  /** The timer fades the volume out over its last 10 seconds. */
  fun sleepVolume(remaining: Double) = (remaining / 10).coerceIn(0.0, 1.0).toFloat()

  /** Whether the timer has run out and playback should pause. */
  fun sleepExpired(remaining: Double) = remaining <= 0.5

  /** A shake near the end: the timer's own length again, or 10 minutes for "end of chapter"; null with no timer. */
  fun extendedSleep(left: Double?, chapterEnd: Double?, length: Double): Double? = when {
    left == null && chapterEnd == null -> null
    left != null && length > 0 -> length
    else -> 10 * 60.0
  }

  /** The sleep timer as the car's button shows it, or null when it's off. */
  fun sleepLabel(left: Double?, chapterEnd: Double?, length: Double): String? = when {
    chapterEnd != null -> "Sleep: end of chapter"
    left != null -> "Sleep: ${(length / 60).toInt()} min"
    else -> null
  }

  /** The book is the title with the chapter under it; a book without chapters shows its author instead. */
  fun nowPlaying(bookTitle: String, author: String, chapterTitle: String?): NowPlaying {
    val chapter = chapterTitle?.ifEmpty { null }
    return NowPlaying(
      bookTitle,
      chapter ?: author,
      if (chapter != null) listOf(chapter, author).filter { it.isNotEmpty() }.joinToString(" · ") else author
    )
  }

  /** The car's speed button: 1× up to 2×, then 0.8×, then back to 1×. An unlisted speed goes to 1×. */
  val SPEEDS = listOf(1.0, 1.25, 1.5, 1.75, 2.0, 0.8)

  fun nextSpeed(now: Double): Double {
    val i = SPEEDS.indexOfFirst { Math.abs(it - now) < 0.01 }
    return SPEEDS[(i + 1) % SPEEDS.size]
  }

  fun formatRate(r: Double) =
    (if (r % 1.0 == 0.0) "%.0f" else if ((r * 10) % 1.0 == 0.0) "%.1f" else "%.2f").format(java.util.Locale.ROOT, r) + "×"

  /** The car's sleep button: off → 15 → 30 → 60 minutes → end of chapter (-1) → off (null). */
  val SLEEPS = listOf(15, 30, 60, -1)

  /** The step after [step] (an index into [SLEEPS], -1 for off); a timer that ran out starts again at 15. */
  fun nextSleepStep(step: Int, timerOn: Boolean): Int {
    val next = if (!timerOn) 0 else step + 1
    return if (next >= SLEEPS.size) -1 else next
  }

  /** "item:<itemId>" or "item:<itemId>:<episodeId>" from the car's lists, as (itemId, episodeId). */
  fun parseItemId(mediaId: String): Pair<String, String?>? {
    if (!mediaId.startsWith("item:")) return null
    val parts = mediaId.removePrefix("item:").split(":")
    return parts[0].takeIf { it.isNotEmpty() }?.let { it to parts.getOrNull(1)?.ifEmpty { null } }
  }

  /** Where a session's track plays from: the downloaded file, the server's HLS stream, or the session's track URL. */
  fun trackUri(server: String, sessionId: String, index: Int, contentUrl: String, downloaded: String?) = when {
    downloaded != null -> downloaded
    contentUrl.startsWith("/hls") -> server + contentUrl
    else -> "$server/public/session/$sessionId/track/$index"
  }

  /** The body of a session sync. */
  fun syncBody(time: Double, listened: Int, duration: Double): JSONObject =
    JSONObject().put("currentTime", time).put("timeListened", listened).put("duration", duration)

  /** Progress that couldn't be sent, added to what's already waiting (one entry per book or episode). */
  fun addPending(pending: String?, b: Book, time: Double, finished: Boolean, now: Long): String {
    val all = JSONObject(pending ?: "{}")
    all.put(b.key, JSONObject().put("itemId", b.itemId).put("episodeId", b.episodeId ?: JSONObject.NULL)
      .put("currentTime", time).put("duration", b.duration).put("isFinished", finished).put("lastUpdate", now))
    return all.toString()
  }
}

fun jsonList(a: JSONArray?): List<JSONObject> = if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optJSONObject(it) }

/** A download key as a folder name. */
fun safe(key: String) = key.replace(Regex("[^A-Za-z0-9._-]"), "_")
