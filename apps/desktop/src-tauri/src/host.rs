//! The window's commands for choosing what this computer is for, and for the server it runs in the
//! server role. Like the wizard's, they take nothing, an enum, or a name checked here against what
//! exists: what starts, what opens and what is deleted is decided here.
use crate::app::{self, App, UiError};
use crate::i18n::{Lang, LangPref};
use crate::prefs::Prefs;
use crate::server::backup::{self, Backup, Kind, Place, Settings};
use crate::server::bundle::{self, Manifest};
use crate::server::docker_import::{self, DockerEnv};
use crate::server::history::{self, Entry};
use crate::server::integrations::{
    self, Account, Applied, Change, EnvImport, Integrations, Issue, KeyCheck, View,
};
use crate::server::logs::{self, Level, Line};
use crate::server::memory::{self, Probe};
use crate::server::remote::{ShareStep, Tailnet};
use crate::server::schedule::Schedule;
use crate::server::update::{Available, Bundled, Checked, Restored, Task};
use crate::server::{self, Part, ServerError, Source, Supervisor, payload, services};
use crate::state::{self, Role, Screen};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

type AppState<'a> = State<'a, Arc<App>>;

/// Sent with each step of a server start.
pub const PROGRESS_EVENT: &str = "server-progress";
/// Sent when a server start ends, well or not.
pub const CHANGED_EVENT: &str = "server-changed";
/// The web app's page for the first account, which becomes the workspace's owner.
const SIGN_UP_PATH: &str = "/sign-up";
/// The word typed to confirm deleting the server's data.
const DELETE_WORD: &str = "gomfeed";
/// How often the scheduler looks for a due backup or update.
const TICK_EVERY: Duration = Duration::from_secs(60);

