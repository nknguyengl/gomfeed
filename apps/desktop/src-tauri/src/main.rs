//! Gomfeed for the desktop: sets up the agent for members who never open a terminal, or runs the whole
//! Gomfeed server on this computer, then stays in the menu bar / tray. The agent's work is done by its
//! own `gomfeed` CLI; the server's by the supervisor in `server`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod address;
mod agent_logs;
mod app;
mod app_update;
mod chrome;
mod cli;
mod diagnostics;
mod engine;
mod host;
mod i18n;
mod member;
mod prefs;
mod process;
mod server;
mod state;
mod tray;
mod usage;
mod version;
mod window;
mod wizard;

use app::App;
use std::sync::Arc;
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

/// Started at login: stay in the tray unless something needs the member.
const TRAY_ARG: &str = "--tray";
/// Prints the app's version and exits, without a window (the release smoke test runs it).
const VERSION_ARG: &str = "--version";

fn main() {
    // The build's assets and version; making it starts nothing, so the windowless modes can read it.
    let context = tauri::generate_context!();
    // Windowless modes of the bundled server, before anything of Tauri starts.
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some(server::watchdog::ARG) => std::process::exit(server::watchdog::run(&args[1..])),
        Some(server::check::ARG) => std::process::exit(server::check::run(&args[1..])),
        Some(server::update_check::ARG) => {
            std::process::exit(server::update_check::run(&args[1..]))
        }
        // The Windows uninstaller counts the removal, before the single-instance check could catch it.
        // The version is the running build's: a release sets it at build time, not in package.json.
        Some(usage::ARG) => {
            let version = context.package_info().version.to_string();
            std::process::exit(usage::run(&args[1..], &version))
        }
        _ => {}
    }
    if std::env::args().any(|a| a == VERSION_ARG) {
        println!("{}", context.package_info().version);
        return;
    }
    let started_for_tray = std::env::args().any(|a| a == TRAY_ARG);
    let builder = tauri::Builder::default();
    // Tauri's default menu quits at once on Cmd+Q; this one closes the window like its red button.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(window::app_menu);
    builder
        // First, so a second launch only brings the wizard forward.
        .plugin(tauri_plugin_single_instance::init(|handle, _argv, _cwd| {
            window::show_main(handle)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![TRAY_ARG]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            member::member_state,
            member::switch_workspace,
            member::set_paused,
            member::fit_member_window,
            member::sign_out,
            member::add_profile,
            member::remove_profile,
            member::open_profile_named,
            member::set_autostart,
            member::uninstall,
            member::show_app_removal,
            member::open_agent_logs,
            agent_logs::agent_logs,
            diagnostics::save_agent_diagnostics,
            diagnostics::save_server_diagnostics,
            diagnostics::reveal_diagnostics,
            member::open_agent_window,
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
            host::set_language,
            host::usage_stats,
            host::set_usage_stats,
            host::check_llm_key,
            host::import_env_file,
            app_update::app_update_state,
            app_update::app_update_take_open,
            app_update::app_update_check,
            app_update::app_update_install,
        ])
        .on_menu_event(|handle, event| {
            if event.id() == window::MENU_CLOSE {
                window::close_from_menu(handle);
            }
        })
        .setup(move |tauri_app| {
            // No Dock icon until the window shows (`window::show_main`): the policy the app launches
            // with, which would otherwise be a regular app's.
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
            handle.manage(Arc::new(app_update::AppUpdater::new(
                app.app_version.clone(),
            )));

            if !app.in_applications {
                // Only the "move to Applications" screen; no tray, no start-at-login.
                window::show_main(&handle);
                return Ok(());
            }
            let prefs = app
                .config_dir
                .as_deref()
                .map(prefs::Prefs::load)
                .unwrap_or_default();
            let _ = host::apply_open_at_login(&handle, prefs.open_at_login);
            // Counted only from the installed app, never from the disk image, and off the main thread.
            if let Some(dir) = app.config_dir.clone() {
                let role = usage::role_name(app.role());
                let version = app.app_version.clone();
                std::thread::spawn(move || usage::report_installed(&dir, &version, role));
            }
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
            app_update::start_daily_check(handle.clone());
            // Right after an update the window comes back, even for an app started at login. The mark is
            // taken on every start, so it never outlives the start that follows the update.
            let reopened = app_update::take_reopen(app.config_dir.as_deref());
            let for_tray = started_for_tray && !reopened;
            tray::start_poll(handle, app, for_tray);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. }
                if window::guards_close(window.label())
                    && window::request_close(window.app_handle()) =>
            {
                api.prevent_close();
            }
            // The agent's window closes for real: Gomfeed leaves the Dock once no window shows.
            WindowEvent::Destroyed if !window::guards_close(window.label()) => {
                window::fit_dock(window.app_handle(), Some(window.label()));
            }
            _ => {}
        })
        .build(context)
        .expect("Gomfeed could not start")
        .run(|handle, event| match event {
            // The last window closing must not end the tray; only "Quit" (exit with a code) does.
            RunEvent::ExitRequested {
                code: None, api, ..
            } if handle.state::<Arc<App>>().in_applications => api.prevent_exit(),
            // A click on the Dock icon brings a window back: the main one, or the agent's alone.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => window::reopen(handle),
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
