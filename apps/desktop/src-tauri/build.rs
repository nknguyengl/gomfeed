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
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build step");
}