impl From<&ServerError> for UiError {
    fn from(e: &ServerError) -> Self {
        let (key, action) = state::explain_server(&e.code);
        Self {
            code: e.code.clone(),
            key: key.into(),
            action,
            detail: e.message.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    /// The language the app shows now.
    pub lang: Lang,
    /// The language the person chose, which may be the system's.
    pub language: LangPref,
    pub app_version: String,
    pub screen: Screen,
}

/// Which screen the asking window shows: the role question, the member wizard, the server, or the
/// server's own agent in its window.
#[tauri::command]
pub async fn app_state(window: WebviewWindow, state: AppState<'_>) -> Result<WindowState, ()> {
    let app = state.inner().clone();
    let agent_window = window.label() == crate::window::AGENT;
    Ok(
        tauri::async_runtime::spawn_blocking(move || window_state(&app, agent_window))
            .await
            .expect("app state task panicked"),
    )
}

fn window_state(app: &App, agent_window: bool) -> WindowState {
    WindowState {
        lang: app.lang(),
        language: app
            .config_dir
            .as_deref()
            .map(Prefs::load)
            .unwrap_or_default()
            .language,
        app_version: app.app_version.clone(),
        screen: state::screen(app.role(), app.in_applications, agent_window),
    }
}

/// Keeps the person's language and shows it at once: in the window (from the state returned), in the
/// tray's menu and in the macOS app menu.
#[tauri::command]
pub async fn set_language(
    handle: AppHandle,
    window: WebviewWindow,
    state: AppState<'_>,
    language: LangPref,
) -> Result<WindowState, UiError> {
    let app = state.inner().clone();
    let agent_window = window.label() == crate::window::AGENT;
    blocking(move || {
        let dir = app
            .config_dir
            .clone()
            .ok_or_else(|| ServerError::new("INTERNAL", "the app has no settings folder"))?;
        let mut prefs = Prefs::load(&dir);
        prefs.language = language;
        prefs
            .save(&dir)
            .map_err(|e| ServerError::io("save the choices", e))?;
        let lang = language.resolve();
        app.set_lang(lang);
        crate::window::show_app_menu_in(&handle, lang);
        if let Some(agent) = handle.get_webview_window(crate::window::AGENT) {
            let _ = agent.set_title(&app.t("window.agentTitle"));
        }
        // The other window reads the app's state again, in the new language.
        for label in handle.webview_windows().into_keys() {
            if label != window.label() {
                let _ = tauri::Emitter::emit_to(&handle, label.as_str(), "language-changed", ());
            }
        }
        // The tray's poll builds its menu and tooltip again in the new language.
        app.request_refresh(false);
        Ok(window_state(&app, agent_window))
    })
    .await
}

/// Keeps the answer to "what is this computer for?"; the server role starts the server at once.
#[tauri::command]
pub fn choose_role(handle: AppHandle, state: AppState<'_>, role: Role) -> Result<(), UiError> {
    let app = state.inner().clone();
    if role == Role::Server && app.server.is_none() {
        return Err(UiError::from(&unavailable(&app)));
    }
    app.set_role(role)
        .map_err(|e| UiError::from(&ServerError::io("save the choice", e)))?;
    if role == Role::Server {
        fit_window(&handle, role);
        start_server(&handle, &app);
    }
    app.request_refresh(false);
    Ok(())
}

/// The control center of the server role: room for its sidebar and its tables.
const SERVER_SIZE: (f64, f64) = (1180.0, 780.0);
const SERVER_MIN: (f64, f64) = (900.0, 600.0);
/// Space kept free around a window shrunk to a small screen (the menu bar, the Dock, the taskbar).
const SCREEN_MARGIN: f64 = 48.0;

/// Sizes the window for the role: the server's control center is large, centred on its screen, under a
/// title bar it draws itself on macOS. The role question and the member wizard keep the size of
/// `tauri.conf.json`.
pub fn fit_window(handle: &AppHandle, role: Role) {
    if role != Role::Server {
        return;
    }
    let Some(window) = handle.get_webview_window(crate::window::MAIN) else {
        return;
    };
    crate::window::fit_chrome(&window, true);
    let screen = window.current_monitor().ok().flatten().map(|m| {
        let size = m.size().to_logical::<f64>(m.scale_factor());
        (size.width, size.height)
    });
    let (size, min) = fitted(SERVER_SIZE, SERVER_MIN, screen);
    let _ = window.set_min_size(Some(LogicalSize::new(min.0, min.1)));
    let _ = window.set_size(LogicalSize::new(size.0, size.1));
    let _ = window.center();
}

/// The wanted size and minimum, each no larger than the screen less its margin.
pub(crate) fn fitted(
    wanted: (f64, f64),
    min: (f64, f64),
    screen: Option<(f64, f64)>,
) -> ((f64, f64), (f64, f64)) {
    let Some((w, h)) = screen else {
        return (wanted, min);
    };
    let room = ((w - SCREEN_MARGIN).max(0.0), (h - SCREEN_MARGIN).max(0.0));
    let size = (wanted.0.min(room.0), wanted.1.min(room.1));
    (size, (min.0.min(size.0), min.1.min(size.1)))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerState {
    pub status: server::Status,
    /// A start runs, from before its first step until it ends.
    pub starting: bool,
    /// The step of a start, an update or a restore in progress.
    pub step: Option<server::Step>,
    /// The update, restore, backup or delete running now.
    pub task: Option<Task>,
    /// The version an update in progress moves to.
    pub update_to: Option<String>,
    pub error: Option<UiError>,
    /// What the server keeps on this computer (the database, backups, files), in bytes.
    pub data_bytes: Option<u64>,
    /// The server is shared on the internet now, for the sidebar's mark.
    pub sharing: bool,
    /// The newer server a check found, for the sidebar's mark.
    pub update_available: Option<String>,
    /// Seconds since the running server finished starting.
    pub uptime_secs: Option<u64>,
    /// Postgres, the hub, the web app and this computer's agent, in that order.
    pub services: Vec<ServiceUse>,
    /// The web app's address on the local network, while that access is on and the server runs.
    pub lan_url: Option<String>,
    /// The public address while sharing works.
    pub public_url: Option<String>,
    /// The backups kept in the data folder: part of `data_bytes`.
    pub backup_bytes: Option<u64>,
    pub backup_count: Option<usize>,
    /// Free space on the disk that holds the data.
    pub free_bytes: Option<u64>,
    /// The folder the server's data lives in.
    pub data_dir: Option<String>,
}

/// What one part of the server uses, while it runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceUse {
    /// `postgres`, `hub`, `web` or `agent`.
    pub name: &'static str,
    pub port: Option<u16>,
    pub mem_bytes: Option<u64>,
}

#[tauri::command]
pub async fn server_state(state: AppState<'_>) -> Result<ServerState, ()> {
    let app = state.inner().clone();
    Ok(tauri::async_runtime::spawn_blocking(move || {
        let Some(sup) = app.server.as_ref() else {
            let error = unavailable(&app);
            return ServerState {
                status: server::Status {
                    phase: server::Phase::Failed,
                    error: Some(error.clone()),
                    ..server::Status::default()
                },
                starting: false,
                step: None,
                task: None,
                update_to: None,
                error: Some(UiError::from(&error)),
                data_bytes: None,
                sharing: false,
                update_available: None,
                uptime_secs: None,
                services: service_use(&app, None),
                lan_url: None,
                public_url: None,
                backup_bytes: None,
                backup_count: None,
                free_bytes: None,
                data_dir: None,
            };
        };
        let starting = app.server_starting.load(Ordering::Acquire);
        let mut status = sup.status();
        if !starting && status.phase == server::Phase::Starting {
            // Only a start that panicked leaves this: say so, and let "Try again" start anew.
            status.phase = server::Phase::Failed;
            status.error = Some(ServerError::new("INTERNAL", "the start ended unexpectedly"));
        }
        let data_bytes = data_size(&app, sup);
        let work = sup.work();
        let paths = sup.paths();
        let kept: Vec<Backup> = backup::list(paths, None)
            .into_iter()
            .filter(|b| b.place == Place::Data)
            .collect();
        ServerState {
            uptime_secs: sup.uptime().map(|d| d.as_secs()),
            services: service_use(&app, Some(sup)),
            lan_url: sup.lan_url(),
            public_url: sup.shared_origin(),
            backup_bytes: Some(kept.iter().map(|b| b.bytes).sum()),
            backup_count: Some(kept.len()),
            free_bytes: backup::free_bytes(&paths.root),
            data_dir: Some(paths.root.display().to_string()),
            error: status.error.as_ref().map(UiError::from),
            status,
            starting,
            step: *app.server_step.lock().unwrap(),
            task: work.task,
            update_to: work.update_to,
            update_available: work.available.map(|a| a.version),
            data_bytes: Some(data_bytes),
            sharing: sup.share().step == ShareStep::On,
        }
    })
    .await
    .expect("server state task panicked"))
}

/// Starts the server again after a failure, or after it was stopped.
#[tauri::command]
pub fn start_server_again(handle: AppHandle, state: AppState<'_>) {
    start_server(&handle, state.inner());
}

/// Starts the server on a thread of its own; a start or other work already running is left to finish.
/// The first time the server is up, the browser opens its sign-up page. A server older than the one
/// this app was built for is then updated.
pub fn start_server(handle: &AppHandle, app: &Arc<App>) {
    let handle = handle.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = exclusive(&handle, &app, |sup, progress| {
            sup.start(Source::Download, progress)?;
            if app.first_server_start()
                && let Some(url) = sup.open_address()
            {
                app::open_url(&format!("{url}{SIGN_UP_PATH}"));
            }
            sup.catch_up(progress)
        });
    });
}

/// Runs `f` while no other start or maintenance runs (else `BUSY`). Each step goes out as
/// `server-progress`, the end as `server-changed`.
pub(crate) fn exclusive<T>(
    handle: &AppHandle,
    app: &Arc<App>,
    f: impl FnOnce(&Arc<Supervisor>, &dyn Fn(server::Step)) -> Result<T, ServerError>,
) -> Result<T, ServerError> {
    let sup = app.server.clone().ok_or_else(|| unavailable(app))?;
    if app.server_starting.swap(true, Ordering::AcqRel) {
        return Err(ServerError::new(
            "BUSY",
            "the server is busy with other work; try again when it ends",
        ));
    }
    let result = {
        // Cleared however the work ends, a panic included, or nothing could run again.
        let _busy = Starting(app);
        // The download reports every chunk; the window hears each whole percent.
        let last_percent = AtomicU64::new(u64::MAX);
        f(&sup, &|step| {
            if let server::Step::Download { got, total } = step {
                let percent = got * 100 / total.max(1);
                if last_percent.swap(percent, Ordering::Relaxed) == percent {
                    return;
                }
            } else {
                app.request_refresh(false);
            }
            *app.server_step.lock().unwrap() = Some(step);
            let _ = handle.emit(PROGRESS_EVENT, step);
        })
    };
    let _ = handle.emit(CHANGED_EVENT, ());
    app.request_refresh(false);
    result
}

