//! Gomfeed for the desktop: sets up the agent for members who never open a terminal, then stays in
//! the menu bar / tray. All the work is done by the agent's own `gomfeed` CLI.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod chrome;
mod cli;
mod engine;
mod i18n;
mod process;
mod state;
mod tray;
mod version;
mod wizard;

use app::App;
use std::sync::Arc;
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

/// Started at login: stay in the tray unless something needs the member.
const TRAY_ARG: &str = "--tray";
/// Prints the app's version and exits, without a window (the release smoke test runs it).
const VERSION_ARG: &str = "--version";

fn main() {
    let context = tauri::generate_context!();
    if std::env::args().any(|a| a == VERSION_ARG) {
        println!("{}", context.package_info().version);
        return;
    }
    let started_for_tray = std::env::args().any(|a| a == TRAY_ARG);
    tauri::Builder::default()
        // First, so a second launch only brings the wizard forward.
        .plugin(tauri_plugin_single_instance::init(|handle, _argv, _cwd| {
            tray::show_wizard(handle)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![TRAY_ARG]),
        ))
        .invoke_handler(tauri::generate_handler![
            wizard::wizard_state,
            wizard::install_engine,
            wizard::login,
            wizard::reopen_login_page,
            wizard::cancel,
            wizard::open_profile,
            wizard::profile_status,
            wizard::finish,
            wizard::answer_writes,
            wizard::open_link,
        ])
        .setup(move |tauri_app| {
            #[cfg(target_os = "macos")]
            tauri_app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let handle = tauri_app.handle().clone();
            let install_dir = handle.path().resource_dir()?.join("install");
            let version = handle.package_info().version.to_string();
            let app = Arc::new(App::new(
                version,
                install_dir,
                chrome::in_applications_here(),
            ));
            handle.manage(app.clone());

            if !app.in_applications {
                // Only the "move to Applications" screen; no tray, no start-at-login.
                tray::show_wizard(&handle);
                return Ok(());
            }
            let autostart = handle.autolaunch();
            if !autostart.is_enabled().unwrap_or(false) {
                let _ = autostart.enable();
            }
            tray::create(&handle, &app)?;
            tray::start_poll(handle, app, move |state| {
                !started_for_tray || tray::wants_wizard(state)
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.state::<Arc<App>>();
                // Closing the window answers "turn posting on?" with no.
                app.writes_confirm(true);
                if app.in_applications {
                    // Closing the wizard hides it; the tray stays.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("Gomfeed could not start")
        .run(|handle, event| {
            // The last window closing must not end the tray; only "Quit" (exit with a code) does.
            if let RunEvent::ExitRequested {
                code: None, api, ..
            } = event
                && handle.state::<Arc<App>>().in_applications
            {
                api.prevent_exit();
            }
        });
}
