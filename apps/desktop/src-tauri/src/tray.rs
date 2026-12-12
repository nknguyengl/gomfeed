//! The menu bar / tray icon: the agent's state on top, the everyday actions under it, refreshed every
//! 30 seconds and right after each action. In the server role it shows the server's state instead, with
//! a submenu of its own for that computer's agent: its state, its everyday actions and its window.
use crate::app::{self, App, Snapshot};
use crate::app_update::{self, AppUpdater};
use crate::cli::{AgentStatus, DaemonAction, ProfileState};
use crate::server::Phase;
use crate::server::remote::ShareStep;
use crate::state::TrayState;
use crate::window;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

const TRAY_ID: &str = "gomfeed";
const APP_UPDATE_ID: &str = "appUpdate";
/// The server role's item that opens the window of that computer's own agent.
const AGENT_WINDOW_ID: &str = "agentWindow";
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

    let profiles = status.map(|s| s.profiles.as_slice()).unwrap_or_default();
    append_profiles(handle, app, &menu, profiles)?;
    append_pause(handle, app, &menu, pause_item(tray_state, status))?;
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

/// The tray's menu or one of its submenus, which take items alike.
trait Items {
    fn add(&self, item: &dyn IsMenuItem<Wry>) -> tauri::Result<()>;
}

impl Items for Menu<Wry> {
    fn add(&self, item: &dyn IsMenuItem<Wry>) -> tauri::Result<()> {
        self.append(item)
    }
}

impl Items for Submenu<Wry> {
    fn add(&self, item: &dyn IsMenuItem<Wry>) -> tauri::Result<()> {
        self.append(item)
    }
}

