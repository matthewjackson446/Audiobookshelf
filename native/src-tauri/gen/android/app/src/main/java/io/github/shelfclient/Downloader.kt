package io.github.shelfclient

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * Saves a book's audio files into the app's storage (files/downloads/<key>/<track index>), with the book's details
 * beside them (meta.json), so [ShelfPlayer] can play them with the server out of reach or the app closed. The page
 * keeps its list of downloads and the progress notification ([DownloadService]); progress reaches it through
 * `window.shelfDesktop.nativeDownload`. A finished download has a `.done` file.
 */
object Downloader {
  private val cancelled = ConcurrentHashMap.newKeySet<String>()
  private val running = ConcurrentHashMap.newKeySet<String>()

  fun dir(context: Context, key: String) = File(ShelfPlayer.downloadsDir(context), safe(key))

  fun isDone(context: Context, key: String) = File(dir(context, key), ".done").exists()

  /** Keys of the finished downloads on the phone. */
  fun list(context: Context): JSONArray {
    val out = JSONArray()
    ShelfPlayer.downloadsDir(context).listFiles()?.forEach { d ->
      val meta = File(d, "meta.json")
      if (File(d, ".done").exists() && meta.exists()) out.put(JSONObject(meta.readText()).optString("key"))
    }
    return out
  }

  /**
   * Fetch each track with the saved token (refreshed through [ShelfPlayer.api]'s refresh when it has expired).
   * args: key, tracks [{index, url}], meta (the book's details, stored as meta.json).
   */
  fun start(context: Context, args: JSONObject) {
    val key = args.getString("key")
    if (!running.add(key)) return
    cancelled.remove(key)
    val tracks = jsonList(args.optJSONArray("tracks"))
    val meta = args.getJSONObject("meta").put("key", key)
    val target = dir(context, key)
    thread(name = "download-$key") {
      var received = 0L
      var lastReport = 0L
      fun report(extra: JSONObject.() -> Unit = {}) {
        ShelfPlugin.page("nativeDownload(${JSONObject().put("key", key).put("received", received).apply(extra)})")
      }
      try {
        target.deleteRecursively()
        target.mkdirs()
        for (t in tracks) {
          val file = File(target, "${t.getInt("index")}")
          val part = File(target, "${t.getInt("index")}.part")
          open(context, t.getString("url")).use { input ->
            part.outputStream().use { out ->
              val buf = ByteArray(256 * 1024)
              while (true) {
                if (key in cancelled) throw InterruptedException()
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                received += n
                val now = System.currentTimeMillis()
                if (now - lastReport > 500) {
                  lastReport = now
                  report()
                }
              }
            }
          }
          if (!part.renameTo(file)) throw IOException("Couldn't save the file.")
        }
        File(target, "meta.json").writeText(meta.toString())
        File(target, ".done").writeText("")
        report { put("done", true) }
      } catch (e: InterruptedException) {
        target.deleteRecursively()
        report { put("cancelled", true) }
      } catch (e: Exception) {
        target.deleteRecursively()
        report { put("error", e.message ?: "Download failed") }
      } finally {
        running.remove(key)
        cancelled.remove(key)
      }
    }
  }

  private fun open(context: Context, url: String): java.io.InputStream {
    fun connect(token: String?): HttpURLConnection {
      val c = URL(url).openConnection() as HttpURLConnection
      c.connectTimeout = 15000
      c.readTimeout = 60000
      c.setRequestProperty("User-Agent", "Shelf-Android")
      if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
      return c
    }
    var c = connect(ServerApi.token(context))
    if (c.responseCode == 401) {
      val fresh = ServerApi.refreshToken(context) ?: throw IOException("Signed out")
      c = connect(fresh)
    }
    if (c.responseCode !in 200..299) throw IOException("Download failed (${c.responseCode})")
    return c.inputStream
  }

  fun cancel(key: String) {
    if (key in running) cancelled.add(key)
  }

  fun delete(context: Context, key: String) {
    cancel(key)
    dir(context, key).deleteRecursively()
  }
}
