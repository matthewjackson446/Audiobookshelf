package io.github.shelfclient

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.text.format.Formatter
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.InvokeArg

@InvokeArg
class DownloadItem {
  var key: String = ""
  var title: String? = null
  var received: Long = 0
  var total: Long = 0
}

@InvokeArg
class DownloadFinished {
  var title: String? = null
  var ok: Boolean = false
  var error: String? = null
}

@InvokeArg
class DownloadArgs {
  var items: Array<DownloadItem> = arrayOf()
  /** A download that just ended (left out when it was cancelled). */
  var finished: DownloadFinished? = null
}

/**
 * Shows downloads in progress as a notification with a progress bar and Cancel, and keeps Shelf running while
 * they finish when the app is in the background or the screen is off. The download itself runs in the page
 * (it saves into the WebView's storage); this service mirrors its progress, sent through [ShelfPlugin.downloadState].
 */
class DownloadService : Service() {
  companion object {
    private const val CHANNEL = "downloads"
    private const val NOTIFICATION = 2
    private var items: Array<DownloadItem> = arrayOf()
    private var instance: DownloadService? = null
    private var finishedId = 100

    val isRunning: Boolean get() = items.isNotEmpty()

    fun update(context: Context, args: DownloadArgs) {
      items = args.items
      args.finished?.let { notifyFinished(context, it) }
      val running = instance
      when {
        items.isEmpty() -> context.stopService(Intent(context, DownloadService::class.java))
        running != null -> running.refresh()
        else -> try {
          ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java))
        } catch (_: Exception) {
          // Android doesn't let a backgrounded app start a foreground service; the download carries on regardless.
        }
      }
    }

    private fun channel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW)
        channel.setShowBadge(false)
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
      }
    }

    private fun openApp(context: Context): PendingIntent =
      PendingIntent.getActivity(
        context, 0,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )

    private fun notifyFinished(context: Context, f: DownloadFinished) {
      channel(context)
      val n = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(if (f.ok) android.R.drawable.stat_sys_download_done else android.R.drawable.stat_notify_error)
        .setContentTitle(if (f.ok) "Downloaded" else "Download failed")
        .setContentText(if (f.ok) f.title else listOfNotNull(f.title, f.error).joinToString(": "))
        .setContentIntent(openApp(context))
        .setAutoCancel(true)
        .build()
      try {
        NotificationManagerCompat.from(context).notify(finishedId++, n)
      } catch (_: SecurityException) {
        // Notifications turned off for Shelf.
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    channel(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == "cancel") ShelfPlugin.page("cancelDownloads()")
    refresh()
    return START_NOT_STICKY
  }

  /** Android 15 limits background data transfers to 6 hours a day. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    instance = null
    super.onDestroy()
  }

  fun refresh() {
    val list = items
    if (list.isEmpty()) return stopSelf()
    val received = list.sumOf { it.received }
    val total = list.sumOf { it.total }
    val title = if (list.size == 1) list[0].title ?: "Downloading" else "${list.size} downloads"
    val size = { b: Long -> Formatter.formatShortFileSize(this, b) }
    val text = if (total > 0) "${size(received)} of ${size(total)}" else size(received)
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentTitle(title)
      .setContentText(text)
      .setSubText(if (total > 0) "${(received * 100 / total).coerceIn(0, 100)}%" else null)
      .setProgress(1000, if (total > 0) (received * 1000 / total).toInt().coerceIn(0, 1000) else 0, total <= 0)
      .setContentIntent(openApp(this))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .addAction(0, "Cancel", PendingIntent.getService(
        this, 1, Intent(this, DownloadService::class.java).setAction("cancel"),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      ))
      .build()
    ServiceCompat.startForeground(
      this, NOTIFICATION, notification,
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    )
  }
}
