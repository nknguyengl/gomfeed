// Only the app's own commands are callable from its window, and only those the capability file lists.
const COMMANDS: &[&str] = &[
    "wizard_state",
    "install_engine",
    "login",
    "reopen_login_page",
    "cancel",
    "open_profile",
    "profile_status",
    "finish",
    "answer_writes",
    "open_link",
    "member_state",
    "switch_workspace",
    "set_paused",
    "fit_member_window",
    "sign_out",
    "add_profile",
    "remove_profile",
    "open_profile_named",
    "set_autostart",
    "uninstall",
    "show_app_removal",
    "open_agent_logs",
    "agent_logs",
    "save_agent_diagnostics",
    "save_server_diagnostics",
    "reveal_diagnostics",
    "open_agent_window",
    "app_state",
    "choose_role",
    "server_state",
    "start_server_again",
    "server_data",
    "update_state",
    "check_for_update",
    "download_update",
    "install_update",
    "install_update_on_quit",
    "restore_backup",
    "docker_choice",
    "choose_docker_file",
    "import_docker",
    "choose_backup_folder",
    "clear_backup_folder",
    "back_up_now",
    "delete_backup",
    "backup_settings",
    "save_backup_settings",
    "choose_backup_file",
    "restore_from_file",
    "export_backup",
    "reveal_backup",
    "delete_server_data",
    "share_state",
    "share_on",
    "share_off",
    "share_qr",
    "share_sign_out",
    "integrations_state",
    "save_integrations",
    "server_accounts",
    "open_reset_link",
    "stop_server",
    "restart_server",
    "restart_service",
    "server_logs",
    "open_logs_folder",
    "server_prefs",
    "save_server_prefs",
    "set_language",
    "usage_stats",
    "set_usage_stats",
    "check_llm_key",
    "import_env_file",
    "app_update_state",
    "app_update_take_open",
    "app_update_check",
    "app_update_install",
];

/// The server payload this app installs is the one released with the hub of the same source tree.
fn pin_server_version() {
    let manifest = "../../hub/package.json";
    println!("cargo:rerun-if-changed={manifest}");
    let text = std::fs::read_to_string(manifest).expect("read apps/hub/package.json");
    let json: serde_json::Value =
        serde_json::from_str(&text).expect("apps/hub/package.json is JSON");
    let version = json["version"]
        .as_str()
        .expect("apps/hub/package.json has a version");
    println!("cargo:rustc-env=GOMFEED_SERVER_VERSION={version}");
}

/// The app's own version (tauri.conf.json reads it from ../package.json): a server release names the
/// oldest app that can run it.
fn pin_app_version() {
    let manifest = "../package.json";
    println!("cargo:rerun-if-changed={manifest}");
    let text = std::fs::read_to_string(manifest).expect("read apps/desktop/package.json");
    let json: serde_json::Value =
        serde_json::from_str(&text).expect("apps/desktop/package.json is JSON");
    let version = json["version"]
        .as_str()
        .expect("apps/desktop/package.json has a version");
    println!("cargo:rustc-env=GOMFEED_APP_VERSION={version}");
}

fn main() {
    // Release builds carry the install statistics key; any other build sends nothing.
    println!("cargo:rerun-if-env-changed=GOMFEED_POSTHOG_KEY");
    pin_server_version();
    pin_app_version();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build step");
}
