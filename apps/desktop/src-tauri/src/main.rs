//! Gomfeed for the desktop: sets up the agent for members who never open a terminal, or runs the whole
//! Gomfeed server on this computer, then stays in the menu bar / tray. The agent's work is done by its
//! own `gomfeed` CLI; the server's by the supervisor in `server`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod address;
mod app;
mod chrome;
mod cli;
mod engine;
mod host;
mod i18n;
mod prefs;
mod process;
mod server;
mod state;
mod tray;
mod version;
mod wizard;

use app::App;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

/// Started at login: stay in the tray unless something needs the member.
const TRAY_ARG: &str = "--tray";
/// Prints the app's version and exits, without a window (the release smoke test runs it).
const VERSION_ARG: &str = "--version";

fn main() {
    // Windowless modes of the bundled server, before anything of Tauri starts.
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some(server::watchdog::ARG) => std::process::exit(server::watchdog::run(&args[1..])),
        Some(server::check::ARG) => std::process::exit(server::check::run(&args[1..])),
        Some(server::update_check::ARG) => {
            std::process::exit(server::update_check::run(&args[1..]))
        }
        _ => {}
    }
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
        .plugin(tauri_plugin_dialog::init())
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
            host::app_state,
            host::choose_role,
            host::server_state,
            host::start_server_again,
            host::server_data,
            host::update_state,
            host::check_for_update,
            host::download_update,
            host::install_update,
            host::install_update_on_quit,
            host::restore_backup,
            host::docker_choice,
            host::choose_docker_file,
            host::import_docker,
            host::choose_backup_folder,
            host::clear_backup_folder,
            host::back_up_now,
            host::delete_backup,
            host::backup_settings,
            host::save_backup_settings,
            host::choose_backup_file,
            host::restore_from_file,
            host::export_backup,
            host::reveal_backup,
            host::delete_server_data,
            host::share_state,
            host::share_on,
            host::share_off,
            host::share_qr,
            host::share_sign_out,
            host::integrations_state,
            host::save_integrations,
            host::server_accounts,
            host::open_reset_link,
            host::stop_server,
            host::restart_server,
            host::restart_service,
            host::server_logs,
            host::open_logs_folder,
            host::server_prefs,
            host::save_server_prefs,
            host::check_llm_key,
            host::import_env_file,
        ])
        .setup(move |tauri_app| {
            #[cfg(target_os = "macos")]
            tauri_app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let handle = tauri_app.handle().clone();
            let install_dir = handle.path().resource_dir()?.join("install");
            let version = handle.package_info().version.to_string();
            let supervisor = server::paths::default_root()
                .and_then(|root| server::Supervisor::new(server::Paths::new(root), true))
                .map(Arc::new);
            let app = Arc::new(
                App::new(version, install_dir, chrome::in_applications_here())
                    .with_settings(handle.path().app_config_dir()?, supervisor),
            );
            handle.manage(app.clone());

            if !app.in_applications {
                // Only the "move to Applications" screen; no tray, no start-at-login.
                tray::show_wizard(&handle);
                return Ok(());
            }
            let prefs = app
                .config_dir
                .as_deref()
                .map(prefs::Prefs::load)
                .unwrap_or_default();
            let _ = host::apply_open_at_login(&handle, prefs.open_at_login);
            if let Some(server) = &app.server {
                server.set_lan_access(prefs.lan_access);
                if !prefs.share_on_start {
                    server.start_unshared();
                }
            }
            tray::create(&handle, &app)?;
            if app.is_server() {
                // Before the window first shows, so it does not open small and then grow.
                host::fit_window(&handle, state::Role::Server);
                host::start_server(&handle, &app);
            }
            host::start_scheduler(handle.clone(), app.clone());
            tray::start_poll(handle, app, started_for_tray);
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
                    let keep_running = app
                        .config_dir
                        .as_deref()
                        .map(prefs::Prefs::load)
                        .unwrap_or_default()
                        .keep_running;
                    if app.is_server() && !keep_running {
                        ask_to_quit(window.app_handle(), &app);
                    } else {
                        let _ = window.hide();
                    }
                }
            }
        })
        .build(context)
        .expect("Gomfeed could not start")
        .run(|handle, event| match event {
            // The last window closing must not end the tray; only "Quit" (exit with a code) does.
            RunEvent::ExitRequested {
                code: None, api, ..
            } if handle.state::<Arc<App>>().in_applications => api.prevent_exit(),
            // The server stops with the app: web, hub, then Postgres.
            RunEvent::Exit => {
                let app = handle.state::<Arc<App>>();
                if let Some(server) = app.server.as_ref().filter(|_| app.is_server()) {
                    server.quit();
                    // A start in progress sees the stop and takes down what it started; one that
                    // finished just before it is stopped by the second call.
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                    while app
                        .server_starting
                        .load(std::sync::atomic::Ordering::Acquire)
                        && std::time::Instant::now() < deadline
                    {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    server.stop();
                }
            }
            _ => {}
        });
}

/// Set while the "quit and stop the server?" question is open, so a second close does not ask again.
static ASKING_TO_QUIT: AtomicBool = AtomicBool::new(false);

/// With "keep running" off, closing the server's window quits the app, and the server with it, once
/// the person agrees: nobody else can open Gomfeed afterwards.
fn ask_to_quit(handle: &tauri::AppHandle, app: &App) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    if ASKING_TO_QUIT.swap(true, Ordering::SeqCst) {
        return;
    }
    let t = |key: &str| app.strings.get(key);
    let handle_for_answer = handle.clone();
    handle
        .dialog()
        .message(t("server.quitOnClose.body"))
        .title(t("server.quitOnClose.title"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            t("server.quitOnClose.quit"),
            t("server.quitOnClose.cancel"),
        ))
        .show(move |quit| {
            ASKING_TO_QUIT.store(false, Ordering::SeqCst);
            if quit {
                // An exit with a code is not held back for the tray; `RunEvent::Exit` stops the server.
                handle_for_answer.exit(0);
            }
        });
}

#[cfg(test)]
mod tests {
    /// The command names in `generate_handler!`, in `build.rs` and as `allow-*` in the capability file
    /// must agree: Tauri refuses a call from the window to any command missing from the last two.
    #[test]
    fn every_command_is_allowed_for_the_window() {
        let main = include_str!("main.rs");
        let start = main
            .find("generate_handler![")
            .expect("main.rs registers its commands");
        let list = &main[start..start + main[start..].find(']').unwrap()];
        let handled: Vec<&str> = list
            .lines()
            .skip(1)
            .filter_map(|line| line.trim().strip_suffix(','))
            .map(|path| path.rsplit("::").next().unwrap())
            .collect();
        assert!(handled.len() > 10, "read the command list: {handled:?}");

        let build = include_str!("../build.rs");
        let declared = &build[build.find("const COMMANDS").unwrap()..];
        let declared = &declared[..declared.find("];").unwrap()];
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let allowed: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| p.as_str())
            .collect();

        for command in &handled {
            assert!(
                declared.contains(&format!("\"{command}\"")),
                "{command} is not in build.rs COMMANDS"
            );
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(
                allowed.contains(&permission.as_str()),
                "{permission} is not in capabilities/default.json"
            );
        }
        let declared_count = declared.matches("\",").count();
        assert_eq!(
            declared_count,
            handled.len(),
            "build.rs lists a command main.rs does not register"
        );
    }
}
