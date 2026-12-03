//! Shelf for Windows: one window showing your deployed Shelf, plus what a browser tab can't do —
//! a tray icon with playback controls, closing to the tray while audio keeps playing, launch at
//! login, and a small always-on-top mini player.
//!
//! The UI is the web app itself, loaded from the server address chosen on first run, so web app
//! updates arrive with each deploy. The page talks to this shell only through three commands
//! (`set_mini`, `now_playing`, and `set_server_url` on the bundled setup page), and the shell drives
//! the page through `window.shelfDesktop` (see src/lib/desktop.ts in the web app).

use std::{fs, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::CapabilityBuilder,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, LogicalSize, Manager, Size, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_autostart::{ManagerExt as _, MacosLauncher};

const MAIN: &str = "main";
const TRAY: &str = "tray";
const NORMAL_SIZE: (f64, f64) = (1280.0, 820.0);
const MINI_SIZE: (f64, f64) = (420.0, 132.0);

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    server_url: Option<String>,
}

/// App state: where settings live, whether the mini player is showing, and the tray's check items.
struct State {
    settings_path: PathBuf,
    mini: Mutex<bool>,
    mini_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
}

fn load_settings(path: &PathBuf) -> Settings {
    // Tolerate a byte-order mark (Notepad and PowerShell add one when the file is edited by hand).
    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()).unwrap_or_default()
}

fn save_settings(path: &PathBuf, settings: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(path, serde_json::to_string_pretty(settings).unwrap()).map_err(|e| e.to_string())
}

/// "https://shelf.example.com/anything" → the origin, which is what the window loads.
fn normalise_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("https://{trimmed}") };
    let url = Url::parse(&with_scheme).map_err(|_| "That doesn't look like a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Use an http:// or https:// address.".into());
    }
    Url::parse(&url.origin().ascii_serialization()).map_err(|e| e.to_string())
}

/// Let the Shelf page at this origin call the shell's page commands (and nothing else).
fn allow_remote(app: &AppHandle, origin: &Url) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("shelf-remote")
            .remote(format!("{}/*", origin.as_str().trim_end_matches('/')))
            .window(MAIN)
            .permission("core:event:default")
            .permission("allow-set-mini")
            .permission("allow-now-playing"),
    )
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

fn show_main(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Run a `window.shelfDesktop` method in the page, if the page has loaded it.
fn page(app: &AppHandle, call: &str) {
    if let Some(w) = main_window(app) {
        let _ = w.eval(&format!("window.shelfDesktop && window.shelfDesktop.{call}"));
    }
}

fn apply_mini(app: &AppHandle, on: bool) {
    let state = app.state::<State>();
    *state.mini.lock().unwrap() = on;
    if let Some(item) = state.mini_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(on);
    }
    let Some(w) = main_window(app) else { return };
    let (width, height) = if on { MINI_SIZE } else { NORMAL_SIZE };
    let _ = w.set_resizable(!on);
    let _ = w.set_maximizable(!on);
    let _ = w.unmaximize();
    let _ = w.set_size(Size::Logical(LogicalSize { width, height }));
    let _ = w.set_always_on_top(on);
    if !on {
        let _ = w.center();
    }
    let _ = w.show();
    page(app, &format!("setMini({on})"));
}

#[tauri::command]
fn set_server_url(app: AppHandle, url: String) -> Result<(), String> {
    let origin = normalise_url(&url)?;
    let state = app.state::<State>();
    save_settings(&state.settings_path, &Settings { server_url: Some(origin.to_string()) })?;
    allow_remote(&app, &origin).map_err(|e| e.to_string())?;
    let w = main_window(&app).ok_or("No window")?;
    w.navigate(origin).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_mini(app: AppHandle, on: bool) {
    apply_mini(&app, on);
}

/// The page reports what's playing; it becomes the tray tooltip.
#[tauri::command]
fn now_playing(app: AppHandle, title: Option<String>) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let text = title.filter(|t| !t.is_empty()).map(|t| format!("Shelf · {t}")).unwrap_or_else(|| "Shelf".into());
        let _ = tray.set_tooltip(Some(text));
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Shelf", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Play / pause", true, None::<&str>)?;
    let back = MenuItem::with_id(app, "back", "Skip back", true, None::<&str>)?;
    let forward = MenuItem::with_id(app, "forward", "Skip forward", true, None::<&str>)?;
    let mini = CheckMenuItem::with_id(app, "mini", "Mini player", true, false, None::<&str>)?;
    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "Launch at login", true, autostart_on, None::<&str>)?;
    let server = MenuItem::with_id(app, "server", "Change server…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Shelf", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&show, &sep()?, &toggle, &back, &forward, &sep()?, &mini, &autostart, &server, &sep()?, &quit])?;
    *app.state::<State>().mini_item.lock().unwrap() = Some(mini.clone());

    TrayIconBuilder::with_id(TRAY)
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Shelf")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "toggle" => page(app, "toggle()"),
            "back" => page(app, "skip(-1)"),
            "forward" => page(app, "skip(1)"),
            "mini" => {
                let on = !*app.state::<State>().mini.lock().unwrap();
                apply_mini(app, on);
            }
            "autostart" => {
                let launcher = app.autolaunch();
                let enabled = launcher.is_enabled().unwrap_or(false);
                let _ = if enabled { launcher.disable() } else { launcher.enable() };
                let _ = autostart.set_checked(launcher.is_enabled().unwrap_or(false));
            }
            "server" => {
                let state = app.state::<State>();
                let _ = save_settings(&state.settings_path, &Settings::default());
                app.restart();
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Left click: show the window, or hide it if it's already in front.
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let app = tray.app_handle();
                if let Some(w) = main_window(app) {
                    if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        show_main(app);
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        // A second launch (e.g. from the Start menu while it's in the tray) just shows the window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .invoke_handler(tauri::generate_handler![set_server_url, set_mini, now_playing])
        .setup(|app| {
            let handle = app.handle().clone();
            let settings_path = app.path().app_config_dir()?.join("settings.json");
            let settings = load_settings(&settings_path);
            app.manage(State { settings_path, mini: Mutex::new(false), mini_item: Mutex::new(None) });

            // The saved Shelf address, or the bundled setup page that asks for one.
            let start = match settings.server_url.as_deref().map(normalise_url) {
                Some(Ok(origin)) => {
                    allow_remote(&handle, &origin)?;
                    WebviewUrl::External(origin)
                }
                _ => WebviewUrl::App("index.html".into()),
            };
            // Started at login: stay in the tray until asked for.
            let minimized = std::env::args().any(|a| a == "--minimized");
            WebviewWindowBuilder::new(app, MAIN, start)
                .title("Shelf")
                .inner_size(NORMAL_SIZE.0, NORMAL_SIZE.1)
                .min_inner_size(MINI_SIZE.0, MINI_SIZE.1)
                .center()
                .visible(!minimized)
                .build()?;

            build_tray(&handle)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides it to the tray, so playback carries on. Quit is in the tray menu.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Shelf");
}
