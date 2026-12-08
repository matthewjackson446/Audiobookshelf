package io.github.shelfclient

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.KeyEvent
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.media.app.NotificationCompat.MediaStyle
import java.net.URL
import kotlin.concurrent.thread

/**
 * Keeps Shelf playing in the background and shows what's playing in the notification shade and on the lock screen,
 * with play/pause, skip back/forward and seeking. The audio itself plays in the WebView; this service mirrors the
 * page's player state (sent through [ShelfPlugin.mediaState]) and sends the controls back to the page.
 */
class PlaybackService : Service() {
  companion object {
    private const val CHANNEL = "playback"
    private const val NOTIFICATION = 1
    private const val BACK = "skip_back"
    private const val FORWARD = "skip_forward"
    /** How long an interruption (a call, a notification sound) may last before Shelf stops holding on. */
    private const val INTERRUPTION_MS = 10 * 60 * 1000L
    private var state: MediaArgs? = null
    private var instance: PlaybackService? = null

    /**
     * Playing, or paused by a call or notification sound. While interrupted, the app must stay in the foreground:
     * otherwise Android freezes it (Samsung phones at once on the lock screen) and the WebView never hears that the
     * audio is free again, so it never resumes.
     */
    val isPlaying: Boolean get() = state?.let { it.playing || it.interrupted } == true

    fun update(context: Context, next: MediaArgs) {
      state = next
      val running = instance
      when {
        next.title == null -> context.stopService(Intent(context, PlaybackService::class.java))
        running != null -> running.refresh()
        next.playing || next.interrupted -> ContextCompat.startForegroundService(context, Intent(context, PlaybackService::class.java))
      }
    }
  }

  private lateinit var session: MediaSessionCompat
  private val main = Handler(Looper.getMainLooper())
  private var coverUrl: String? = null
  private var cover: Bitmap? = null
  private val giveUp = Runnable {
    state?.interrupted = false
    refresh()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
    session = MediaSessionCompat(this, "Shelf").apply {
      setCallback(object : MediaSessionCompat.Callback() {
        override fun onPlay() = ShelfPlugin.page("play()")
        override fun onPause() = ShelfPlugin.page("pause()")
        override fun onSkipToNext() = ShelfPlugin.page("skip(1)")
        override fun onSkipToPrevious() = ShelfPlugin.page("skip(-1)")
        override fun onFastForward() = ShelfPlugin.page("skip(1)")
        override fun onRewind() = ShelfPlugin.page("skip(-1)")
        override fun onSeekTo(pos: Long) = ShelfPlugin.page("seek(${pos / 1000.0})")
        override fun onStop() = ShelfPlugin.page("pause()")
        override fun onCustomAction(action: String, extras: android.os.Bundle?) {
          if (action == BACK) ShelfPlugin.page("skip(-1)") else if (action == FORWARD) ShelfPlugin.page("skip(1)")
        }

        // Headphone and car "next"/"previous" buttons skip forward/back. They aren't among the session's actions
        // (see refresh), so the default handling would ignore them.
        override fun onMediaButtonEvent(mediaButtonEvent: Intent): Boolean {
          val key = IntentCompat.getParcelableExtra(mediaButtonEvent, Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
          if (key?.action == KeyEvent.ACTION_DOWN) when (key.keyCode) {
            KeyEvent.KEYCODE_MEDIA_NEXT -> return true.also { ShelfPlugin.page("skip(1)") }
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> return true.also { ShelfPlugin.page("skip(-1)") }
          }
          return super.onMediaButtonEvent(mediaButtonEvent)
        }
      })
      setSessionActivity(openApp())
      isActive = true
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      "toggle" -> ShelfPlugin.page("toggle()")
      "back" -> ShelfPlugin.page("skip(-1)")
      "forward" -> ShelfPlugin.page("skip(1)")
    }
    refresh()
    return START_NOT_STICKY
  }

  /** Swiping Shelf away from recent apps ends the WebView, so there is nothing left to control. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    state = null
    stopSelf()
  }

  override fun onDestroy() {
    main.removeCallbacks(giveUp)
    session.isActive = false
    session.release()
    instance = null
    super.onDestroy()
  }

  fun refresh() {
    val s = state ?: return stopSelf()
    if (s.cover != coverUrl) loadCover(s.cover)
    val holding = s.playing || s.interrupted
    main.removeCallbacks(giveUp)
    if (!s.playing && s.interrupted) main.postDelayed(giveUp, INTERRUPTION_MS)

    session.setMetadata(
      MediaMetadataCompat.Builder()
        .putString(MediaMetadataCompat.METADATA_KEY_TITLE, s.title)
        .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, s.author)
        .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, (s.duration * 1000).toLong())
        .putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, cover)
        .build()
    )
    session.setPlaybackState(
      PlaybackStateCompat.Builder()
        // Skip back/forward are custom actions rather than previous/next track, so the lock screen and the
        // notification's media player show them with replay/forward arrows, as audiobook players do.
        .setActions(
          PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_FAST_FORWARD or PlaybackStateCompat.ACTION_REWIND or PlaybackStateCompat.ACTION_SEEK_TO
        )
        .addCustomAction(BACK, "Skip back", R.drawable.ic_skip_back)
        .addCustomAction(FORWARD, "Skip forward", R.drawable.ic_skip_forward)
        .setState(
          if (s.playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED,
          (s.position * 1000).toLong(),
          if (s.playing) s.rate.toFloat() else 0f
        )
        .build()
    )

    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_shelf)
      .setContentTitle(s.title)
      .setContentText(s.author)
      .setLargeIcon(cover)
      .setContentIntent(openApp())
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(true)
      .setOngoing(holding)
      .addAction(R.drawable.ic_skip_back, "Skip back", action("back"))
      .addAction(
        if (s.playing) R.drawable.ic_pause else R.drawable.ic_play,
        if (s.playing) "Pause" else "Play",
        action("toggle")
      )
      .addAction(R.drawable.ic_skip_forward, "Skip forward", action("forward"))
      .setStyle(MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
      .build()

    if (holding) {
      ServiceCompat.startForeground(
        this, NOTIFICATION, notification,
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
      )
    } else {
      // Paused: no longer pinned in the foreground (Android may close the app), but the controls stay to resume.
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
      try {
        NotificationManagerCompat.from(this).notify(NOTIFICATION, notification)
      } catch (_: SecurityException) {
        // Notifications turned off for Shelf.
      }
    }
  }

  private fun openApp(): PendingIntent =
    PendingIntent.getActivity(
      this, 0,
      Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

  private fun action(name: String): PendingIntent =
    PendingIntent.getService(
      this, name.hashCode(),
      Intent(this, PlaybackService::class.java).setAction(name),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

  private fun loadCover(url: String?) {
    coverUrl = url
    cover = null
    if (url == null) return
    thread {
      val bitmap = try {
        URL(url).openStream().use { BitmapFactory.decodeStream(it) }
      } catch (_: Exception) {
        null
      }
      main.post {
        if (coverUrl == url) {
          cover = bitmap
          refresh()
        }
      }
    }
  }
}
