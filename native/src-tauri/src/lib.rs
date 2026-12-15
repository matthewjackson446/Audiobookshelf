//! TaleVault for Windows and Android: one window showing your own TaleVault server, plus what a browser tab can't do.
//!
//! The UI is the web app itself, loaded from the server address chosen on first run, so web app updates arrive
//! with each deploy of the server. This shell only adds native pieces:
//! - Windows (desktop.rs): tray icon, close to tray, launch at login, mini player.
//! - Android (mobile.rs): a media service, so playback carries on in the background with lock-screen and
//!   notification controls (Android's WebView has no Media Session support).
//! - Both: self-update from the project's GitHub releases, when the build was given an update endpoint.
//!
//! The page talks to the shell only through the commands below, granted to the saved server's origin at runtime
//! (see `allow_remote`). The shell drives the page through `window.shelfDesktop` (src/lib/native.ts in the web app).

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::CapabilityBuilder, webview::PageLoadEvent, AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

pub(crate) const MAIN: &str = "main";

/// Built with TALEVAULT_STORE=play: no self-updater (gen/android/app/build.gradle.kts leaves out the Android half).
const GOOGLE_PLAY: bool = matches!(option_env!("TALEVAULT_STORE"), Some(s) if matches!(s.as_bytes(), b"play"));

const PRIVACY_POLICY: &str = "https://mattjackson.me/talevault-privacy";

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Settings {
    server_url: Option<String>,
}

/// App state shared by both platforms.
pub(crate) struct State {
    pub(crate) settings_path: PathBuf,
    /// The update endpoint (latest.json) this build was given, if any.
    pub(crate) update_url: Option<Url>,
}

fn load_settings(path: &PathBuf) -> Settings {
    // Tolerate a byte-order mark (Notepad and PowerShell add one when the file is edited by hand).
    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()).unwrap_or_default()
}

pub(crate) fn save_settings(path: &PathBuf, settings: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(path, serde_json::to_string_pretty(settings).unwrap()).map_err(|e| e.to_string())
}

/// "https://talevault.example.com/anything" → the origin, which is what the window loads.
fn normalise_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("https://{trimmed}") };
    let url = Url::parse(&with_scheme).map_err(|_| "That doesn't look like a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Use an http:// or https:// address.".into());
    }
    Url::parse(&url.origin().ascii_serialization()).map_err(|e| e.to_string())
}

/// The commands the TaleVault page may call (and nothing else): see build.rs.
const PAGE_COMMANDS: &[&str] = &[
    "allow-app-info",
    "allow-reset-server",
    "allow-open-privacy-policy",
    "allow-check-update",
    "allow-install-update",
    "allow-get-mini",
    "allow-set-mini",
    "allow-now-playing",
    "allow-drag-window",
    "allow-hide-window",
    "allow-media-state",
    "allow-download-state",
    "allow-native-player",
    "allow-native-download",
];

/// Let the TaleVault page at this origin call the shell's page commands.
fn allow_remote<R: Runtime>(app: &AppHandle<R>, origin: &Url) -> tauri::Result<()> {
    let mut cap = CapabilityBuilder::new("shelf-remote")
        .remote(format!("{}/*", origin.as_str().trim_end_matches('/')))
        .window(MAIN)
        .permission("core:event:default");
    for p in PAGE_COMMANDS {
        cap = cap.permission(*p);
    }
    app.add_capability(cap)
}

pub(crate) fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(MAIN)
}

/// Run a `window.shelfDesktop` method in the page, if the page has loaded it.
pub(crate) fn page<R: Runtime>(app: &AppHandle<R>, call: &str) {
    if let Some(w) = main_window(app) {
        let _ = w.eval(format!("window.shelfDesktop && window.shelfDesktop.{call}"));
    }
}

#[tauri::command]
fn set_server_url<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), String> {
    let origin = normalise_url(&url)?;
    let state = app.state::<State>();
    save_settings(&state.settings_path, &Settings { server_url: Some(origin.to_string()) })?;
    allow_remote(&app, &origin).map_err(|e| e.to_string())?;
    let w = main_window(&app).ok_or("No window")?;
    w.navigate(origin).map_err(|e| e.to_string())
}

