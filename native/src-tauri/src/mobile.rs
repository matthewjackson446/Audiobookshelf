//! Android: the native half lives in Kotlin (gen/android/app/src/main/java/app/talevault/ShelfPlugin.kt):
//! a foreground media service with notification and lock-screen controls, and the APK self-updater.
//! This side registers that plugin and forwards the page's commands to it.

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Runtime,
};

use crate::{DownloadState, MediaState, State, UpdateInfo};

struct Native<R: Runtime>(PluginHandle<R>);

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("shelf")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.talevault", "ShelfPlugin")?;
            app.manage(Native(handle));
            Ok(())
        })
        .build()
}

fn native<R: Runtime>(app: &AppHandle<R>) -> &PluginHandle<R> {
    &app.state::<Native<R>>().inner().0
}

pub fn media_state<R: Runtime>(app: &AppHandle<R>, state: MediaState) {
    let _ = native(app).run_mobile_plugin::<serde_json::Value>("mediaState", state);
}

pub fn download_state<R: Runtime>(app: &AppHandle<R>, state: DownloadState) {
    let _ = native(app).run_mobile_plugin::<serde_json::Value>("downloadState", state);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckArgs {
    url: String,
    current: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckResult {
    version: Option<String>,
    notes: Option<String>,
}

pub async fn check_update<R: Runtime>(app: &AppHandle<R>) -> Result<Option<UpdateInfo>, String> {
    let url = app.state::<State>().update_url.clone().ok_or("This build doesn't update itself.")?;
    let args = CheckArgs { url: url.to_string(), current: app.package_info().version.to_string() };
    let result: CheckResult = native(app).run_mobile_plugin_async("checkUpdate", args).await.map_err(|e| e.to_string())?;
    Ok(result.version.map(|version| UpdateInfo { version, notes: result.notes }))
}

#[derive(Serialize)]
struct OpenArgs {
    url: &'static str,
}

pub fn open_url<R: Runtime>(app: &AppHandle<R>, url: &'static str) -> Result<(), String> {
    native(app).run_mobile_plugin::<serde_json::Value>("openUrl", OpenArgs { url }).map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
struct NativeArgs {
    action: String,
    args: Option<serde_json::Value>,
}

/// Forward a player or download command to the Kotlin plugin, and its answer back.
pub async fn forward<R: Runtime>(app: &AppHandle<R>, command: &str, action: String, args: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    native(app)
        .run_mobile_plugin_async::<serde_json::Value>(command, NativeArgs { action, args })
        .await
        .map_err(|e| e.to_string())
}

pub async fn install_update<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    native(app).run_mobile_plugin_async::<serde_json::Value>("installUpdate", ()).await.map_err(|e| e.to_string())?;
    Ok(())
}
