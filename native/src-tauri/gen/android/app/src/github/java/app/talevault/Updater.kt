package app.talevault

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * The self-updater, in builds published on GitHub only: checks the release feed (latest.json) and hands a newer APK to
 * the system installer. Android only installs it if it is signed with the same key as the installed app.
 *
 * Google Play doesn't allow apps to update themselves, so its builds have src/play's Updater instead.
 */
class Updater(private val activity: Activity) {
  private var pendingApk: String? = null

  fun check(url: String, current: String, invoke: Invoke) {
    thread {
      try {
        val feed = JSONObject(get(url).bufferedReader().use { it.readText() })
        val version = feed.getString("version").removePrefix("v")
        val apk = feed.optJSONObject("android")?.optString("url")
        val result = JSObject()
        if (!apk.isNullOrEmpty() && newer(version, current)) {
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

  fun install(invoke: Invoke) {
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
