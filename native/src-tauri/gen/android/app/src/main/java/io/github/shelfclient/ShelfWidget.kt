package io.github.shelfclient

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.SizeF
import android.view.KeyEvent
import android.widget.RemoteViews
import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaButtonReceiver
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * Shelf's home screen widget (designed in Shelf.pen, "Android · Widgets"): the book playing in [ShelfPlayer], its
 * chapter, cover and controls; with nothing loaded, the last book, to carry on with one tap. 4×1 by default, 4×2
 * when made taller.
 *
 * Play goes through Media3's media button receiver, the same way as a headphone button, so it works with the app
 * closed: the service starts and plays the last book again (playback resumption). The skips act on the player
 * directly, and are only shown while a book is loaded.
 */
@OptIn(UnstableApi::class)
class ShelfWidget : AppWidgetProvider() {
  companion object {
    private const val ACTION = "io.github.shelfclient.WIDGET"
    private const val SKIP = "skip"
    private const val TOGGLE = "toggle"
    private const val ACCENT = 0xFFF5B041.toInt()
    private const val ON_ACCENT = 0xFF16120A.toInt()

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private var shown: String? = null
    private var shownAt = 0L
    private val fetching = mutableSetOf<String>()

    /** What the widget shows, so it is only redrawn when that changes. */
    private class Content(
      val key: String?,
      val title: String,
      val author: String,
      val chapter: String?,
      val left: String?,
      val progress: Int,
      val playing: Boolean,
      val loaded: Boolean,
      val itemId: String?,
      val cover: String?
    ) {
      /** Everything but the progress bar, which is redrawn at most every 15 seconds. */
      val signature get() = "$key|$title|$chapter|$left|$playing|$loaded"
    }

    /** Redraw every Shelf widget, if what it shows has changed (or always, with [force]). Main thread. */
    fun update(context: Context, force: Boolean = false) {
      val app = context.applicationContext
      val manager = AppWidgetManager.getInstance(app)
      val ids = manager.getAppWidgetIds(ComponentName(app, ShelfWidget::class.java))
      if (ids.isEmpty()) return
      val c = content(app)
      val now = System.currentTimeMillis()
      if (!force && c.signature == shown && (!c.playing || now - shownAt < 15_000)) return
      shown = c.signature
      shownAt = now
      for (id in ids) manager.updateAppWidget(id, views(app, c, manager.getAppWidgetOptions(id)))
    }

    private fun content(context: Context): Content {
      val p = ShelfPlayer.current
      val b = p?.book
      if (p != null && b != null) {
        val time = p.time()
        val speed = p.exo.playbackParameters.speed.toDouble().coerceAtLeast(0.1)
        val ch = b.chapterAt(time)
        val start = ch?.start ?: 0.0
        val end = ch?.end ?: b.duration
        val progress = if (end > start) (((time - start) / (end - start)) * 1000).roundToInt().coerceIn(0, 1000) else 0
        val left = ((end - time) / speed / 60).roundToInt().coerceAtLeast(0)
        return Content(
          b.key, b.title, b.author, ch?.title?.ifEmpty { null }, if (left < 1) "under a minute left" else "${left}m left",
          progress, p.exo.playWhenReady && p.exo.playbackState != Player.STATE_ENDED,
          true, b.itemId, b.cover
        )
      }
      val last = ShelfPlayer.prefs(context).getString("last", null)?.let { JSONObject(it) }
      return if (last == null) Content(null, "Shelf", "Nothing playing", null, null, 0, false, false, null, null)
      else Content(
        null, last.optString("title"), last.optString("author"), null, null, 0, false, false,
        last.optString("itemId"), last.optString("cover").takeIf { it.isNotEmpty() && it != "null" }
      )
    }

    private fun views(context: Context, c: Content, options: Bundle?): RemoteViews {
      val small = fill(context, RemoteViews(context.packageName, R.layout.widget_small), c, large = false)
      val large = fill(context, RemoteViews(context.packageName, R.layout.widget_large), c, large = true)
      if (Build.VERSION.SDK_INT >= 31) return RemoteViews(mapOf(SizeF(180f, 40f) to small, SizeF(250f, 110f) to large))
      // Older Android: pick by the height the launcher gives the widget.
      val height = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) ?: 0
      return if (height >= 110) large else small
    }

