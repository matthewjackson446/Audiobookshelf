package app.talevault

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaLibraryService.MediaLibrarySession

/**
 * Plays Talevault's audio ([ShelfPlayer]) in the background, with the notification, lock screen, headphone and car
 * controls of a Media3 media session. Skip back and forward sit either side of play/pause, as in audiobook apps.
 *
 * With the app closed, a headphone or car "play" (or the media card Android keeps after playback) starts the
 * service again: playback resumption plays the last book from where it was left. Android Auto browses and plays
 * Talevault through the same session, as a media library ([ShelfLibrary]).
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {
  companion object {
    private var instance: PlaybackService? = null

    /** Something is playing or loaded: the app must keep running when it leaves the screen. */
    val isPlaying: Boolean get() = ShelfPlayer.current?.book != null

    /** The page loaded a book: make sure the service (and so the notification) is running. */
    fun ensureRunning(context: Context) {
      if (instance != null) return
      try {
        // A plain start: Media3 moves the service to the foreground itself once something plays (see addSession).
        context.startService(Intent(context, PlaybackService::class.java))
      } catch (_: IllegalStateException) {
        // Not allowed from the background; the page is on screen whenever it loads a book, so this is rare.
      }
    }

    /** The player was closed: nothing to show any more. */
    fun stopIfIdle(context: Context) {
      if (ShelfPlayer.current?.book == null) instance?.stopSelf()
    }

    /** The page's player, creating it (and the service with it) if needed. Main thread only. */
    fun player(context: Context): ShelfPlayer = ShelfPlayer.current ?: ShelfPlayer(context.applicationContext)
  }

  private var session: MediaLibrarySession? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    val shelf = player(this)
    val library = ShelfLibrary(this, shelf)
    session = MediaLibrarySession.Builder(this, shelf.player, library)
      .setId("shelf")
      .setSessionActivity(
        PendingIntent.getActivity(
          this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
      )
      .setMediaButtonPreferences(library.buttons())
      // Controllers work the position out from the play state themselves. Re-sending it every 3 seconds also
      // made Android Automotive close its row of extra buttons (sleep, bookmark) while a book played.
      .setPeriodicPositionUpdateEnabled(false)
      .build()
    library.session = session
    shelf.onControlsChanged = { library.refreshButtons() }
    setMediaNotificationProvider(DefaultMediaNotificationProvider.Builder(this).build().apply { setSmallIcon(R.drawable.ic_stat_talevault) })
    // Media3 only shows the notification and moves the service to the foreground for sessions it knows about. A
    // session returned from onGetSession is added when a controller (headphones, the car) first connects, but a
    // book started in the app has none, so without this it would play as a background service, which Android
    // freezes or stops soon after the app leaves the screen.
    addSession(session!!)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

  /** Swiped away from recent apps while paused: nothing is left to resume until the next play. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    val player = session?.player
    if (player == null || !player.playWhenReady || player.mediaItemCount == 0) stopSelf()
  }

  override fun onDestroy() {
    ShelfPlayer.current?.onControlsChanged = null
    session?.run {
      player.let { ShelfPlayer.current?.release() }
      release()
    }
    session = null
    instance = null
    ShelfWidget.update(this) // nothing is loaded any more: the widget offers the last book
    super.onDestroy()
  }
}
