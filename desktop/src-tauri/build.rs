fn main() {
    // Declare the app's own commands so capabilities can grant them by name
    // (the remote Shelf page gets only these; see lib.rs).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["set_server_url", "get_mini", "set_mini", "now_playing", "drag_window", "hide_window"]),
        ),
    )
    .expect("failed to run tauri-build");
}