    private fun fill(context: Context, v: RemoteViews, c: Content, large: Boolean): RemoteViews {
      val player = ShelfPlayer.current
      v.setTextViewText(R.id.title, c.title)
      if (large) {
        v.setTextViewText(R.id.hint, if (c.loaded) c.chapter ?: c.left ?: "" else "Continue listening")
        v.setTextColor(R.id.hint, if (c.loaded) ACCENT else 0xFF6B6B76.toInt())
        v.setTextViewText(R.id.subtitle, c.author)
        v.setViewVisibility(R.id.progress, if (c.loaded) android.view.View.VISIBLE else android.view.View.INVISIBLE)
        v.setProgressBar(R.id.progress, 1000, c.progress, false)
        v.setViewVisibility(R.id.skip_forward, if (c.loaded) android.view.View.VISIBLE else android.view.View.INVISIBLE)
        v.setTextViewText(R.id.skip_forward_label, "${player?.skipForward ?: 30}")
        v.setOnClickPendingIntent(R.id.skip_forward, skip(context, 1))
      } else {
        v.setViewVisibility(R.id.hint, if (c.loaded) android.view.View.GONE else android.view.View.VISIBLE)
        v.setTextViewText(R.id.subtitle, if (c.loaded) listOfNotNull(c.chapter, c.left).joinToString(" · ") else c.author)
      }
      v.setViewVisibility(R.id.skip_back, if (c.loaded) android.view.View.VISIBLE else if (large) android.view.View.INVISIBLE else android.view.View.GONE)
      v.setTextViewText(R.id.skip_back_label, "${player?.skipBack ?: 10}")
      v.setOnClickPendingIntent(R.id.skip_back, skip(context, -1))

      v.setImageViewResource(R.id.play, if (c.playing) R.drawable.ic_pause else R.drawable.ic_play)
      v.setInt(R.id.play, "setColorFilter", ON_ACCENT)
      v.setContentDescription(R.id.play, if (c.playing) "Pause" else "Play")
      // A loaded book is played and paused directly; with nothing loaded (the app may be closed), play goes through
      // Media3's media button receiver, which starts the service and resumes the last book.
      v.setOnClickPendingIntent(R.id.play, if (c.loaded) toggle(context) else mediaButton(context, KeyEvent.KEYCODE_MEDIA_PLAY))

      val cover = c.itemId?.let { coverFile(context, it) }
      if (cover != null && cover.exists()) v.setImageViewBitmap(R.id.cover, BitmapFactory.decodeFile(cover.path))
      else {
        v.setImageViewResource(R.id.cover, R.mipmap.ic_launcher)
        if (c.itemId != null && c.cover != null) fetchCover(context, c.itemId, c.cover)
      }
      v.setOnClickPendingIntent(R.id.root, openApp(context))
      return v
    }

    private fun mediaButton(context: Context, code: Int): PendingIntent {
      val intent = Intent(Intent.ACTION_MEDIA_BUTTON)
        .setComponent(ComponentName(context, MediaButtonReceiver::class.java))
        .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, code))
      return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun toggle(context: Context): PendingIntent {
      val intent = Intent(context, ShelfWidget::class.java).setAction(ACTION).putExtra(TOGGLE, true)
      return PendingIntent.getBroadcast(context, 99, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun skip(context: Context, direction: Int): PendingIntent {
      val intent = Intent(context, ShelfWidget::class.java).setAction(ACTION).putExtra(SKIP, direction)
      return PendingIntent.getBroadcast(context, 100 + direction, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun openApp(context: Context): PendingIntent {
      val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      return PendingIntent.getActivity(context, 200, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    // ---- Covers: fetched once with the saved token, kept small and rounded in the app's cache ----

    private fun coverFile(context: Context, itemId: String) = File(File(context.cacheDir, "widget-covers"), "${safe(itemId)}.png")

    private fun fetchCover(context: Context, itemId: String, url: String) {
      synchronized(fetching) { if (!fetching.add(itemId)) return }
      io.execute {
        try {
          val c = URL(url).openConnection() as HttpURLConnection
          c.connectTimeout = 15000
          c.readTimeout = 30000
          c.setRequestProperty("User-Agent", "Shelf-Android")
          ServerApi.token(context)?.let { c.setRequestProperty("Authorization", "Bearer $it") }
          if (c.responseCode in 200..299) {
            val src = c.inputStream.use { BitmapFactory.decodeStream(it) }
            if (src != null) {
              val file = coverFile(context, itemId)
              file.parentFile?.mkdirs()
              file.outputStream().use { rounded(src, 240).compress(Bitmap.CompressFormat.PNG, 100, it) }
              main.post { update(context, force = true) }
            }
          }
        } catch (_: Exception) {
          // Offline or no cover: the app icon stays.
        } finally {
          synchronized(fetching) { fetching.remove(itemId) }
        }
      }
    }

    /** A square, centre-cropped copy with rounded corners (widgets can't clip an image themselves on older Android). */
    private fun rounded(src: Bitmap, size: Int): Bitmap {
      val side = minOf(src.width, src.height)
      val square = Bitmap.createBitmap(src, (src.width - side) / 2, (src.height - side) / 2, side, side)
      val scaled = Bitmap.createScaledBitmap(square, size, size, true)
      val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(out)
      val paint = Paint(Paint.ANTI_ALIAS_FLAG)
      val radius = size * 0.1f
      canvas.drawRoundRect(RectF(0f, 0f, size.toFloat(), size.toFloat()), radius, radius, paint)
      paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
      canvas.drawBitmap(scaled, 0f, 0f, paint)
      return out
    }
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = update(context, force = true)

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    update(context, force = true)

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    if (intent.action != ACTION) return
    val p = ShelfPlayer.current
    if (p?.book == null) {
      // The app was closed without the widget hearing of it: play starts the last book, as with nothing loaded.
      if (intent.getBooleanExtra(TOGGLE, false)) {
        MediaButtonReceiver().onReceive(context, Intent(Intent.ACTION_MEDIA_BUTTON)
          .setComponent(ComponentName(context, MediaButtonReceiver::class.java))
          .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY)))
      }
      update(context, force = true)
      return
    }
    if (intent.getBooleanExtra(TOGGLE, false)) {
      if (p.exo.playWhenReady && p.exo.playbackState != Player.STATE_ENDED) p.pause() else p.play()
      return
    }
    val direction = intent.getIntExtra(SKIP, 0)
    if (direction < 0) p.skip(-p.skipBack.toDouble()) else if (direction > 0) p.skip(p.skipForward.toDouble())
  }
}
