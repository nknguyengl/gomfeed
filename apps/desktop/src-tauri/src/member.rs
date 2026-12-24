//! The commands of the member window, for what used to take the `gomfeed` CLI in a terminal: the
//! workspace this computer works for, its Chrome profiles, starting at login, and removing Gomfeed. Each
//! runs the agent's own CLI, as the wizard's do; the window passes a name or a yes/no, never a path.
use crate::app::{self, App, UiError};
use crate::cli::{AgentStatus, Autostart, Cli, CliError, DaemonAction, PreviousAgent};
use crate::engine;
use crate::host;
use crate::prefs::Prefs;
use crate::state::TrayState;
use crate::wizard::{blocking, local_login};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, LogicalSize, State, WebviewWindow};

type AppState<'a> = State<'a, Arc<App>>;

/// The workspace this computer works for.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// None when the Gomfeed server could not be asked (offline, or too old to say).
    pub workspace_name: Option<String>,
    pub workspace_id: String,
    pub hub_url: Option<String>,
    pub owner_name: Option<String>,
    pub agent_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberProfile {
    pub name: String,
    /// The profile has its Chrome folder: someone opened it at least once.
    pub chrome_profile: bool,
    /// The networks its open window is logged in to; None while unknown (window closed).
    pub networks: Option<Vec<String>>,
    pub window_open: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberState {
    /// What the tray says of this computer: running, paused, a login needed.
    pub tray: TrayState,
    pub logged_in: bool,
    pub account: Option<Account>,
    pub profiles: Vec<MemberProfile>,
    /// The background agent and the app both start at login; on the server's computer, the agent alone.
    /// None while it cannot be set: the engine does not say, or the background agent was never started.
    pub autostart: Option<bool>,
    /// This computer runs Gomfeed too, and its own agent reads for it: the window hides what would
    /// stop the server (removing Gomfeed) and says the switch starts the agent only.
    pub server: bool,
    pub running: bool,
    pub engine_version: Option<String>,
    pub app_version: String,
    pub logs_dir: Option<String>,
    /// The engine answered with an error.
    pub error: Option<UiError>,
}

fn not_installed() -> UiError {
    UiError::from(CliError::new("NEED_SETUP", "gomfeed is not installed"))
}

fn installed_cli(app: &App) -> Result<Cli, UiError> {
    let found = engine::locate_here().ok_or_else(not_installed)?;
    Ok(app.cli(&found))
}

fn prefs_of(app: &App) -> Prefs {
    app.config_dir
        .as_deref()
        .map(Prefs::load)
        .unwrap_or_default()
}

/// On when the background agent starts at login and so does the app; the window shows one switch. On
/// the server's computer the app starting at login is the server's setting, so the switch is the agent's.
fn autostart_shown(agent: Option<Autostart>, open_at_login: bool, server: bool) -> Option<bool> {
    match agent? {
        Autostart::NotSetUp => None,
        Autostart::On => Some(server || open_at_login),
        Autostart::Off => Some(false),
    }
}

/// What only a member's computer may do: on the server's computer it would stop Gomfeed itself.
fn member_only(server: bool, what: &str) -> Result<(), UiError> {
    if server {
        return Err(UiError::from(CliError::new(
            "NOT_FOR_SERVER",
            format!("{what} is not done from the computer that runs Gomfeed"),
        )));
    }
    Ok(())
}

/// What only the server's computer has: a member's computer has one window, its own agent's.
fn server_only(server: bool, what: &str) -> Result<(), UiError> {
    if !server {
        return Err(UiError::from(CliError::new(
            "SERVER_ONLY",
            format!("{what} is only on the computer that runs Gomfeed"),
        )));
    }
    Ok(())
}

/// Opens the window of the server's computer's own agent, or brings it forward when it is open.
#[tauri::command]
pub fn open_agent_window(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    server_only(state.is_server(), "the agent's own window")?;
    crate::window::show_agent(&handle);
    Ok(())
}

/// Everything the four parts of the member window show, read in one go: the status, the login with the
/// workspace's name, and the profiles' windows, side by side.
#[tauri::command]
pub async fn member_state(state: AppState<'_>) -> Result<MemberState, UiError> {
    let app = state.inner().clone();
    Ok(blocking(move || {
        let found = engine::locate_here();
        let (snap, auth, windows) = std::thread::scope(|scope| {
            let auth = scope.spawn(|| found.as_ref().map(|f| app.cli(f).auth_status()));
            let windows = scope.spawn(|| found.as_ref().map(|f| app.cli(f).profiles_status()));
            let snap = app.look(false);
            (
                snap,
                auth.join().ok().flatten(),
                windows.join().ok().flatten(),
            )
        });
        let status = snap.status.as_ref();
        let logged_in = status.is_some_and(|s| s.logged_in);
        let auth = auth.and_then(Result::ok).filter(|a| a.logged_in);
        let windows = windows
            .and_then(Result::ok)
            .map(|w| w.profiles)
            .unwrap_or_default();
        let account = status.filter(|s| s.logged_in).map(|s| Account {
            workspace_name: auth.as_ref().and_then(|a| a.workspace_name.clone()),
            owner_name: auth.as_ref().and_then(|a| a.owner_name.clone()),
            workspace_id: s.workspace_id.clone().unwrap_or_default(),
            agent_id: s.agent_id.clone().unwrap_or_default(),
            // The agent's own: in the server role App's answer is the server's address.
            hub_url: app::agent_hub_url(Some(s)),
        });
        let profiles = status
            .map(|s| s.profiles.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|p| {
                let window = windows.iter().find(|w| w.name == p.name);
                MemberProfile {
                    name: p.name.clone(),
                    chrome_profile: p.chrome_profile,
                    networks: window.and_then(|w| w.networks.clone()),
                    window_open: window.is_some_and(|w| w.window_open),
                }
            })
            .collect();
        MemberState {
            tray: snap.tray,
            logged_in,
            account,
            profiles,
            autostart: autostart_shown(
                status.and_then(|s| s.autostart),
                prefs_of(&app).open_at_login,
                app.is_server(),
            ),
            server: app.is_server(),
            running: status.is_some_and(|s| s.running),
            engine_version: snap.engine_version.clone(),
            app_version: app.app_version.clone(),
            logs_dir: app::agent_logs_dir(status).map(|d| d.to_string_lossy().into_owned()),
            error: snap.error.clone().map(UiError::from),
        }
    })
    .await)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchResult {
    /// The workspace logged in to: the one left again when the member approved that one.
    pub workspace_id: String,
    /// What became of the agent of the workspace left; None when there was none.
    pub previous: Option<PreviousAgent>,
    /// The background agent could not be restarted on the new login: the member starts it again.
    pub restart_failed: bool,
}

/// Logs this computer in to another workspace, the one the member approves in the browser; the agent
/// of the workspace left is revoked. The approval page goes out as `login-url`, as in the wizard, and the
/// cancel button stops the login, which keeps the workspace there was. The server's own agent stays on
/// the Gomfeed of this computer, as its first login put it.
#[tauri::command]
pub async fn switch_workspace(
    handle: AppHandle,
    state: AppState<'_>,
) -> Result<SwitchResult, UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        let cli = installed_cli(&app)?;
        let local = local_login(&app)?;
        let was_running = cli.status().is_ok_and(|s| s.running);
        app.set_login_url(None);
        let url = local.as_ref().map(|l| l.url.as_str());
        let web_url = local.as_ref().and_then(|l| l.web_url.as_deref());
        let login = cli.switch_login(url, web_url, |url| {
            app.set_login_url(Some(url.to_string()));
            let _ = handle.emit("login-url", ());
        });
        app.set_login_url(None);
        let login = login.map_err(UiError::from)?;
        // The running agent still holds the workspace left, whose key was just revoked.
        let restart_failed = was_running && cli.daemon(DaemonAction::Restart).is_err();
        Ok(SwitchResult {
            workspace_id: login.workspace_id,
            previous: login.previous,
            restart_failed,
        })
    })
    .await;
    state.request_refresh(true);
    result
}

