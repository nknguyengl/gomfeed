//! The menu bar / tray icon: the agent's state on top, the everyday actions under it, refreshed every
//! 30 seconds and right after each action. In the server role it shows the server's state instead.
use crate::app::{self, App, Snapshot};
use crate::app_update::{self, AppUpdater};
use crate::cli::{AgentStatus, DaemonAction};
use crate::server::Phase;
use crate::server::remote::ShareStep;
use crate::state::TrayState;
use crate::window;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

const TRAY_ID: &str = "gomfeed";
const APP_UPDATE_ID: &str = "appUpdate";
const POLL: Duration = Duration::from_secs(30);
/// doctor reaches the hub and reads the profile windows: once every this many polls.
const DOCTOR_EVERY: u32 = 10;

fn state_key(state: TrayState) -> &'static str {
    match state {
        TrayState::NotInstalled => "tray.notInstalled",
        TrayState::NeedsUpdate => "tray.needsUpdate",
        TrayState::NeedGomfeedLogin => "tray.needGomfeedLogin",
        TrayState::NeedNetworkLogin => "tray.needNetworkLogin",
        TrayState::Running => "tray.running",
        TrayState::Paused => "tray.paused",
        TrayState::Unknown => "tray.unknown",
    }
}

fn server_state_key(phase: Phase) -> &'static str {
    match phase {
        Phase::Starting => "tray.serverStarting",
        Phase::Running => "tray.serverRunning",
        Phase::Failed => "tray.serverFailed",
        Phase::Stopped | Phase::Stopping => "tray.serverStopped",
    }
}

/// A Chrome window's name in the menu: the agent's first window is called "Default", which reads as
/// jargon, so it gets the member's own word for it.
fn profile_label(name: &str, t: &impl Fn(&str) -> String) -> String {
    if name == "Default" {
        t("tray.defaultProfile")
    } else {
        name.to_string()
    }
}

/// Whether the wizard should open by itself at start-up for this state.
pub fn wants_wizard(state: TrayState) -> bool {
    matches!(
        state,
        TrayState::NotInstalled | TrayState::NeedsUpdate | TrayState::NeedGomfeedLogin
    )
}

/// The window item's label: the setup steps until Gomfeed is set up here, then the window of its settings.
fn window_key(state: TrayState) -> &'static str {
    if wants_wizard(state) || state == TrayState::Unknown {
        "tray.openWizard"
    } else {
        "tray.memberWindow"
    }
}

