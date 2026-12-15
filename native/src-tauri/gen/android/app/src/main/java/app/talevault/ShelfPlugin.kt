package app.talevault

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

@InvokeArg
class CheckArgs {
  lateinit var url: String
  lateinit var current: String
}

/**
 * The Android half of the Talevault app (see src/mobile.rs): the page's media state drives [PlaybackService], its
 * downloads drive [DownloadService], and the
 * self-updater checks the release feed (latest.json) and hands a newer APK to the system installer. Android only
 * installs it if it is signed with the same key as the installed app.
 */
@TauriPlugin
class ShelfPlugin(private val activity: Activity) : Plugin(activity) {
  companion object {
    private var webView: WebView? = null

    /** Run a `window.shelfDesktop` method in the page (from the media notification and lock screen). */
    fun page(call: String) {
      val w = webView ?: return
      w.post { w.evaluateJavascript("window.shelfDesktop && window.shelfDesktop.$call", null) }
    }
  }

  private var pendingApk: String? = null
  private var askedNotifications = false

  override fun load(webView: WebView) {
    ShelfPlugin.webView = webView
  }

  /** From pages before the app had its own player: they play in the WebView, which no longer gets a service. */
  @Command
  fun mediaState(invoke: Invoke) = invoke.resolve()

  /** The page drives [ShelfPlayer]: everything runs on the main thread, where ExoPlayer lives. */
  @Command
  fun player(invoke: Invoke) {
    val all = invoke.getArgs()
    val action = all.getString("action")
    val args = all.getJSObject("args") ?: JSObject()
    activity.runOnUiThread {
      try {
        val p = PlaybackService.player(activity.applicationContext)
        val result = JSObject()
        when (action) {
          "load" -> p.load(args)
          "play" -> p.play()
          "pause" -> p.pause()
          "seek" -> p.seek(args.getDouble("time"))
          "skip" -> p.skip(args.getDouble("seconds"))
          "rate" -> p.setRate(args.getDouble("rate"))
          "boost" -> p.setBoost(args.getDouble("level"))
          "settings" -> p.settings(args)
          "sleep" -> p.setSleep(if (args.has("minutes") && !args.isNull("minutes")) args.getDouble("minutes") else null, args.optBoolean("chapter"))
          "extendSleep" -> p.extendSleep()
          "stop" -> p.stop()
          "token" -> p.setToken(args.getString("token"), args.optString("server").ifEmpty { null })
          "state" -> {
            result.put("state", p.state())
            p.sessionJson()?.let { result.put("session", it) }
          }
          "takePending" -> result.put("pending", p.takePending())
          else -> return@runOnUiThread invoke.reject("Unknown player action $action")
        }
        invoke.resolve(result)
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString())
      }
    }
  }

  /** Audio downloads into the app's storage ([Downloader]). */
  @Command
  fun download(invoke: Invoke) {
    val all = invoke.getArgs()
    val action = all.getString("action")
    val args = all.getJSObject("args") ?: JSObject()
    val context = activity.applicationContext
    try {
      val result = JSObject()
      when (action) {
        "start" -> {
          args.optString("token").takeIf { it.isNotEmpty() }?.let { ServerApi.setToken(context, it, args.optString("server").ifEmpty { null }) }
          Downloader.start(context, args)
        }
        "cancel" -> Downloader.cancel(args.getString("key"))
        "delete" -> Downloader.delete(context, args.getString("key"))
        "list" -> result.put("keys", Downloader.list(context))
        else -> return invoke.reject("Unknown download action $action")
      }
      invoke.resolve(result)
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.toString())
    }
  }

  @Command
  fun downloadState(invoke: Invoke) {
    val args = invoke.parseArgs(DownloadArgs::class.java)
    if (args.items.isNotEmpty()) askForNotifications()
    DownloadService.update(activity.applicationContext, args)
    invoke.resolve()
  }

  /** Android 13+ shows the download notification only once Talevault may post notifications. Asked on the first download. */
  private fun askForNotifications() {
    if (askedNotifications || Build.VERSION.SDK_INT < 33) return
    askedNotifications = true
    if (ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      activity.runOnUiThread { ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7) }
    }
  }

  @Command
  fun checkUpdate(invoke: Invoke) {
    val args = invoke.parseArgs(CheckArgs::class.java)
    thread {
      try {
        val feed = JSONObject(get(args.url).bufferedReader().use { it.readText() })
        val version = feed.getString("version").removePrefix("v")
        val apk = feed.optJSONObject("android")?.optString("url")
        val result = JSObject()
        if (!apk.isNullOrEmpty() && newer(version, args.current)) {
          pendingApk = apk
          result.put("version", version)
          result.put("notes", feed.optString("notes", ""))
        }
        invoke.resolve(result)
      } catch (e: Exception) {
        invoke.reject("Couldn't check for updates: ${e.message}")
      }
    }
  }

  @Command
  fun installUpdate(invoke: Invoke) {
    val url = pendingApk ?: return invoke.reject("No update to install.")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
      // Android asks once per app: "Allow from this source". The page asks the user to tap Update again.
      activity.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
      )
      return invoke.reject("Allow Talevault to install updates, then tap Update again.")
    }
    thread {
      try {
        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        val file = File(dir, "talevault.apk")
        get(url).use { input -> file.outputStream().use { input.copyTo(it) } }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, "application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.runOnUiThread { activity.startActivity(intent) }
        invoke.resolve()
      } catch (e: Exception) {
        invoke.reject("Couldn't download the update: ${e.message}")
      }
    }
  }

  /** GET following redirects (GitHub release downloads redirect to a CDN). */
  private fun get(url: String): java.io.InputStream {
    var target = URL(url)
    repeat(5) {
      val c = target.openConnection() as HttpURLConnection
      c.instanceFollowRedirects = false
      c.connectTimeout = 15000
      c.readTimeout = 30000
      c.setRequestProperty("User-Agent", "Talevault-Android")
      when (c.responseCode) {
        in 200..299 -> return c.inputStream
        301, 302, 303, 307, 308 -> target = URL(target, c.getHeaderField("Location"))
        else -> throw java.io.IOException("HTTP ${c.responseCode}")
      }
    }
    throw java.io.IOException("Too many redirects")
  }

  /** "1.2.10" > "1.2.9". */
  private fun newer(a: String, b: String): Boolean {
    val x = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
    val y = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
    for (i in 0 until maxOf(x.size, y.size)) {
      val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
      if (d != 0) return d > 0
    }
    return false
  }
}
