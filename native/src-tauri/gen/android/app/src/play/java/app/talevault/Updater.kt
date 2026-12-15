package app.talevault

import android.app.Activity
import app.tauri.plugin.Invoke

/** Google Play builds: Google Play updates the app, and doesn't allow it to update itself. */
@Suppress("UNUSED_PARAMETER")
class Updater(activity: Activity) {
  fun check(url: String, current: String, invoke: Invoke) = invoke.reject("Google Play updates this app.")

  fun install(invoke: Invoke) = invoke.reject("Google Play updates this app.")
}