/// Pauses the background agent, or starts it again, as the tray's item does.
#[tauri::command]
pub async fn set_paused(state: AppState<'_>, paused: bool) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let action = if paused {
        DaemonAction::Stop
    } else {
        DaemonAction::Start
    };
    let result = blocking(move || installed_cli(&app)?.daemon(action).map_err(UiError::from)).await;
    state.request_refresh(false);
    result
}

/// Signs this computer out. `revoke` revokes it on the Gomfeed server first and keeps the login when
/// that fails, so the window can ask whether to sign out without it.
#[tauri::command]
pub async fn sign_out(state: AppState<'_>, revoke: bool) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || installed_cli(&app)?.logout(revoke).map_err(UiError::from)).await;
    state.request_refresh(true);
    result
}

/// Adds a Chrome profile; the agent tells the Gomfeed server and restarts if it runs. The tray's
/// "open Chrome" lists it after the refresh.
#[tauri::command]
pub async fn add_profile(state: AppState<'_>, name: String) -> Result<Vec<String>, UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        installed_cli(&app)?
            .profile_add(name.trim())
            .map(|l| l.profiles)
            .map_err(UiError::from)
    })
    .await;
    state.request_refresh(true);
    result
}

/// Removes a Chrome profile from the agent; its Chrome folder, with its logins, stays.
#[tauri::command]
pub async fn remove_profile(state: AppState<'_>, name: String) -> Result<Vec<String>, UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        installed_cli(&app)?
            .profile_remove(&name)
            .map(|l| l.profiles)
            .map_err(UiError::from)
    })
    .await;
    state.request_refresh(true);
    result
}

