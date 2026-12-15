package app.talevault

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class CheckArgs {
  lateinit var url: String
  lateinit var current: String
}

@InvokeArg
class OpenArgs {
  lateinit var url: String
}

/**
 * The Android half of the TaleVault app (see src/mobile.rs): the page's media state drives [PlaybackService], its
 * downloads drive [DownloadService], and [Updater] looks for new versions.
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

  private val updater = Updater(activity)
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
    if (action == "signOut") {
      ServerApi.signOut(activity.applicationContext)
      return invoke.resolve()
    }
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

  /** Android 13+ shows the download notification only once TaleVault may post notifications. Asked on the first download. */
  private fun askForNotifications() {
    if (askedNotifications || Build.VERSION.SDK_INT < 33) return
    askedNotifications = true
    if (ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      activity.runOnUiThread { ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7) }
    }
  }

  /** Opens the privacy policy in the browser. The address comes from src/lib.rs, not from the page. */
  @Command
  fun openUrl(invoke: Invoke) {
    val args = invoke.parseArgs(OpenArgs::class.java)
    try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(args.url)))
      invoke.resolve()
    } catch (e: ActivityNotFoundException) {
      invoke.reject("There's no browser to open ${args.url}")
    }
  }

  /** Where this build gets its updates is [Updater]'s business: GitHub builds have one, Google Play builds don't. */
  @Command
  fun checkUpdate(invoke: Invoke) {
    val args = invoke.parseArgs(CheckArgs::class.java)
    updater.check(args.url, args.current, invoke)
  }

  @Command
  fun installUpdate(invoke: Invoke) = updater.install(invoke)
}