/// Runs `f` off the window's thread and turns its error into the window's.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ServerError> + Send + 'static,
) -> Result<T, UiError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|_| Err(ServerError::new("INTERNAL", "the work ended unexpectedly")))
        .map_err(|e| UiError::from(&e))
}

/// The scheduler: once a minute, the daily backup when it is due, and the daily look for a newer server.
pub fn start_scheduler(handle: AppHandle, app: Arc<App>) {
    if app.server.is_none() {
        return;
    }
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(TICK_EVERY);
            if app.is_server() {
                let policy = app
                    .config_dir
                    .as_deref()
                    .map(Prefs::load)
                    .unwrap_or_default()
                    .update_policy();
                let _ = exclusive(&handle, &app, |sup, progress| {
                    sup.tick(policy, progress);
                    Ok(())
                });
            }
        }
    });
}

/// The server's data for the window's data section.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerData {
    /// The server version in use.
    pub version: Option<String>,
    /// The server this app was built for.
    pub built_for: String,
    pub backups: Vec<Backup>,
    /// The folder each backup is also copied to.
    pub backup_folder: Option<String>,
    /// A newer server that needs a newer app.
    pub app_too_old: Option<String>,
    /// The last update, restore or check that failed.
    pub failure: Option<UiError>,
    /// The last scheduled backup's failure.
    pub backup_error: Option<UiError>,
    /// Too little free disk: backups and updates wait.
    pub low_disk: bool,
}

#[tauri::command]
pub async fn server_data(state: AppState<'_>) -> Result<ServerData, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let paths = sup.paths();
        let folder = Settings::load(paths).backup_folder;
        let work = sup.work();
        Ok(ServerData {
            version: payload::current_version(paths),
            built_for: payload::SERVER_VERSION.into(),
            backups: backup::list(paths, folder.as_deref()),
            backup_folder: folder.map(|f| f.display().to_string()),
            app_too_old: work.app_too_old,
            failure: work.failure.as_ref().map(UiError::from),
            backup_error: work.backup_error.as_ref().map(UiError::from),
            low_disk: work.low_disk,
        })
    })
    .await
}

/// What the update tab shows: the version in use, the newer one found or downloaded, and the versions
/// this computer ran.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    /// The server version in use.
    pub version: Option<String>,
    /// The server this app was built for.
    pub built_for: String,
    /// The newer server the last check found.
    pub available: Option<Available>,
    /// A newer server downloaded and not installed yet.
    pub downloaded: Option<String>,
    /// The downloaded server the next start installs.
    pub install_on_quit: Option<String>,
    /// When the last check ran (RFC 3339).
    pub checked_at: Option<String>,
    /// A newer server that needs a newer app.
    pub app_too_old: Option<String>,
    /// The check, download or update running now.
    pub task: Option<Task>,
    /// The last check, download or update that failed.
    pub failure: Option<UiError>,
    /// Too little free disk: downloads and updates wait.
    pub low_disk: bool,
    /// The versions this computer ran, newest first.
    pub history: Vec<Entry>,
}

#[tauri::command]
pub async fn update_state(state: AppState<'_>) -> Result<UpdateState, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let work = sup.work();
        Ok(UpdateState {
            version: payload::current_version(sup.paths()),
            built_for: payload::SERVER_VERSION.into(),
            available: work.available,
            downloaded: sup.downloaded_update(),
            install_on_quit: sup.pending_on_quit(),
            checked_at: work.checked_at,
            app_too_old: work.app_too_old,
            task: work.task,
            failure: work.failure.as_ref().map(UiError::from),
            low_disk: work.low_disk,
            history: history::list(sup.paths()),
        })
    })
    .await
}

/// Looks for a newer server on the chosen channel. Installs nothing.
#[tauri::command]
pub async fn check_for_update(
    handle: AppHandle,
    state: AppState<'_>,
) -> Result<Option<Available>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let channel = app
            .config_dir
            .as_deref()
            .map(Prefs::load)
            .unwrap_or_default()
            .channel;
        exclusive(&handle, &app, |sup, _| sup.check_for_update(channel))
    })
    .await
}

/// Downloads the newer server the last check found, beside the one in use. Returns its version.
#[tauri::command]
pub async fn download_update(handle: AppHandle, state: AppState<'_>) -> Result<String, UiError> {
    let app = state.inner().clone();
    blocking(move || exclusive(&handle, &app, |sup, progress| sup.download_update(progress))).await
}

/// Moves to the newer server now, after a backup of the database; a failure puts the version before
/// back.
#[tauri::command]
pub async fn install_update(handle: AppHandle, state: AppState<'_>) -> Result<Checked, UiError> {
    let app = state.inner().clone();
    blocking(move || exclusive(&handle, &app, |sup, progress| sup.install_update(progress))).await
}

/// Installs the downloaded server at the next start, or forgets that choice.
#[tauri::command]
pub async fn install_update_on_quit(
    handle: AppHandle,
    state: AppState<'_>,
    on: bool,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let result = app
            .server
            .clone()
            .ok_or_else(|| unavailable(&app))
            .and_then(|sup| sup.install_on_quit(on));
        let _ = handle.emit(CHANGED_EVENT, ());
        result
    })
    .await
}

/// Replaces the server's data with the backup `name`, after a backup of the data as it is now. A
/// backup with a password needs it.
#[tauri::command]
pub async fn restore_backup(
    handle: AppHandle,
    state: AppState<'_>,
    name: String,
    password: Option<String>,
) -> Result<Restored, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        exclusive(&handle, &app, |sup, progress| {
            sup.restore(&name, password.as_deref(), progress)
        })
    })
    .await
}