/// Opens one of the agent's profiles in Chrome, as the tray does.
#[tauri::command]
pub async fn open_profile_named(state: AppState<'_>, name: String) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let cli = installed_cli(&app)?;
        let status = cli.status().map_err(UiError::from)?;
        if !status.profiles.iter().any(|p| p.name == name) {
            return Err(UiError::from(CliError::new(
                "NOT_FOUND",
                format!("{name} is not one of this computer's profiles"),
            )));
        }
        cli.profile_open(&name).map_err(UiError::from)
    })
    .await
}

/// Turns starting at login on or off: for the background agent and the app together on a member's
/// computer, for the agent alone on the server's.
#[tauri::command]
pub async fn set_autostart(
    handle: AppHandle,
    state: AppState<'_>,
    on: bool,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        let cli = installed_cli(&app)?;
        set_starts_at_login(
            on,
            app.is_server(),
            app.config_dir.as_deref(),
            |on| cli.autostart(on),
            |on| host::apply_open_at_login(&handle, on),
        )
    })
    .await;
    state.request_refresh(false);
    result
}

/// The agent first, then on a member's computer the app's setting and its login item; a step that fails
/// puts the ones before it back, so the two never disagree. The server's computer keeps the app's own
/// setting: it starts Gomfeed, and lives in the server's settings.
fn set_starts_at_login(
    on: bool,
    server: bool,
    config_dir: Option<&Path>,
    agent: impl Fn(bool) -> Result<(), CliError>,
    apply_app: impl FnOnce(bool) -> Result<(), String>,
) -> Result<(), UiError> {
    agent(on).map_err(UiError::from)?;
    if server {
        return Ok(());
    }
    let undo_agent = |why: String| {
        let _ = agent(!on);
        UiError::from(CliError::new("INTERNAL", why))
    };
    let Some(dir) = config_dir else {
        return Err(undo_agent("the app has no settings folder".into()));
    };
    let saved = Prefs::load(dir);
    let mut prefs = saved.clone();
    prefs.open_at_login = on;
    prefs
        .save(dir)
        .map_err(|e| undo_agent(format!("could not save the setting: {e}")))?;
    if let Err(e) = apply_app(on) {
        let _ = saved.save(dir);
        return Err(undo_agent(e));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallResult {
    /// This computer was revoked on the Gomfeed server; None when it was not logged in.
    pub revoked: Option<bool>,
    /// Why it could not be revoked, for the window to say.
    pub revoke_error: Option<UiError>,
    pub data_deleted: bool,
    /// The data folders that could not be deleted, and why (a Chrome window still open, on Windows).
    pub data_left: Vec<String>,
}

/// Removes Gomfeed's engine from this computer: revokes it on the Gomfeed server (an unreachable one
/// does not stop the rest), runs the bundled script's uninstall, deletes the agent's data only when
/// `delete_data`, and stops the app starting at login. Each line of the script goes out as
/// `uninstall-log`. The app itself is removed by the member afterwards. Refused on the server's
/// computer: the app no longer starting at login would stop Gomfeed too.
#[tauri::command]
pub async fn uninstall(
    handle: AppHandle,
    state: AppState<'_>,
    delete_data: bool,
) -> Result<UninstallResult, UiError> {
    let app = state.inner().clone();
    member_only(app.is_server(), "removing Gomfeed")?;
    let _busy = app.begin()?;
    let result = blocking(move || {
        let cli = installed_cli(&app)?;
        // Where the data is, as the agent says it, before anything is removed: never guessed. Only
        // deleting needs it: an engine too broken to say still uninstalls, and is revoked if it can be.
        let status = cli.status();
        let folders = if delete_data {
            let status = status.as_ref().map_err(|e| UiError::from(e.clone()))?;
            data_folders(status, home_dir().as_deref())
                .map_err(|why| UiError::from(CliError::new("BAD_INPUT", why)))?
        } else {
            Vec::new()
        };
        let (revoked, revoke_error) = if status.as_ref().map_or(true, |s| s.logged_in) {
            match cli.logout(true) {
                Ok(()) => (Some(true), None),
                Err(e) => (Some(false), Some(UiError::from(e))),
            }
        } else {
            (None, None)
        };
        engine::uninstall(&app.install_dir, |_, line| {
            let _ = handle.emit("uninstall-log", line.to_string());
        })
        .map_err(|tail| UiError {
            code: "UNINSTALL_FAILED".into(),
            key: "uninstallFailed".into(),
            action: crate::state::Action::CopyDetails,
            detail: tail,
        })?;
        // Counted once the engine is gone; a slow or failed send changes nothing here.
        if let Some(dir) = app.config_dir.as_deref() {
            let role = crate::usage::role_name(app.role());
            crate::usage::report_uninstalled(dir, &app.app_version, role, crate::usage::VIA_IN_APP);
        }
        // The engine is gone: a folder that will not go is said, and the rest still runs.
        let data_left: Vec<String> = folders
            .iter()
            .filter_map(|dir| match std::fs::remove_dir_all(dir) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    Some(format!("{}: {e}", dir.display()))
                }
                _ => None,
            })
            .collect();
        if let Some(dir) = app.config_dir.as_deref() {
            let mut prefs = Prefs::load(dir);
            prefs.open_at_login = false;
            let _ = prefs.save(dir);
        }
        let _ = host::apply_open_at_login(&handle, false);
        Ok(UninstallResult {
            revoked,
            revoke_error,
            data_deleted: delete_data && data_left.is_empty(),
            data_left,
        })
    })
    .await;
    state.request_refresh(true);
    result
}

