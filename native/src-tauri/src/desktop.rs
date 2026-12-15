//! Windows: tray icon with playback controls, closing to the tray while audio keeps playing, launch at login,
//! the always-on-top mini player, and self-update through the Tauri updater.

use std::sync::Mutex;

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    window::{ProgressBarState, ProgressBarStatus},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Builder, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Runtime, Size, Url,
    WebviewWindowBuilder, Window, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::{main_window, page, save_settings, DownloadState, Settings, State, UpdateInfo};

const TRAY: &str = "tray";
const NORMAL_SIZE: (f64, f64) = (1280.0, 820.0);
/// The full window can't be made smaller than this (the mini player is its own mode).
const MIN_SIZE: (f64, f64) = (360.0, 480.0);
const MINI_SIZE: (f64, f64) = (440.0, 128.0);
/// Gap between the mini player and the screen edges when it first appears (bottom right).
const MINI_MARGIN: i32 = 16;

/// Window state for the mini player, the tray's check item and a found update.
struct Desktop<R: Runtime> {
    mini: Mutex<bool>,
    /// Where the full window was before switching to the mini player, to put it back there.
    normal_bounds: Mutex<Option<(PhysicalPosition<i32>, PhysicalSize<u32>, bool)>>,
    /// Where the mini player was last left, so it comes back to the same spot.
    mini_position: Mutex<Option<PhysicalPosition<i32>>>,
    mini_item: Mutex<Option<CheckMenuItem<R>>>,
    update: Mutex<Option<Update>>,
}

pub fn plugins<R: Runtime>(builder: Builder<R>, updates: bool) -> Builder<R> {
    let builder = builder
        // A second launch (e.g. from the Start menu while it's in the tray) just shows the window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])));
    if updates {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    }
}

pub fn setup<R: Runtime>(app: &AppHandle<R>, window: WebviewWindowBuilder<'_, R, AppHandle<R>>) -> tauri::Result<()> {
    app.manage(Desktop::<R> {
        mini: Mutex::new(false),
        normal_bounds: Mutex::new(None),
        mini_position: Mutex::new(None),
        mini_item: Mutex::new(None),
        update: Mutex::new(None),
    });
    // Started at login: stay in the tray until asked for.
    let minimized = std::env::args().any(|a| a == "--minimized");
    window
        .title("TaleVault")
        .inner_size(NORMAL_SIZE.0, NORMAL_SIZE.1)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .center()
        .visible(!minimized)
        .build()?;
    build_tray(app)
}

pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    // Closing the window hides it to the tray, so playback carries on. Quit is in the tray menu.
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == crate::MAIN {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn is_mini<R: Runtime>(app: &AppHandle<R>) -> bool {
    *app.state::<Desktop<R>>().mini.lock().unwrap()
}

pub fn set_tooltip<R: Runtime>(app: &AppHandle<R>, title: Option<String>) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let text = title.filter(|t| !t.is_empty()).map(|t| format!("TaleVault · {t}")).unwrap_or_else(|| "TaleVault".into());
        let _ = tray.set_tooltip(Some(text));
    }
}