/// Takes a backup now. Its copy in the user's folder holds the configuration when `with_config`, and
/// is encrypted with `password` when one is given; the password is never kept.
#[tauri::command]
pub async fn back_up_now(
    handle: AppHandle,
    state: AppState<'_>,
    with_config: bool,
    password: Option<String>,
) -> Result<String, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        exclusive(&handle, &app, |sup, _| {
            let bundled = Bundled {
                with_config,
                password: password.filter(|p| !p.is_empty()),
            };
            sup.back_up(Kind::Manual, &bundled)
                .map(|dump| name_of(&dump))
        })
    })
    .await
}

/// Deletes the backup `name` from the data folder and the user's folder.
#[tauri::command]
pub async fn delete_backup(
    handle: AppHandle,
    state: AppState<'_>,
    name: String,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let deleted = sup.delete_backup(&name);
        let _ = handle.emit(CHANGED_EVENT, ());
        app.request_refresh(false);
        deleted
    })
    .await
}

/// The backup choices, for the Backup tab.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettingsView {
    pub folder: Option<String>,
    pub schedule: Schedule,
    pub keep: u32,
    pub keep_max: u32,
    pub with_config: bool,
    /// When the next automatic backup runs (RFC 3339), none while the schedule is off.
    pub next_at: Option<String>,
}

#[tauri::command]
pub fn backup_settings(state: AppState<'_>) -> Result<BackupSettingsView, UiError> {
    let app = state.inner();
    let sup = app
        .server
        .as_ref()
        .ok_or_else(|| UiError::from(&unavailable(app)))?;
    let s = Settings::load(sup.paths());
    let next_at = s.schedule.next(&jiff::Zoned::now()).map(|t| t.to_string());
    Ok(BackupSettingsView {
        folder: s.backup_folder.map(|f| f.display().to_string()),
        next_at,
        schedule: s.schedule,
        keep: s.keep,
        keep_max: backup::KEEP_MAX,
        with_config: s.with_config,
    })
}

/// Keeps the schedule, the number of automatic backups kept and whether their copies hold the
/// configuration. The folder is chosen with `choose_backup_folder`.
#[tauri::command]
pub async fn save_backup_settings(
    state: AppState<'_>,
    schedule: Schedule,
    keep: u32,
    with_config: bool,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        Settings {
            schedule,
            keep,
            with_config,
            ..Settings::load(sup.paths())
        }
        .save(sup.paths())
    })
    .await
}

/// The backup file chosen to restore from, kept here: the window names no path.
static CHOSEN_FILE: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// A backup file chosen on the disk, as the window shows it before the restore.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChosenBackup {
    pub name: String,
    /// It needs its password, which also hides what it holds.
    pub encrypted: bool,
    /// What a bundle without a password says about itself; none for a bare dump.
    pub manifest: Option<Manifest>,
}

/// Asks for a backup file (a `.gfbackup` bundle, or a dump) to restore from.
#[tauri::command]
pub async fn choose_backup_file(handle: AppHandle) -> Result<Option<ChosenBackup>, UiError> {
    blocking(move || {
        let Some(picked) = handle
            .dialog()
            .file()
            .add_filter("Gomfeed", &[bundle::EXTENSION, "dump"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|e| ServerError::new("BACKUP_FORMAT", &e.to_string()))?;
        let is_bundle = path.extension().is_some_and(|e| e == bundle::EXTENSION);
        let encrypted = is_bundle && bundle::is_encrypted(&path)?;
        let manifest = if is_bundle && !encrypted {
            Some(bundle::peek(&path).ok_or_else(|| {
                ServerError::new("BACKUP_FORMAT", "this file is not a Gomfeed backup")
            })?)
        } else {
            None
        };
        let chosen = ChosenBackup {
            name: name_of(&path),
            encrypted,
            manifest,
        };
        *CHOSEN_FILE.lock().unwrap() = Some(path);
        Ok(Some(chosen))
    })
    .await
}

/// Replaces the server's data with the file chosen by `choose_backup_file`, after a backup of the
/// data as it is now.
#[tauri::command]
pub async fn restore_from_file(
    handle: AppHandle,
    state: AppState<'_>,
    password: Option<String>,
) -> Result<Restored, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let file = CHOSEN_FILE
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| ServerError::new("NO_BACKUP", "no backup file was chosen"))?;
        let restored = exclusive(&handle, &app, |sup, progress| {
            sup.restore_file(&file, password.as_deref(), progress)
        })?;
        *CHOSEN_FILE.lock().unwrap() = None;
        Ok(restored)
    })
    .await
}

/// Writes the backup `name` as a bundle into a folder the user picks, with the configuration when
/// `with_config` and encrypted with `password` when one is given. None when no folder was picked.
#[tauri::command]
pub async fn export_backup(
    handle: AppHandle,
    state: AppState<'_>,
    name: String,
    with_config: bool,
    password: Option<String>,
) -> Result<Option<String>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let Some(picked) = handle.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let folder = picked
            .into_path()
            .map_err(|e| ServerError::new("BACKUP_FOLDER", &e.to_string()))?;
        let bundled = Bundled {
            with_config,
            password: password.filter(|p| !p.is_empty()),
        };
        let out = sup.export_backup(&name, &folder, &bundled)?;
        app::reveal_file(&out);
        Ok(Some(out.display().to_string()))
    })
    .await
}

/// Shows the backup `name` in Finder or Explorer.
#[tauri::command]
pub fn reveal_backup(state: AppState<'_>, name: String) -> Result<(), UiError> {
    let app = state.inner();
    let sup = app
        .server
        .as_ref()
        .ok_or_else(|| UiError::from(&unavailable(app)))?;
    let folder = Settings::load(sup.paths()).backup_folder;
    let file = backup::find(sup.paths(), folder.as_deref(), &name).ok_or_else(|| {
        UiError::from(&ServerError::new(
            "NO_BACKUP",
            &format!("no backup named {name}"),
        ))
    })?;
    app::reveal_file(&file);
    Ok(())
}