/// The member window with the sidebar: room for it, as the server's control center has.
const CONTROLS_SIZE: (f64, f64) = (960.0, 680.0);
const CONTROLS_MIN: (f64, f64) = (820.0, 560.0);
/// The setup steps: the size of `tauri.conf.json`.
const STEPS_SIZE: (f64, f64) = (680.0, 620.0);
const STEPS_MIN: (f64, f64) = (560.0, 520.0);

/// Fits the window to what the member window shows: the sidebar of a set-up computer draws under the
/// title bar on macOS and needs more room, as the server's does; the setup steps keep the system's title
/// bar and their own size.
#[tauri::command]
pub fn fit_member_window(window: WebviewWindow, controls: bool) {
    crate::window::fit_chrome(&window, controls);
    let screen = window.current_monitor().ok().flatten().map(|m| {
        let size = m.size().to_logical::<f64>(m.scale_factor());
        (size.width, size.height)
    });
    let (wanted, min) = if controls {
        (CONTROLS_SIZE, CONTROLS_MIN)
    } else {
        (STEPS_SIZE, STEPS_MIN)
    };
    let (size, min) = host::fitted(wanted, min, screen);
    let _ = window.set_min_size(Some(LogicalSize::new(min.0, min.1)));
    let _ = window.set_size(LogicalSize::new(size.0, size.1));
    let _ = window.center();
}