fn build_menu(handle: &AppHandle, app: &App, snap: Option<&Snapshot>) -> tauri::Result<Menu<Wry>> {
    let t = |k: &str| app.t(k);
    let tray_state = snap.map_or(TrayState::Unknown, |s| s.tray);
    let status = snap.and_then(|s| s.status.as_ref());
    let menu = Menu::new(handle)?;
    menu.append(&MenuItem::with_id(
        handle,
        "status",
        format!("Gomfeed: {}", t(state_key(tray_state))),
        // Enabled so the OS draws the menu's only statement of Gomfeed's condition at full contrast; it
        // opens the window where that condition is fixed.
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(handle)?)?;
    append_app_update(handle, app, &menu)?;

    // One Chrome window is the usual case: a plain item opens it. Several get a submenu of their names.
    let profiles = status.map(|s| s.profiles.as_slice()).unwrap_or_default();
    if let [_] = profiles {
        menu.append(&MenuItem::with_id(
            handle,
            "profile:0",
            t("tray.openProfile"),
            true,
            None::<&str>,
        )?)?;
    } else {
        let open_profile = Submenu::new(handle, t("tray.openProfile"), !profiles.is_empty())?;
        for (i, p) in profiles.iter().enumerate() {
            open_profile.append(&MenuItem::with_id(
                handle,
                format!("profile:{i}"),
                profile_label(&p.name, &t),
                true,
                None::<&str>,
            )?)?;
        }
        menu.append(&open_profile)?;
    }
    let logged_in = status.is_some_and(|s| s.logged_in);
    match tray_state {
        TrayState::Paused => menu.append(&MenuItem::with_id(
            handle,
            "resume",
            t("tray.resume"),
            true,
            None::<&str>,
        )?)?,
        _ => menu.append(&MenuItem::with_id(
            handle,
            "pause",
            t("tray.pause"),
            logged_in && status.is_some_and(|s| s.running),
            None::<&str>,
        )?)?,
    }
    // Posting comments: only once the agent is signed in, labelled with what a click does.
    if let Some(key) = writes_key(status) {
        menu.append(&MenuItem::with_id(
            handle,
            "writes",
            t(key),
            true,
            None::<&str>,
        )?)?;
    }
    menu.append(&MenuItem::with_id(
        handle,
        "hub",
        t("tray.openHub"),
        app.hub_url().is_some(),
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        handle,
        "wizard",
        t(window_key(tray_state)),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        handle,
        "logs",
        t("tray.openLogs"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(handle)?)?;
    menu.append(&MenuItem::with_id(
        handle,
        "quit",
        t("tray.quit"),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// The server role's menu: its state, opening Gomfeed in the browser, the window, the logs, and a quit
/// that says the server stops with the app.
fn build_server_menu(handle: &AppHandle, app: &App, phase: Phase) -> tauri::Result<Menu<Wry>> {
    let t = |k: &str| app.t(k);
    let menu = Menu::new(handle)?;
    menu.append(&MenuItem::with_id(
        handle,
        "status",
        server_label(app, phase),
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(handle)?)?;
    append_app_update(handle, app, &menu)?;
    for (id, key, enabled) in [
        ("hub", "tray.openHub", app.hub_url().is_some()),
        ("wizard", "tray.serverWindow", true),
        ("logs", "tray.openLogs", true),
    ] {
        menu.append(&MenuItem::with_id(
            handle,
            id,
            t(key),
            enabled,
            None::<&str>,
        )?)?;
    }
    menu.append(&PredefinedMenuItem::separator(handle)?)?;
    menu.append(&MenuItem::with_id(
        handle,
        "quit",
        t("tray.serverQuit"),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// The server's state, and that sharing stopped working when it did.
/// While a newer app is found: one item that updates it (in the server role, opens the Updates tab).
fn append_app_update(handle: &AppHandle, app: &App, menu: &Menu<Wry>) -> tauri::Result<()> {
    let found = handle
        .try_state::<Arc<AppUpdater>>()
        .and_then(|u| u.found_version());
    if let Some(version) = found {
        menu.append(&MenuItem::with_id(
            handle,
            APP_UPDATE_ID,
            app_update_label(app, &version),
            true,
            None::<&str>,
        )?)?;
    }
    Ok(())
}

fn app_update_label(app: &App, version: &str) -> String {
    app.t("tray.appUpdate").replace("{version}", version)
}

fn server_label(app: &App, phase: Phase) -> String {
    let lost = app
        .server
        .as_ref()
        .is_some_and(|s| s.share().step == ShareStep::Lost);
    let mut label = format!("Gomfeed: {}", app.t(server_state_key(phase)));
    if lost && phase == Phase::Running {
        label.push_str(" · ");
        label.push_str(&app.t("tray.shareLost"));
    }
    label
}

fn apply_server(handle: &AppHandle, app: &App) -> Phase {
    let phase = app
        .server
        .as_ref()
        .map_or(Phase::Stopped, |s| s.status().phase);
    if let Some(tray) = handle.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_server_menu(handle, app, phase) {
            let _ = tray.set_menu(Some(menu));
        }
        let _ = tray.set_tooltip(Some(server_label(app, phase)));
    }
    phase
}

/// The posting item's label: what clicking it does, or no item while the agent is not signed in.
fn writes_key(status: Option<&AgentStatus>) -> Option<&'static str> {
    let status = status.filter(|s| s.logged_in)?;
    Some(if status.writes {
        "tray.writesOff"
    } else {
        "tray.writesOn"
    })
}

/// Turning posting off is done at once; turning it on opens the window, which asks first.
fn on_writes(handle: &AppHandle, app: Arc<App>) {
    let writes = app
        .last()
        .and_then(|s| s.status)
        .is_some_and(|s| s.logged_in && s.writes);
    if writes {
        run_off_main(app, |app| {
            if let Some(found) = app.last().and_then(|s| s.located) {
                let _ = app.cli(&found).writes(false);
            }
        });
    } else {
        app.ask_writes_confirm();
        window::show_main(handle);
    }
}

fn apply(handle: &AppHandle, app: &App, snap: &Snapshot) {
    let Some(tray) = handle.tray_by_id(TRAY_ID) else {
        return;
    };
    if let Ok(menu) = build_menu(handle, app, Some(snap)) {
        let _ = tray.set_menu(Some(menu));
    }
    let _ = tray.set_tooltip(Some(format!("Gomfeed: {}", app.t(state_key(snap.tray)))));
}

pub fn create(handle: &AppHandle, app: &Arc<App>) -> tauri::Result<()> {
    let builder = TrayIconBuilder::with_id(TRAY_ID);
    // macOS draws a template icon in the menu bar's own colour; Windows shows the colour logo.
    let builder = if cfg!(target_os = "macos") {
        builder.icon_templated(Image::from_bytes(include_bytes!(
            "../icons/tray-template.png"
        ))?)
    } else {
        builder.icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
    };
    builder
        .tooltip("Gomfeed")
        .menu(&build_menu(handle, app, None)?)
        .show_menu_on_left_click(true)
        .on_menu_event(on_menu)
        .build(handle)?;
    Ok(())
}

/// Shows the state now: the server's in the server role, the agent's otherwise. Returns the agent's
/// state, or None in the server role.
fn refresh(handle: &AppHandle, app: &App, with_doctor: bool) -> Option<TrayState> {
    if app.is_server() {
        apply_server(handle, app);
        return None;
    }
    let snap = app.look(with_doctor);
    apply(handle, app, &snap);
    Some(snap.tray)
}

/// Starts the poll thread. The first look decides whether the window opens by itself: always when the
/// member opened the app, and at login only when the agent needs the member.
pub fn start_poll(handle: AppHandle, app: Arc<App>, started_for_tray: bool) {
    let (tx, rx) = mpsc::channel::<bool>();
    app.set_refresh(tx);
    std::thread::spawn(move || {
        let first = refresh(&handle, &app, true);
        if !started_for_tray || first.is_some_and(wants_wizard) {
            window::show_main(&handle);
        }
        let mut polls = 0u32;
        loop {
            let with_doctor = match rx.recv_timeout(POLL) {
                Ok(doctor) => doctor,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    polls += 1;
                    polls.is_multiple_of(DOCTOR_EVERY)
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            };
            refresh(&handle, &app, with_doctor);
        }
    });
}

fn on_menu(handle: &AppHandle, event: MenuEvent) {
    let app = handle.state::<Arc<App>>().inner().clone();
    let id = event.id().as_ref().to_string();
    match id.as_str() {
        "status" | "wizard" => window::show_main(handle),
        "hub" => {
            if let Some(url) = app.open_address() {
                app::open_url(&url);
            }
        }
        "logs" => {
            if let Some(dir) = app.logs_dir() {
                app::open_folder(&dir);
            }
        }
        // Only the tray quits. The background agent keeps running; a server on this computer stops with
        // the app. Each menu says which.
        "quit" => handle.exit(0),
        APP_UPDATE_ID => app_update::from_tray(handle, &app),
        "writes" => on_writes(handle, app),
        "pause" | "resume" => run_off_main(app, move |app| {
            let action = if id == "pause" {
                DaemonAction::Stop
            } else {
                DaemonAction::Start
            };
            if let Some(found) = app.last().and_then(|s| s.located) {
                let _ = app.cli(&found).daemon(action);
            }
        }),
        other => {
            let Some(index) = other
                .strip_prefix("profile:")
                .and_then(|i| i.parse::<usize>().ok())
            else {
                return;
            };
            run_off_main(app, move |app| {
                let snap = app.last();
                let (Some(found), Some(profile)) = (
                    snap.as_ref().and_then(|s| s.located.clone()),
                    snap.as_ref()
                        .and_then(|s| s.status.as_ref())
                        .and_then(|s| s.profiles.get(index))
                        .map(|p| p.name.clone()),
                ) else {
                    return;
                };
                let _ = app.cli(&found).profile_open(&profile);
            });
        }
    }
}

/// Menu actions run the CLI on a thread of their own, then refresh the menu.
fn run_off_main(app: Arc<App>, work: impl FnOnce(&App) + Send + 'static) {
    std::thread::spawn(move || {
        work(&app);
        app.request_refresh(false);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_chrome_window_gets_a_plain_name() {
        use crate::i18n::{Lang, Strings};
        let t = |k: &str| Strings::of(Lang::Vi).get(k);
        assert_eq!(profile_label("Default", &t), "Chrome chính");
        assert_eq!(profile_label("Bán hàng", &t), "Bán hàng");
    }

    #[test]
    fn the_wizard_opens_by_itself_only_when_the_member_must_act() {
        assert!(wants_wizard(TrayState::NotInstalled));
        assert!(wants_wizard(TrayState::NeedGomfeedLogin));
        assert!(wants_wizard(TrayState::NeedsUpdate));
        assert!(!wants_wizard(TrayState::Running));
        assert!(!wants_wizard(TrayState::Paused));
        assert!(!wants_wizard(TrayState::NeedNetworkLogin));
    }

    #[test]
    fn the_window_item_opens_the_settings_once_set_up() {
        assert_eq!(window_key(TrayState::NotInstalled), "tray.openWizard");
        assert_eq!(window_key(TrayState::NeedGomfeedLogin), "tray.openWizard");
        assert_eq!(window_key(TrayState::Unknown), "tray.openWizard");
        assert_eq!(window_key(TrayState::Running), "tray.memberWindow");
        assert_eq!(window_key(TrayState::Paused), "tray.memberWindow");
        assert_eq!(window_key(TrayState::NeedNetworkLogin), "tray.memberWindow");
    }

    fn status(logged_in: bool, writes: bool) -> AgentStatus {
        crate::cli::parse_json(&format!(
            r#"{{"loggedIn":{logged_in},"version":"0.2.0","writes":{writes}}}"#
        ))
        .unwrap()
    }

    #[test]
    fn the_posting_item_says_what_a_click_does_once_signed_in() {
        assert_eq!(writes_key(None), None);
        assert_eq!(writes_key(Some(&status(false, false))), None);
        assert_eq!(
            writes_key(Some(&status(true, false))),
            Some("tray.writesOn")
        );
        assert_eq!(
            writes_key(Some(&status(true, true))),
            Some("tray.writesOff")
        );
    }

    #[test]
    fn the_posting_labels_exist_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for key in [
                "tray.writesOn",
                "tray.writesOff",
                "tray.appUpdate",
                "tray.memberWindow",
            ] {
                assert_ne!(s.get(key), key);
            }
        }
    }

    #[test]
    fn every_server_phase_and_item_has_a_label_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        let phases = [
            Phase::Stopped,
            Phase::Starting,
            Phase::Running,
            Phase::Stopping,
            Phase::Failed,
        ];
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for key in phases.map(server_state_key).into_iter().chain([
                "tray.serverWindow",
                "tray.serverQuit",
                "tray.shareLost",
            ]) {
                assert_ne!(s.get(key), key);
            }
        }
    }

    #[test]
    fn every_state_has_a_label_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        let states = [
            TrayState::NotInstalled,
            TrayState::NeedsUpdate,
            TrayState::NeedGomfeedLogin,
            TrayState::NeedNetworkLogin,
            TrayState::Running,
            TrayState::Paused,
            TrayState::Unknown,
        ];
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for st in states {
                assert_ne!(s.get(state_key(st)), state_key(st));
            }
        }
    }
}