/// The files of a Docker install chosen to move in, kept here: the window names no path, and their
/// keys are read again when the move runs, never kept.
#[derive(Debug, Default)]
struct DockerFiles {
    dump: Option<PathBuf>,
    env: Option<PathBuf>,
    key_file: Option<PathBuf>,
}

static DOCKER_FILES: std::sync::Mutex<DockerFiles> = std::sync::Mutex::new(DockerFiles {
    dump: None,
    env: None,
    key_file: None,
});

/// One of a Docker install's files to choose.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DockerPart {
    Dump,
    Env,
    /// The file the `.env` takes its encryption key from.
    KeyFile,
}

/// The Docker install's files chosen so far, by name, and what its `.env` gives.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerChoice {
    pub dump: Option<String>,
    pub env: Option<String>,
    pub key_file: Option<String>,
    /// The file the `.env` takes its encryption key from, as it names it.
    pub key_file_named: Option<String>,
    /// The variables of the `.env` taken as this server's settings.
    pub settings: Vec<String>,
    /// Why the `.env` cannot be used: a key missing or not valid.
    pub problem: Option<UiError>,
    /// The move can run.
    pub ready: bool,
}

/// The keys and settings of the chosen `.env`, with the key file when it names one.
fn docker_env(files: &DockerFiles) -> Option<Result<DockerEnv, ServerError>> {
    let env = files.env.as_ref()?;
    let read = || {
        let text = integrations::read_env_text(env)?;
        let key = match (&files.key_file, DockerEnv::kek_file_named(&text)) {
            (Some(file), Some(_)) => Some(docker_import::read_kek_file(file)?),
            _ => None,
        };
        DockerEnv::parse(&text, key.as_deref())
    };
    Some(read())
}

fn docker_choice_of(files: &DockerFiles) -> DockerChoice {
    let named = files
        .env
        .as_ref()
        .and_then(|e| integrations::read_env_text(e).ok())
        .and_then(|text| DockerEnv::kek_file_named(&text));
    let mut choice = DockerChoice {
        dump: files.dump.as_deref().map(name_of),
        env: files.env.as_deref().map(name_of),
        key_file: files.key_file.as_deref().map(name_of),
        key_file_named: named,
        ..DockerChoice::default()
    };
    match docker_env(files) {
        Some(Ok(env)) => {
            choice.settings = env.settings();
            choice.ready = files.dump.is_some();
        }
        // A key file still to choose is the next step, not a problem.
        Some(Err(e)) if e.code == "DOCKER_KEK_FILE" => {}
        Some(Err(e)) => choice.problem = Some(UiError::from(&e)),
        None => {}
    }
    choice
}

/// The Docker install's files chosen so far.
#[tauri::command]
pub async fn docker_choice() -> Result<DockerChoice, UiError> {
    blocking(|| Ok(docker_choice_of(&DOCKER_FILES.lock().unwrap()))).await
}

/// Asks for one of the Docker install's files: its database dump, its `.env`, or the file the `.env`
/// takes its encryption key from. A closed dialog keeps what was chosen.
#[tauri::command]
pub async fn choose_docker_file(
    handle: AppHandle,
    part: DockerPart,
) -> Result<DockerChoice, UiError> {
    blocking(move || {
        if let Some(picked) = handle.dialog().file().blocking_pick_file() {
            let path = picked
                .into_path()
                .map_err(|e| ServerError::new("ENV_FILE", &e.to_string()))?;
            let mut files = DOCKER_FILES.lock().unwrap();
            match part {
                DockerPart::Dump => files.dump = Some(path),
                DockerPart::Env => {
                    files.env = Some(path);
                    files.key_file = None;
                }
                DockerPart::KeyFile => files.key_file = Some(path),
            }
        }
        Ok(docker_choice_of(&DOCKER_FILES.lock().unwrap()))
    })
    .await
}

/// Replaces the server's data with the chosen Docker install's, after a backup of the data as it is
/// now: its database, its keys and its settings.
#[tauri::command]
pub async fn import_docker(handle: AppHandle, state: AppState<'_>) -> Result<Restored, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let (dump, env) = {
            let files = DOCKER_FILES.lock().unwrap();
            let dump = files
                .dump
                .clone()
                .ok_or_else(|| ServerError::new("DOCKER_PICK", "no dump was chosen"))?;
            let env = docker_env(&files)
                .ok_or_else(|| ServerError::new("DOCKER_PICK", "no .env was chosen"))??;
            (dump, env)
        };
        let restored = exclusive(&handle, &app, |sup, progress| {
            sup.import_docker(&dump, &env, progress)
        })?;
        *DOCKER_FILES.lock().unwrap() = DockerFiles::default();
        Ok(restored)
    })
    .await
}

/// The name of a file, for the window.
fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Asks for a folder each backup is also copied to (an external drive, a synced folder).
#[tauri::command]
pub async fn choose_backup_folder(
    handle: AppHandle,
    state: AppState<'_>,
) -> Result<Option<String>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let Some(picked) = handle.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let folder = picked
            .into_path()
            .map_err(|e| ServerError::new("BACKUP_FOLDER", &e.to_string()))?;
        check_backup_folder(&folder, &sup.paths().root)?;
        Settings {
            backup_folder: Some(folder.clone()),
            ..Settings::load(sup.paths())
        }
        .save(sup.paths())?;
        Ok(Some(folder.display().to_string()))
    })
    .await
}

/// A folder backups can be copied to: one the app can write, outside the server's own data.
fn check_backup_folder(folder: &Path, data: &Path) -> Result<(), ServerError> {
    let canonical = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if canonical(folder).starts_with(canonical(data)) {
        return Err(ServerError::new(
            "BACKUP_FOLDER",
            "the folder is inside the server's own data, which a delete removes",
        ));
    }
    let probe: PathBuf = folder.join(".gomfeed-write-test");
    std::fs::write(&probe, b"")
        .and_then(|_| std::fs::remove_file(&probe))
        .map_err(|e| {
            ServerError::new(
                "BACKUP_FOLDER",
                &format!("the folder cannot be written: {e}"),
            )
        })
}

