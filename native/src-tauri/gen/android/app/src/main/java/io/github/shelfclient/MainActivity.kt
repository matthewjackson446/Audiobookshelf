package io.github.shelfclient

import android.graphics.Color
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    // Shelf is always dark, so the status and navigation bar icons are light.
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // Keep the page clear of the status bar, navigation bar, display cutouts and keyboard (the window draws
    // edge to edge, and Android's WebView doesn't report those insets to CSS).
    val content = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      v.updatePadding(left = bars.left, top = bars.top, right = bars.right, bottom = bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    content.setBackgroundColor(0xFF0E0E10.toInt())
    ViewCompat.requestApplyInsets(content)
  }

  override fun onPause() {
    super.onPause()
    // WryActivity pauses the WebView when the app leaves the screen, which would stop the audio. While something
    // is playing or downloading, a foreground service keeps the app alive and the WebView must keep running.
    if (PlaybackService.isPlaying || DownloadService.isRunning) webView?.onResume()
  }
}
