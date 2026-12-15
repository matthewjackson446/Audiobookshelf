package app.talevault

import android.content.Context
import android.webkit.CookieManager
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Requests to the Talevault server from the native side (progress sync, starting a session to resume, downloads),
 * with the token the page last gave [ShelfPlayer]. An expired token is refreshed with the refresh-token cookie the
 * page's sign-in left in the WebView, as the page itself does, and the page is handed the new token.
 */
object ServerApi {
  private fun prefs(context: Context) = ShelfPlayer.prefs(context)

  fun server(context: Context): String? = prefs(context).getString("server", null)

  fun token(context: Context): String? = prefs(context).getString("token", null)

  /** Counts sign-outs, so a token refresh that was under way when the user signed out doesn't sign them back in. */
  @Volatile private var signOuts = 0

  /**
   * The page signed out: forget the token, and the refresh-token cookie too, which the server clears only when it can
   * be reached and which could otherwise fetch a new token.
   */
  fun signOut(context: Context) {
    signOuts++
    prefs(context).edit().remove("token").apply()
    val server = server(context) ?: return
    val cookies = CookieManager.getInstance()
    val secure = if (server.startsWith("https")) "; Secure" else ""
    cookies.setCookie(server, "refresh_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0$secure")
    cookies.flush()
  }

  fun setToken(context: Context, token: String, server: String? = null) {
    val edit = prefs(context).edit().putString("token", token)
    if (server != null) edit.putString("server", server.trimEnd('/'))
    edit.apply()
  }

  fun api(context: Context, method: String, url: String, body: JSONObject?): JSONObject? =
    text(context, method, url, body).takeIf { it.trim().startsWith("{") }?.let { JSONObject(it) }

  /** The answer as text: for the few calls that answer with a list rather than an object. */
  fun text(context: Context, method: String, url: String, body: JSONObject?): String {
    var res = send(method, url, body, token(context))
    if (res.first == 401) {
      val fresh = refreshToken(context) ?: throw IOException("Signed out")
      res = send(method, url, body, fresh)
    }
    if (res.first !in 200..299) throw IOException("HTTP ${res.first}")
    return res.second
  }

  private fun send(method: String, url: String, body: JSONObject?, token: String?): Pair<Int, String> {
    val c = URL(url).openConnection() as HttpURLConnection
    c.requestMethod = method
    c.connectTimeout = 15000
    c.readTimeout = 30000
    c.setRequestProperty("User-Agent", "Talevault-Android")
    if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
    if (body != null) {
      c.doOutput = true
      c.setRequestProperty("Content-Type", "application/json")
      c.outputStream.use { it.write(body.toString().toByteArray()) }
    }
    val code = c.responseCode
    val text = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
    return code to text
  }

  @Synchronized
  fun refreshToken(context: Context): String? {
    val server = server(context) ?: return null
    val cookies = CookieManager.getInstance().getCookie(server) ?: return null
    val refresh = cookies.split(';').map { it.trim() }.firstOrNull { it.startsWith("refresh_token=") }?.substringAfter('=') ?: return null
    val before = signOuts
    val c = URL("$server/auth/refresh").openConnection() as HttpURLConnection
    c.requestMethod = "POST"
    c.connectTimeout = 15000
    c.readTimeout = 30000
    c.setRequestProperty("User-Agent", "Talevault-Android")
    c.setRequestProperty("x-refresh-token", refresh)
    if (c.responseCode !in 200..299) return null
    val user = JSONObject(c.inputStream.bufferedReader().use { it.readText() }).optJSONObject("user") ?: return null
    val access = user.optString("accessToken").ifEmpty { return null }
    if (signOuts != before) return null
    // The server turns the refresh token over: keep the new one where the page's sign-in keeps it.
    user.optString("refreshToken").takeIf { it.isNotEmpty() && it != "null" }?.let {
      val secure = if (server.startsWith("https")) "; Secure" else ""
      CookieManager.getInstance().setCookie(server, "refresh_token=$it; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000$secure")
      CookieManager.getInstance().flush()
    }
    setToken(context, access)
    ShelfPlugin.page("nativeToken(${JSONObject.quote(access)})")
    return access
  }
}