/// Stops copying backups to another folder; the copies there stay.
#[tauri::command]
pub async fn clear_backup_folder(state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        Settings {
            backup_folder: None,
            ..Settings::load(sup.paths())
        }
        .save(sup.paths())
    })
    .await
}

/// Stops the server and deletes its data: the database, the backups in the data folder, the files and
/// the keys. `confirm` must be the word the window asked for. The window then asks what this computer
/// is for again.
#[tauri::command]
pub async fn delete_server_data(
    handle: AppHandle,
    state: AppState<'_>,
    confirm: String,
) -> Result<(), UiError> {
    if confirm.trim().to_lowercase() != DELETE_WORD {
        return Err(UiError::from(&ServerError::new(
            "CONFIRM",
            "the confirmation word does not match",
        )));
    }
    let app = state.inner().clone();
    blocking(move || {
        // The stop that deletes the data takes the public address down.
        if let Some(sup) = &app.server {
            sup.cancel_share();
        }
        exclusive(&handle, &app, |sup, _| sup.delete_data())?;
        app.forget_role()
            .map_err(|e| ServerError::io("forget the role", e))?;
        // The role question comes back under the system's title bar, and the agent's window goes: it
        // belonged to the server's computer.
        if let Some(window) = handle.get_webview_window(crate::window::MAIN) {
            crate::window::fit_chrome(&window, false);
        }
        crate::window::close_agent(&handle);
        *app.server_size.lock().unwrap() = None;
        app.request_refresh(false);
        Ok(())
    })
    .await
}

/// Sharing on the internet, for the window's share card.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareState {
    pub step: ShareStep,
    /// The public address while sharing is on.
    pub url: Option<String>,
    /// The step has a page to open again (`open_link` with `shareLink`).
    pub has_link: bool,
    /// Days until the tunnel's Tailscale key expires, once few are left.
    pub key_days: Option<i64>,
    /// The tunnel's computer, its Tailscale account and key expiry, while sharing is on or lost.
    pub node: Option<Tailnet>,
    pub error: Option<UiError>,
    /// A turning on runs, maybe started before the window opened.
    pub pending: bool,
    /// The tunnel has a Tailscale sign-in to forget (`share_sign_out`).
    pub signed_in: bool,
}

#[tauri::command]
pub fn share_state(state: AppState<'_>) -> ShareState {
    let sup = state.server.as_ref();
    let share = sup.map(|sup| sup.share()).unwrap_or_default();
    ShareState {
        pending: sup.is_some_and(|sup| sup.share_pending()),
        signed_in: sup.is_some_and(|sup| sup.tunnel_signed_in()),
        step: share.step,
        url: share.url,
        has_link: share.link.is_some(),
        key_days: share.key_days,
        node: share.node,
        error: share.error.as_ref().map(UiError::from),
    }
}

/// Turns sharing on as far as it goes without the person, opening each page they must see (Tailscale's
/// sign-in, the tailnet admin's approval). A step left to them is in `share_state`. Once the public
/// address serves Gomfeed, it becomes the hub's origin and the hub restarts.
#[tauri::command]
pub async fn share_on(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let _flight = sup.begin_share()?;
        let result = match sup.prepare_share(&app::open_url) {
            // Turned off while it was turning on: the off wins, and what came on goes down.
            Ok(Some(origin)) => when_free(&handle, &app, &|sup| {
                match sup.share_cancelled() {
                    true => sup.abandon_share(),
                    false => sup.use_share(Some(origin.clone()))?,
                }
                Ok(())
            })
            .inspect_err(|e| sup.share_failed(e)),
            other => other.map(|_| ()),
        };
        let _ = handle.emit(CHANGED_EVENT, ());
        result
    })
    .await
}

/// Takes the public address down, a wait for a sign-in or an approval included, and gives the hub this
/// computer's address back.
#[tauri::command]
pub async fn share_off(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        sup.cancel_share();
        let result = when_free(&handle, &app, &|sup| sup.unshare());
        let _ = handle.emit(CHANGED_EVENT, ());
        result
    })
    .await
}

/// Signs the app's tunnel out of Tailscale and forgets its computer: sharing goes off, and the next
/// turning on signs in again, to whichever Tailscale account the person picks.
#[tauri::command]
pub async fn share_sign_out(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        // A turning on in progress ends first; the sign-out waits for it.
        sup.cancel_share();
        let result = when_free(&handle, &app, &|sup| sup.sign_out());
        let _ = handle.emit(CHANGED_EVENT, ());
        result
    })
    .await
}

/// The public address as a QR code: one string of `1` (dark) and `0` per row.
#[tauri::command]
pub fn share_qr(state: AppState<'_>) -> Option<Vec<String>> {
    let url = state.server.as_ref()?.share().url?;
    let code = qrcode::QrCode::new(url.as_bytes()).ok()?;
    let width = code.width();
    let cells = code.to_colors();
    Some(
        cells
            .chunks(width)
            .map(|row| {
                row.iter()
                    .map(|c| if *c == qrcode::Color::Dark { '1' } else { '0' })
                    .collect()
            })
            .collect(),
    )
}

/// The services the hub is connected to, keys shown only as set or not.
#[tauri::command]
pub async fn integrations_state(state: AppState<'_>) -> Result<View, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        sup.integrations()
    })
    .await
}

/// What saving the integrations came to: nothing when they were saved, else what the hub refused.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saving {
    pub issues: Vec<Issue>,
}

/// Saves a change of the integrations once the hub accepts it, restarting the hub with it while the
/// server runs. A key left empty is kept; `clear` takes one away.
#[tauri::command]
pub async fn save_integrations(
    handle: AppHandle,
    state: AppState<'_>,
    change: Change,
) -> Result<Saving, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let applied = when_free(&handle, &app, &|sup| sup.apply_integrations(&change))?;
        Ok(Saving {
            issues: match applied {
                Applied::Saved => Vec::new(),
                Applied::Refused(issues) => issues,
            },
        })
    })
    .await
}

/// Asks the provider of the hub's model whether it answers to the settings `change` would save (a key
/// left empty is the saved one). Saves nothing; the key goes to the check's environment only.
#[tauri::command]
pub async fn check_llm_key(state: AppState<'_>, change: Change) -> Result<KeyCheck, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        sup.check_llm(&change)
    })
    .await
}