/// Forget the server and show the setup page again ("Change server" in the app).
#[tauri::command]
fn reset_server<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let state = app.state::<State>();
    save_settings(&state.settings_path, &Settings::default())?;
    #[cfg(desktop)]
    app.restart();
    #[cfg(mobile)]
    {
        let w = main_window(&app).ok_or("No window")?;
        let setup = Url::parse("http://tauri.localhost/index.html").unwrap();
        w.navigate(setup).map_err(|e| e.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    platform: &'static str,
    version: String,
    /// Whether this build can update itself (it was given an update endpoint).
    updates: bool,
    /// Built for Google Play, which updates the app itself.
    google_play: bool,
    server: Option<String>,
    /// Audio plays in the app's own player (Android): the page drives it with `native_player`.
    native_player: bool,
}

#[tauri::command]
fn app_info<R: Runtime>(app: AppHandle<R>) -> AppInfo {
    let state = app.state::<State>();
    AppInfo {
        platform: if cfg!(target_os = "android") { "android" } else if cfg!(windows) { "windows" } else { std::env::consts::OS },
        version: app.package_info().version.to_string(),
        updates: state.update_url.is_some(),
        google_play: GOOGLE_PLAY,
        server: load_settings(&state.settings_path).server_url,
        native_player: cfg!(target_os = "android"),
    }
}

/// Open the apps' privacy policy in the browser. The address is fixed, so a page can't use this to open anything else.
#[tauri::command]
async fn open_privacy_policy<R: Runtime>(_app: AppHandle<R>) -> Result<(), String> {
    #[cfg(mobile)]
    return mobile::open_url(&_app, PRIVACY_POLICY);
    #[cfg(desktop)]
    return std::process::Command::new("explorer").arg(PRIVACY_POLICY).spawn().map(|_| ()).map_err(|e| e.to_string());
}

/// A newer release of this app, from the update endpoint.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

#[tauri::command]
async fn check_update<R: Runtime>(app: AppHandle<R>) -> Result<Option<UpdateInfo>, String> {
    #[cfg(desktop)]
    return desktop::check_update(&app).await;
    #[cfg(mobile)]
    return mobile::check_update(&app).await;
}

/// Download and install the update found by `check_update`. Windows restarts into the new version; Android
/// hands the APK to the system installer, which asks the user to confirm.
#[tauri::command]
async fn install_update<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    #[cfg(desktop)]
    return desktop::install_update(&app).await;
    #[cfg(mobile)]
    return mobile::install_update(&app).await;
}

// Windows-only commands; harmless no-ops elsewhere so the page can call them without checking.
#[tauri::command]
fn get_mini<R: Runtime>(_app: AppHandle<R>) -> bool {
    #[cfg(desktop)]
    return desktop::is_mini(&_app);
    #[cfg(mobile)]
    return false;
}

#[tauri::command]
fn set_mini<R: Runtime>(_app: AppHandle<R>, _on: bool) {
    #[cfg(desktop)]
    desktop::apply_mini(&_app, _on);
}

/// Move the borderless mini player: the page calls this on mouse down over its drag area.
#[tauri::command]
fn drag_window<R: Runtime>(_app: AppHandle<R>) {
    #[cfg(desktop)]
    if let Some(w) = main_window(&_app) {
        let _ = w.start_dragging();
    }
}

/// Hide to the tray (the mini player's close button); playback carries on.
#[tauri::command]
fn hide_window<R: Runtime>(_app: AppHandle<R>) {
    #[cfg(desktop)]
    if let Some(w) = main_window(&_app) {
        let _ = w.hide();
    }
}

/// The page reports what's playing; on Windows it becomes the tray tooltip.
#[tauri::command]
fn now_playing<R: Runtime>(_app: AppHandle<R>, _title: Option<String>) {
    #[cfg(desktop)]
    desktop::set_tooltip(&_app, _title);
}

/// What the player is doing, for Android's media notification and lock screen.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaState {
    pub title: Option<String>,
    pub author: Option<String>,
    pub cover: Option<String>,
    pub playing: bool,
    /// Paused by a call or notification sound, not by the listener: Android keeps the app running until it resumes.
    #[serde(default)]
    pub interrupted: bool,
    pub position: f64,
    pub duration: f64,
    pub rate: f64,
    /// The current chapter: the lock screen shows its name and seeks within it. Absent for books without chapters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter: Option<String>,
    #[serde(default)]
    pub chapter_start: f64,
    #[serde(default)]
    pub chapter_end: f64,
    /// The sleep timer is in its last minute and shake-to-extend is on: the phone listens for a shake.
    #[serde(default)]
    pub shake: bool,
}

