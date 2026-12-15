fn main() {
    // Declare the app's own commands so capabilities can grant them by name
    // (the remote Talevault page gets only these; see lib.rs).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "set_server_url",
                "reset_server",
                "app_info",
                "open_privacy_policy",
                "check_update",
                "install_update",
                "get_mini",
                "set_mini",
                "now_playing",
                "drag_window",
                "hide_window",
                "media_state",
                "download_state",
                "native_player",
                "native_download",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