/// Asks for a `.env` file and reads the settings it holds, for the window to offer as unsaved
/// changes. None when the owner closes the picker. Saves nothing.
#[tauri::command]
pub async fn import_env_file(handle: AppHandle) -> Result<Option<EnvImport>, UiError> {
    blocking(move || {
        let Some(picked) = handle.dialog().file().blocking_pick_file() else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|e| ServerError::new("ENV_FILE", &e.to_string()))?;
        integrations::read_env_file(&path).map(Some)
    })
    .await
}

/// An account of this server, and whether it administers the server.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRow {
    #[serde(flatten)]
    pub account: Account,
    pub admin: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Accounts {
    pub accounts: Vec<AccountRow>,
    /// How many administrators the hub takes.
    pub admins_max: usize,
}

/// The accounts on the running server, each marked as an administrator or not.
#[tauri::command]
pub async fn server_accounts(state: AppState<'_>) -> Result<Accounts, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let admins = Integrations::load(&sup.paths().integrations())?.admins;
        let accounts = sup
            .accounts()?
            .into_iter()
            .map(|account| AccountRow {
                admin: admins.contains(&account.id),
                account,
            })
            .collect();
        Ok(Accounts {
            accounts,
            admins_max: integrations::ADMINS_MAX,
        })
    })
    .await
}

/// Opens, in the browser, a one-time page to set a new password for the account `user_id`. The link
/// goes to the browser only: the window, the logs and the clipboard never see it.
#[tauri::command]
pub async fn open_reset_link(state: AppState<'_>, user_id: String) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let token = sup.reset_token(&user_id)?;
        let address = sup
            .open_address()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        app::open_url(&format!("{address}/reset-password?token={}", token.token));
        Ok(())
    })
    .await
}

/// `exclusive`, waiting up to two minutes for other work (the minute's upkeep, a backup) to end.
fn when_free<T>(
    handle: &AppHandle,
    app: &Arc<App>,
    f: &dyn Fn(&Arc<Supervisor>) -> Result<T, ServerError>,
) -> Result<T, ServerError> {
    let until = Instant::now() + Duration::from_secs(120);
    loop {
        match exclusive(handle, app, |sup, _| f(sup)) {
            Err(e) if e.code == "BUSY" && Instant::now() < until => {
                std::thread::sleep(Duration::from_secs(2));
            }
            other => return other,
        }
    }
}

/// Marks a start as over when dropped.
struct Starting<'a>(&'a App);

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        if let Ok(mut step) = self.0.server_step.lock() {
            *step = None;
        }
        self.0.server_starting.store(false, Ordering::Release);
    }
}

/// Why this computer has no server, as the supervisor's setup said.
pub(crate) fn unavailable(app: &App) -> ServerError {
    app.server_unavailable.clone().unwrap_or_else(|| {
        ServerError::new("NO_PAYLOAD", "this computer cannot run the Gomfeed server")
    })
}

/// How often the size of the server's data is measured again.
const SIZE_EVERY: Duration = Duration::from_secs(60);

/// The size of the database, backups and files, measured at most once a minute.
fn data_size(app: &App, sup: &Supervisor) -> u64 {
    let mut cached = app.server_size.lock().unwrap();
    if let Some((at, bytes)) = *cached
        && at.elapsed() < SIZE_EVERY
    {
        return bytes;
    }
    let paths = sup.paths();
    let bytes = [paths.pgdata(), paths.backups(), paths.artifacts()]
        .iter()
        .map(|d| dir_size(d))
        .sum();
    *cached = Some((Instant::now(), bytes));
    bytes
}

/// The size of the files under `dir`; links are not followed.
fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

/// The ports and memory of the server's parts and of this computer's agent. The agent has no port;
/// its memory shows while its engine runs.
fn service_use(app: &App, sup: Option<&Arc<Supervisor>>) -> Vec<ServiceUse> {
    let usage = sup.and_then(|s| s.usage());
    let mem = |part: Part| {
        usage
            .as_ref()
            .and_then(|u| u.memory.iter().find(|(p, _)| *p == part).map(|(_, b)| *b))
    };
    let running = usage.is_some();
    let agent_pid = app
        .last()
        .and_then(|snap| snap.status)
        .filter(|s| s.running)
        .and_then(|s| s.pid)
        .and_then(|pid| u32::try_from(pid).ok());
    let agent_mem = agent_pid.and_then(|pid| {
        memory::resident(&[Probe { pid, tree: false }])
            .first()
            .copied()
            .flatten()
    });
    vec![
        ServiceUse {
            name: "postgres",
            port: usage.as_ref().map(|u| u.pg_port),
            mem_bytes: mem(Part::Postgres),
        },
        ServiceUse {
            name: "hub",
            port: running.then(services::hub_port),
            mem_bytes: mem(Part::Hub),
        },
        ServiceUse {
            name: "web",
            port: usage.as_ref().map(|u| u.web_port),
            mem_bytes: mem(Part::Web),
        },
        ServiceUse {
            name: "agent",
            port: None,
            mem_bytes: agent_mem,
        },
    ]
}

/// Stops the server: the web app, the hub, then Postgres. Sharing stays on for the next start.
#[tauri::command]
pub async fn stop_server(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        exclusive(&handle, &app, |sup, _| {
            sup.stop();
            Ok(())
        })
    })
    .await
}

/// Stops the whole server and starts it again.
#[tauri::command]
pub async fn restart_server(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || exclusive(&handle, &app, |sup, progress| sup.restart(progress))).await
}

/// Restarts one part of the running server; Postgres brings the hub and the web app back with it.
#[tauri::command]
pub async fn restart_service(
    handle: AppHandle,
    state: AppState<'_>,
    name: Part,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || when_free(&handle, &app, &|sup| sup.restart_part(name))).await
}