#[tauri::command]
fn media_state<R: Runtime>(_app: AppHandle<R>, _state: MediaState) {
    #[cfg(mobile)]
    mobile::media_state(&_app, _state);
}

/// Android's own audio player: load, play, pause, seek, … (see ShelfPlayer.kt). Not on Windows.
#[tauri::command]
async fn native_player<R: Runtime>(_app: AppHandle<R>, action: String, args: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    #[cfg(mobile)]
    return mobile::forward(&_app, "player", action, args).await;
    #[cfg(desktop)]
    {
        let _ = (action, args);
        Err("The app's own player is only on Android.".into())
    }
}

/// Android's downloads of audio into the app's storage: start, cancel, delete, list (see Downloader.kt).
#[tauri::command]
async fn native_download<R: Runtime>(_app: AppHandle<R>, action: String, args: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    #[cfg(mobile)]
    return mobile::forward(&_app, "download", action, args).await;
    #[cfg(desktop)]
    {
        let _ = (action, args);
        Err("Native downloads are only on Android.".into())
    }
}

/// Downloads in progress, for Android's download notification and the Windows taskbar's progress bar.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadState {
    pub items: Vec<DownloadItem>,
    /// A download that just ended (left out when it was cancelled).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished: Option<DownloadFinished>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadItem {
    pub key: String,
    pub title: Option<String>,
    pub received: u64,
    pub total: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadFinished {
    pub title: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
}

#[tauri::command]
fn download_state<R: Runtime>(_app: AppHandle<R>, _state: DownloadState) {
    #[cfg(mobile)]
    mobile::download_state(&_app, _state);
    #[cfg(desktop)]
    desktop::download_progress(&_app, &_state);
}

/// Percent-encodes a query parameter value.
fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The update endpoint this build was given (`plugins.updater.endpoints[0]` in the Tauri config; the release
/// workflow sets it to this repository's latest release).
fn update_url(config: &tauri::Config) -> Option<Url> {
    if GOOGLE_PLAY {
        return None;
    }
    let endpoint = config.plugins.0.get("updater")?.get("endpoints")?.get(0)?.as_str()?;
    Url::parse(endpoint).ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let update_url = update_url(context.config());

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = desktop::plugins(builder, update_url.is_some());
    #[cfg(mobile)]
    let builder = builder.plugin(mobile::plugin());

    builder
        .invoke_handler(tauri::generate_handler![
            set_server_url,
            reset_server,
            app_info,
            open_privacy_policy,
            check_update,
            install_update,
            get_mini,
            set_mini,
            drag_window,
            hide_window,
            now_playing,
            media_state,
            download_state,
            native_player,
            native_download
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let settings_path = app.path().app_config_dir()?.join("settings.json");
            let settings = load_settings(&settings_path);
            app.manage(State { settings_path, update_url });

            // The saved TaleVault address, or the bundled setup page that asks for one.
            let start = match settings.server_url.as_deref().map(normalise_url) {
                Some(Ok(origin)) => {
                    allow_remote(&handle, &origin)?;
                    WebviewUrl::External(origin)
                }
                _ => WebviewUrl::App("index.html".into()),
            };
            let window = WebviewWindowBuilder::new(&handle, MAIN, start);
            #[cfg(desktop)]
            desktop::setup(&handle, window)?;
            #[cfg(mobile)]
            window.build()?;
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // If the saved TaleVault didn't load (offline with nothing cached, wrong address, server down), the
            // WebView shows its own error page, which has no way out. Go back to the setup page instead, which
            // offers to retry or change the address. TaleVault's own page always has #app.
            if payload.event() != PageLoadEvent::Finished || payload.url().host_str() == Some("tauri.localhost") {
                return;
            }
            let state = webview.state::<State>();
            let Some(server) = load_settings(&state.settings_path).server_url else { return };
            let setup = format!("http://tauri.localhost/index.html?unreachable={}", encode(&server));
            // Checked a moment later from here: on Android the error page replaces the document after this event,
            // so a script run now would land in the page being replaced.
            let webview = webview.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                let _ = webview.eval(format!("if (!document.getElementById('app')) location.replace({setup:?})"));
            });
        })
        .on_window_event(|_window, _event| {
            #[cfg(desktop)]
            desktop::on_window_event(_window, _event);
        })
        .run(context)
        .expect("error while running TaleVault");
}