/// Opens the agent's logs folder, the one its tab shows: the server's logs have a folder of their own.
#[tauri::command]
pub fn open_agent_logs(state: AppState<'_>) -> Result<(), UiError> {
    let status = state.last().and_then(|s| s.status);
    let dir = app::agent_logs_dir(status.as_ref()).ok_or_else(|| {
        UiError::from(CliError::new(
            "INTERNAL",
            "the agent's logs folder is unknown",
        ))
    })?;
    app::open_folder(&dir);
    Ok(())
}

/// Shows where the app itself is, for the member to remove it: the app in Finder on macOS, Windows'
/// list of installed apps.
#[tauri::command]
pub fn show_app_removal() {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = std::env::current_exe().ok().and_then(|exe| {
        exe.ancestors()
            .find(|p| p.extension().is_some_and(|e| e == "app"))
            .map(Path::to_path_buf)
    }) {
        app::reveal_file(&bundle);
    }
    #[cfg(windows)]
    app::open_url("ms-settings:appsfeatures");
}

pub(crate) fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var)
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
}

/// The folders the agent said hold its data (and, on Windows, its Chrome profiles), each checked to be
/// a `gomfeed-agent` folder inside the person's home and not the home itself.
fn data_folders(status: &AgentStatus, home: Option<&Path>) -> Result<Vec<PathBuf>, String> {
    let home = home.ok_or("no home folder to check the data folder against")?;
    let Some(data) = status.data_dir.as_deref() else {
        return Err("this gomfeed does not say where its data is; update it first".into());
    };
    let mut folders = vec![PathBuf::from(data)];
    if let Some(local) = status.local_dir.as_deref()
        && Path::new(local) != Path::new(data)
    {
        folders.push(PathBuf::from(local));
    }
    for dir in &folders {
        if !safe_to_delete(dir, home) {
            return Err(format!(
                "{} is not a Gomfeed data folder in your home folder; delete it yourself",
                dir.display()
            ));
        }
    }
    Ok(folders)
}