/// The newest `limit` lines of the server's logs, from one source or all of them, at `level` or
/// worse, oldest first. Keys are masked before they leave the app.
#[tauri::command]
pub async fn server_logs(
    state: AppState<'_>,
    source: Option<logs::Source>,
    level: Level,
    limit: u32,
) -> Result<Vec<Line>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app.server.clone().ok_or_else(|| unavailable(&app))?;
        let sources = match source {
            Some(one) => vec![one],
            None => logs::Source::ALL.to_vec(),
        };
        let limit = (limit as usize).clamp(1, logs::MAX_LINES);
        Ok(logs::read(sup.paths(), &sources, level, limit))
    })
    .await
}

/// Opens the folder of the server's logs.
#[tauri::command]
pub fn open_logs_folder(state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner();
    let sup = app
        .server
        .as_ref()
        .ok_or_else(|| UiError::from(&unavailable(app)))?;
    app::open_folder(&sup.paths().logs());
    Ok(())
}

#[tauri::command]
pub fn server_prefs(state: AppState<'_>) -> Prefs {
    state
        .config_dir
        .as_deref()
        .map(Prefs::load)
        .unwrap_or_default()
}

/// Keeps the choices and applies them now: start at login is set with the system, and a change of
/// access from the local network restarts the web app and the hub.
#[tauri::command]
pub async fn save_server_prefs(
    handle: AppHandle,
    state: AppState<'_>,
    prefs: Prefs,
) -> Result<Prefs, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let dir = app
            .config_dir
            .clone()
            .ok_or_else(|| ServerError::new("INTERNAL", "the app has no settings folder"))?;
        let before = Prefs::load(&dir);
        let prefs = keep_language(prefs, &before);
        prefs
            .save(&dir)
            .map_err(|e| ServerError::io("save the choices", e))?;
        if prefs.open_at_login != before.open_at_login {
            apply_open_at_login(&handle, prefs.open_at_login)
                .map_err(|e| ServerError::new("AUTOSTART", &format!("set start at login: {e}")))?;
        }
        if let Some(sup) = &app.server
            && sup.set_lan_access(prefs.lan_access)
        {
            when_free(&handle, &app, &|sup| sup.restart_for_lan())?;
        }
        Ok(prefs)
    })
    .await
}

/// The language and the install statistics switch stay as saved: the window's copy of the choices may
/// predate a change of them, which only `set_language` and `set_usage_stats` make.
fn keep_language(incoming: Prefs, saved: &Prefs) -> Prefs {
    Prefs {
        language: saved.language,
        usage_stats: saved.usage_stats,
        ..incoming
    }
}

/// Whether the app sends anonymous install statistics.
#[tauri::command]
pub fn usage_stats(state: AppState<'_>) -> bool {
    state
        .config_dir
        .as_deref()
        .map(Prefs::load)
        .unwrap_or_default()
        .usage_stats
}

/// Turns anonymous install statistics on or off; only this command changes the switch.
#[tauri::command]
pub async fn set_usage_stats(state: AppState<'_>, on: bool) -> Result<bool, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let dir = app
            .config_dir
            .clone()
            .ok_or_else(|| ServerError::new("INTERNAL", "the app has no settings folder"))?;
        let mut prefs = Prefs::load(&dir);
        prefs.usage_stats = on;
        prefs
            .save(&dir)
            .map_err(|e| ServerError::io("save the choices", e))?;
        Ok(on)
    })
    .await
}

/// Makes the app start, or not, when the person logs in. Nothing changes when it already matches.
pub fn apply_open_at_login(handle: &AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let autostart = handle.autolaunch();
    let enabled = autostart.is_enabled().map_err(|e| e.to_string())?;
    match (on, enabled) {
        (true, false) => autostart.enable().map_err(|e| e.to_string()),
        (false, true) => autostart.disable().map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_the_choices_keeps_the_saved_language() {
        let saved = Prefs {
            language: LangPref::En,
            usage_stats: false,
            ..Prefs::default()
        };
        let incoming = Prefs {
            lan_access: true,
            language: LangPref::System,
            usage_stats: true,
            ..Prefs::default()
        };
        let kept = keep_language(incoming, &saved);
        assert_eq!(kept.language, LangPref::En);
        assert!(!kept.usage_stats, "only its own switch turns statistics on");
        assert!(kept.lan_access, "the other choices are the window's");
    }

    #[test]
    fn a_server_error_becomes_one_message_and_action() {
        let e = UiError::from(&ServerError::new("DOWNLOAD", "x: connection reset"));
        assert_eq!(e.key, "serverDownload");
        assert_eq!(e.action, state::Action::Retry);
        assert_eq!(e.detail, "x: connection reset");
    }

    #[test]
    fn a_backup_folder_must_be_writable_and_outside_the_data() {
        let dir = server::test_dir("backup-folder");
        let data = dir.join("data");
        std::fs::create_dir_all(data.join("inner")).unwrap();
        let mine = dir.join("Sao lưu");
        std::fs::create_dir_all(&mine).unwrap();
        assert!(check_backup_folder(&mine, &data).is_ok());
        assert_eq!(
            check_backup_folder(&data.join("inner"), &data)
                .unwrap_err()
                .code,
            "BACKUP_FOLDER"
        );
        assert!(check_backup_folder(&dir.join("missing"), &data).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn counts_the_files_under_a_folder() {
        let dir = server::test_dir("size");
        std::fs::create_dir_all(dir.join("a/b")).unwrap();
        std::fs::write(dir.join("a/one"), [0u8; 10]).unwrap();
        std::fs::write(dir.join("a/b/two"), [0u8; 5]).unwrap();
        assert_eq!(dir_size(&dir), 15);
        assert_eq!(dir_size(&dir.join("missing")), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_server_window_shrinks_to_a_small_screen() {
        let wanted = (1180.0, 780.0);
        let min = (900.0, 600.0);
        assert_eq!(fitted(wanted, min, None), (wanted, min));
        assert_eq!(fitted(wanted, min, Some((1920.0, 1080.0))), (wanted, min));
        // A 1280×720 laptop screen: the height gives way, the minimum follows it.
        assert_eq!(
            fitted(wanted, min, Some((1280.0, 720.0))),
            ((1180.0, 672.0), (900.0, 600.0))
        );
        assert_eq!(
            fitted(wanted, min, Some((800.0, 600.0))),
            ((752.0, 552.0), (752.0, 552.0))
        );
    }
}