/// Opening a Chrome window. One is the usual case: a plain item opens it. Several get a submenu of
/// their names.
fn append_profiles(
    handle: &AppHandle,
    app: &App,
    menu: &impl Items,
    profiles: &[ProfileState],
) -> tauri::Result<()> {
    let t = |k: &str| app.t(k);
    if let [_] = profiles {
        menu.add(&MenuItem::with_id(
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
        menu.add(&open_profile)?;
    }
    Ok(())
}

/// Pause or resume: the item's id, its label and whether a click does anything.
#[derive(Debug, PartialEq)]
struct PauseItem {
    id: &'static str,
    key: &'static str,
    enabled: bool,
}

/// Resume while paused; otherwise pause, which works only while a signed-in agent runs.
fn pause_item(state: TrayState, status: Option<&AgentStatus>) -> PauseItem {
    if state == TrayState::Paused {
        return PauseItem {
            id: "resume",
            key: "tray.resume",
            enabled: true,
        };
    }
    PauseItem {
        id: "pause",
        key: "tray.pause",
        enabled: status.is_some_and(|s| s.logged_in && s.running),
    }
}

fn append_pause(
    handle: &AppHandle,
    app: &App,
    menu: &impl Items,
    item: PauseItem,
) -> tauri::Result<()> {
    menu.add(&MenuItem::with_id(
        handle,
        item.id,
        app.t(item.key),
        item.enabled,
        None::<&str>,
    )?)?;
    Ok(())
}

/// One item of the server role's submenu for that computer's own agent.
#[derive(Debug, PartialEq)]
enum AgentItem<'a> {
    /// The agent's state, which is not clicked: what it does once signed in, "not connected" before.
    State(&'static str),
    Profiles(&'a [ProfileState]),
    Pause(PauseItem),
    Separator,
    /// Opens the agent's window, where it is set up and managed.
    Window,
}

/// The agent's submenu: its state, its Chrome windows and pause or resume once it is signed in, with the
/// ids the member's menu uses, then its window. Before it is signed in, only the way to its window.
fn agent_items(snap: Option<&Snapshot>) -> Vec<AgentItem<'_>> {
    let signed_in = snap.and_then(|snap| {
        snap.status
            .as_ref()
            .filter(|s| s.logged_in)
            .map(|status| (snap.tray, status))
    });
    match signed_in {
        Some((tray, status)) => vec![
            AgentItem::State(state_key(tray)),
            AgentItem::Profiles(&status.profiles),
            AgentItem::Pause(pause_item(tray, Some(status))),
            AgentItem::Separator,
            AgentItem::Window,
        ],
        None => vec![
            AgentItem::State("tray.agentNotConnected"),
            AgentItem::Window,
        ],
    }
}

fn agent_submenu(
    handle: &AppHandle,
    app: &App,
    agent: Option<&Snapshot>,
) -> tauri::Result<Submenu<Wry>> {
    let t = |k: &str| app.t(k);
    let submenu = Submenu::new(handle, t("tray.agentMenu"), true)?;
    for item in agent_items(agent) {
        match item {
            AgentItem::State(key) => {
                submenu.add(&MenuItem::new(handle, t(key), false, None::<&str>)?)?
            }
            AgentItem::Profiles(profiles) => append_profiles(handle, app, &submenu, profiles)?,
            AgentItem::Pause(pause) => append_pause(handle, app, &submenu, pause)?,
            AgentItem::Separator => submenu.add(&PredefinedMenuItem::separator(handle)?)?,
            AgentItem::Window => submenu.add(&MenuItem::with_id(
                handle,
                AGENT_WINDOW_ID,
                t("tray.agentWindow"),
                true,
                None::<&str>,
            )?)?,
        }
    }
    Ok(submenu)
}

/// The server role's menu: its state, opening Gomfeed in the browser, the window, the logs, the submenu
/// of this computer's own agent, and a quit that says the server stops with the app.
fn build_server_menu(
    handle: &AppHandle,
    app: &App,
    phase: Phase,
    agent: Option<&Snapshot>,
) -> tauri::Result<Menu<Wry>> {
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
    menu.append(&agent_submenu(handle, app, agent)?)?;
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

fn apply_server(handle: &AppHandle, app: &App, agent: Option<&Snapshot>) -> Phase {
    let phase = app
        .server
        .as_ref()
        .map_or(Phase::Stopped, |s| s.status().phase);
    if let Some(tray) = handle.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_server_menu(handle, app, phase, agent) {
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

/// Shows the state now: the server's in the server role, with its own agent's when one is installed;
/// the agent's otherwise. Returns the agent's state, or None in the server role, whose window never
/// opens by itself for the agent.
fn refresh(handle: &AppHandle, app: &App, with_doctor: bool) -> Option<TrayState> {
    if app.is_server() {
        // The server's state at once, with the agent as last read: reading it again can take a while
        // (its check reaches Gomfeed), and reads nothing while no agent is installed here.
        apply_server(handle, app, app.last().as_ref());
        let agent = app.look(with_doctor);
        apply_server(handle, app, Some(&agent));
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
        // The server's window opens without waiting on the agent's first read.
        let server = app.is_server();
        if server && !started_for_tray {
            window::show_main(&handle);
        }
        let first = refresh(&handle, &app, true);
        if !server && (!started_for_tray || first.is_some_and(wants_wizard)) {
            window::show_main(&handle);
        }
        let mut polls = 0u32;
        loop {
            let mut with_doctor = match rx.recv_timeout(POLL) {
                Ok(doctor) => doctor,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    polls += 1;
                    polls.is_multiple_of(DOCTOR_EVERY)
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            };
            // Requests made meanwhile (each step of a server start asks) are answered by one read.
            while let Ok(doctor) = rx.try_recv() {
                with_doctor |= doctor;
            }
            refresh(&handle, &app, with_doctor);
        }
    });
}

fn on_menu(handle: &AppHandle, event: MenuEvent) {
    let app = handle.state::<Arc<App>>().inner().clone();
    let id = event.id().as_ref().to_string();
    match id.as_str() {
        "status" | "wizard" => window::show_main(handle),
        AGENT_WINDOW_ID => window::show_agent(handle),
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

    /// What `look` saw: the agent's own words, read as the tray reads them.
    fn seen(tray: TrayState, status: Option<&str>) -> Snapshot {
        Snapshot {
            located: None,
            engine_version: None,
            verdict: crate::engine::Verdict::Current,
            status: status.map(|json| crate::cli::parse_json(json).unwrap()),
            error: None,
            tray,
        }
    }

    #[test]
    fn the_servers_agent_submenu_only_opens_its_window_until_it_is_signed_in() {
        let not_connected = [
            AgentItem::State("tray.agentNotConnected"),
            AgentItem::Window,
        ];
        assert_eq!(agent_items(None), not_connected);
        assert_eq!(
            agent_items(Some(&seen(TrayState::NotInstalled, None))),
            not_connected
        );
        let signed_out = seen(
            TrayState::NeedGomfeedLogin,
            Some(r#"{"loggedIn":false,"version":"0.2.0","running":true}"#),
        );
        assert_eq!(agent_items(Some(&signed_out)), not_connected);
    }

    #[test]
    fn the_servers_agent_submenu_pauses_a_running_agent() {
        let snap = seen(
            TrayState::Running,
            Some(
                r#"{"loggedIn":true,"version":"0.2.0","running":true,"profiles":[{"name":"Default","chromeProfile":true}]}"#,
            ),
        );
        let items = agent_items(Some(&snap));
        let profiles = &snap.status.as_ref().unwrap().profiles;
        assert_eq!(
            items,
            [
                AgentItem::State("tray.running"),
                AgentItem::Profiles(profiles),
                AgentItem::Pause(PauseItem {
                    id: "pause",
                    key: "tray.pause",
                    enabled: true
                }),
                AgentItem::Separator,
                AgentItem::Window,
            ]
        );
    }

    #[test]
    fn the_servers_agent_submenu_resumes_a_paused_agent() {
        let snap = seen(
            TrayState::Paused,
            Some(r#"{"loggedIn":true,"version":"0.2.0","running":false}"#),
        );
        let items = agent_items(Some(&snap));
        assert_eq!(items[0], AgentItem::State("tray.paused"));
        assert_eq!(
            items[2],
            AgentItem::Pause(PauseItem {
                id: "resume",
                key: "tray.resume",
                enabled: true
            })
        );
    }

    #[test]
    fn the_servers_agent_submenu_lists_each_chrome_window() {
        let snap = seen(
            TrayState::Running,
            Some(
                r#"{"loggedIn":true,"version":"0.2.0","running":true,"profiles":[{"name":"Default","chromeProfile":true},{"name":"sales","chromeProfile":true}]}"#,
            ),
        );
        let AgentItem::Profiles(profiles) = &agent_items(Some(&snap))[1] else {
            panic!("the Chrome windows come second");
        };
        let names: Vec<&str> = profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["Default", "sales"]);
    }

    #[test]
    fn the_agents_submenu_labels_exist_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for key in [
                "tray.agentMenu",
                "tray.agentNotConnected",
                "tray.agentWindow",
            ] {
                assert_ne!(s.get(key), key);
            }
        }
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