pub fn apply_mini<R: Runtime>(app: &AppHandle<R>, on: bool) {
    let state = app.state::<Desktop<R>>();
    let was = std::mem::replace(&mut *state.mini.lock().unwrap(), on);
    if let Some(item) = state.mini_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(on);
    }
    let Some(w) = main_window(app) else { return };
    if on && !was {
        // Remember the full window, then become a small borderless always-on-top player
        // (the page draws its own drag area and buttons).
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) {
            *state.normal_bounds.lock().unwrap() = Some((pos, size, w.is_maximized().unwrap_or(false)));
        }
        let _ = w.unmaximize();
        let _ = w.set_decorations(false);
        let _ = w.set_shadow(true);
        let _ = w.set_resizable(false);
        let _ = w.set_maximizable(false);
        let _ = w.set_min_size(None::<Size>);
        let _ = w.set_size(Size::Logical(LogicalSize { width: MINI_SIZE.0, height: MINI_SIZE.1 }));
        let _ = w.set_always_on_top(true);
        let spot = *state.mini_position.lock().unwrap();
        let spot = spot.or_else(|| {
            let monitor = w.current_monitor().ok().flatten()?;
            let area = monitor.work_area();
            let size = w.outer_size().ok()?;
            let margin = (MINI_MARGIN as f64 * monitor.scale_factor()) as i32;
            Some(PhysicalPosition::new(
                area.position.x + area.size.width as i32 - size.width as i32 - margin,
                area.position.y + area.size.height as i32 - size.height as i32 - margin,
            ))
        });
        if let Some(p) = spot {
            let _ = w.set_position(Position::Physical(p));
        }
    } else if !on && was {
        if let Ok(pos) = w.outer_position() {
            *state.mini_position.lock().unwrap() = Some(pos);
        }
        let _ = w.set_always_on_top(false);
        let _ = w.set_decorations(true);
        let _ = w.set_resizable(true);
        let _ = w.set_maximizable(true);
        let _ = w.set_min_size(Some(Size::Logical(LogicalSize { width: MIN_SIZE.0, height: MIN_SIZE.1 })));
        match state.normal_bounds.lock().unwrap().take() {
            Some((pos, size, maximized)) => {
                let _ = w.set_size(Size::Physical(size));
                let _ = w.set_position(Position::Physical(pos));
                if maximized {
                    let _ = w.maximize();
                }
            }
            None => {
                let _ = w.set_size(Size::Logical(LogicalSize { width: NORMAL_SIZE.0, height: NORMAL_SIZE.1 }));
                let _ = w.center();
            }
        }
    }
    let _ = w.show();
    page(app, &format!("setMini({on})"));
}

/// Downloads in progress show as a progress bar on TaleVault's taskbar button.
pub fn download_progress<R: Runtime>(app: &AppHandle<R>, state: &DownloadState) {
    let Some(w) = main_window(app) else { return };
    let received: u64 = state.items.iter().map(|i| i.received).sum();
    let total: u64 = state.items.iter().map(|i| i.total).sum();
    let bar = match (state.items.is_empty(), total) {
        (true, _) => ProgressBarState { status: Some(ProgressBarStatus::None), progress: None },
        (false, 0) => ProgressBarState { status: Some(ProgressBarStatus::Indeterminate), progress: None },
        (false, t) => ProgressBarState { status: Some(ProgressBarStatus::Normal), progress: Some((received * 100 / t).min(100)) },
    };
    let _ = w.set_progress_bar(bar);
}

fn updater<R: Runtime>(app: &AppHandle<R>) -> Result<tauri_plugin_updater::Updater, String> {
    let url: Url = app.state::<State>().update_url.clone().ok_or("This build doesn't update itself.")?;
    app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())
}

pub async fn check_update<R: Runtime>(app: &AppHandle<R>) -> Result<Option<UpdateInfo>, String> {
    let update = updater(app)?.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone() });
    *app.state::<Desktop<R>>().update.lock().unwrap() = update;
    Ok(info)
}

pub async fn install_update<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let update = app.state::<Desktop<R>>().update.lock().unwrap().take().ok_or("No update to install.")?;
    // The installer runs in passive mode (a progress bar, no questions) and starts the new version.
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

fn build_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show TaleVault", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Play / pause", true, None::<&str>)?;
    let back = MenuItem::with_id(app, "back", "Skip back", true, None::<&str>)?;
    let forward = MenuItem::with_id(app, "forward", "Skip forward", true, None::<&str>)?;
    let mini = CheckMenuItem::with_id(app, "mini", "Mini player", true, false, None::<&str>)?;
    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "Launch at login", true, autostart_on, None::<&str>)?;
    let server = MenuItem::with_id(app, "server", "Change server…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit TaleVault", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&show, &sep()?, &toggle, &back, &forward, &sep()?, &mini, &autostart, &server, &sep()?, &quit])?;
    *app.state::<Desktop<R>>().mini_item.lock().unwrap() = Some(mini.clone());

    TrayIconBuilder::with_id(TRAY)
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("TaleVault")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "toggle" => page(app, "toggle()"),
            "back" => page(app, "skip(-1)"),
            "forward" => page(app, "skip(1)"),
            "mini" => apply_mini(app, !is_mini(app)),
            "autostart" => {
                let launcher = app.autolaunch();
                let enabled = launcher.is_enabled().unwrap_or(false);
                let _ = if enabled { launcher.disable() } else { launcher.enable() };
                let _ = autostart.set_checked(launcher.is_enabled().unwrap_or(false));
            }
            "server" => {
                let _ = save_settings(&app.state::<State>().settings_path, &Settings::default());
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
