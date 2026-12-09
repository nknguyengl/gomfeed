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
    "app_state",
    "choose_role",
    "server_state",
    "start_server_again",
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

fn main() {
    pin_server_version();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build step");
}