fn safe_to_delete(dir: &Path, home: &Path) -> bool {
    use std::path::Component;
    dir.is_absolute()
        && !dir
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        && dir.file_name().is_some_and(|n| n == "gomfeed-agent")
        && dir.starts_with(home)
        && dir != home
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::cli::parse_json;

    // Only the unix test builds an AgentStatus; on Windows it would be dead code.
    #[cfg(unix)]
    fn status(data: Option<&str>, local: Option<&str>) -> AgentStatus {
        let mut s: AgentStatus = parse_json(r#"{"loggedIn":true,"version":"0.1.10"}"#).unwrap();
        s.data_dir = data.map(str::to_string);
        s.local_dir = local.map(str::to_string);
        s
    }

    #[cfg(unix)]
    #[test]
    fn deletes_only_the_gomfeed_folders_inside_home() {
        let home = Path::new("/Users/me");
        let mac = "/Users/me/Library/Application Support/gomfeed-agent";
        assert_eq!(
            data_folders(&status(Some(mac), Some(mac)), Some(home)).unwrap(),
            vec![PathBuf::from(mac)]
        );
        let two = data_folders(
            &status(
                Some("/Users/me/Roaming/gomfeed-agent"),
                Some("/Users/me/Local/gomfeed-agent"),
            ),
            Some(home),
        )
        .unwrap();
        assert_eq!(two.len(), 2);
        for refused in [
            "",
            "/",
            "/Users/me",
            "/Users/other/gomfeed-agent",
            "/Users/me/Documents",
            "/Users/me/../other/gomfeed-agent",
            "relative/gomfeed-agent",
            "/tmp/gomfeed-agent",
        ] {
            assert!(
                data_folders(&status(Some(refused), None), Some(home)).is_err(),
                "{refused:?} must not be deleted"
            );
        }
        assert!(
            data_folders(&status(Some(mac), Some("/")), Some(home)).is_err(),
            "a bad second folder refuses both"
        );
        assert!(data_folders(&status(None, None), Some(home)).is_err());
        assert!(data_folders(&status(Some(mac), None), None).is_err());
    }

    #[test]
    fn one_switch_for_both_starts_at_login() {
        assert_eq!(
            autostart_shown(Some(Autostart::On), true, false),
            Some(true)
        );
        assert_eq!(
            autostart_shown(Some(Autostart::On), false, false),
            Some(false)
        );
        assert_eq!(
            autostart_shown(Some(Autostart::Off), true, false),
            Some(false)
        );
        assert_eq!(
            autostart_shown(Some(Autostart::NotSetUp), true, false),
            None
        );
        assert_eq!(autostart_shown(None, true, false), None);
    }

    #[test]
    fn the_servers_switch_is_the_agents_alone() {
        assert_eq!(
            autostart_shown(Some(Autostart::On), false, true),
            Some(true)
        );
        assert_eq!(
            autostart_shown(Some(Autostart::Off), true, true),
            Some(false)
        );
        assert_eq!(autostart_shown(Some(Autostart::NotSetUp), true, true), None);
        assert_eq!(autostart_shown(None, true, true), None);
    }

    #[test]
    fn removing_gomfeed_is_refused_on_the_server() {
        let e = member_only(true, "removing Gomfeed").unwrap_err();
        assert_eq!(
            (e.code.as_str(), e.key.as_str()),
            ("NOT_FOR_SERVER", "notForServer")
        );
        assert!(member_only(false, "removing Gomfeed").is_ok());
    }

    #[test]
    fn the_agents_own_window_opens_only_on_the_server() {
        let e = server_only(false, "the agent's own window").unwrap_err();
        assert_eq!(
            (e.code.as_str(), e.key.as_str()),
            ("SERVER_ONLY", "serverOnly")
        );
        assert!(server_only(true, "the agent's own window").is_ok());
    }

    #[test]
    fn the_servers_switch_leaves_the_app_starting_at_login() {
        use std::cell::RefCell;
        let dir = crate::server::test_dir("member-autostart-server");
        let agent = RefCell::new(Vec::new());
        let mut app_called = false;
        set_starts_at_login(
            false,
            true,
            Some(&dir),
            |on| {
                agent.borrow_mut().push(on);
                Ok(())
            },
            |_| {
                app_called = true;
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(*agent.borrow(), [false]);
        assert!(!app_called);
        assert!(
            Prefs::load(&dir).open_at_login,
            "the server's setting is untouched"
        );
        assert!(!dir.join("prefs.json").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_members_switch_sets_both_or_neither() {
        use std::cell::RefCell;
        let dir = crate::server::test_dir("member-autostart-member");
        let agent = RefCell::new(Vec::new());
        set_starts_at_login(
            false,
            false,
            Some(&dir),
            |on| {
                agent.borrow_mut().push(on);
                Ok(())
            },
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(*agent.borrow(), [false]);
        assert!(!Prefs::load(&dir).open_at_login);

        // The login item fails: the app's setting and the agent are put back.
        agent.borrow_mut().clear();
        let e = set_starts_at_login(
            true,
            false,
            Some(&dir),
            |on| {
                agent.borrow_mut().push(on);
                Ok(())
            },
            |_| Err("no login items".into()),
        )
        .unwrap_err();
        assert_eq!(e.code, "INTERNAL");
        assert_eq!(*agent.borrow(), [true, false]);
        assert!(!Prefs::load(&dir).open_at_login);
        let _ = std::fs::remove_dir_all(dir);
    }
}
