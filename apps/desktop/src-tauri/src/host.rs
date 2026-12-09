//! The window's commands for choosing what this computer is for, and for the server it runs in the
//! server role. Like the wizard's, they take nothing or an enum: what starts and what opens is decided
//! here.
use crate::app::{self, App, UiError};
use crate::engine;
use crate::i18n::Lang;
use crate::server::{self, ServerError, Source, Supervisor};
use crate::state::{self, Role, Screen};
use serde::Serialize;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

type AppState<'a> = State<'a, Arc<App>>;

/// Sent with each step of a server start.
pub const PROGRESS_EVENT: &str = "server-progress";
/// Sent when a server start ends, well or not.
pub const CHANGED_EVENT: &str = "server-changed";
/// The web app's page for the first account, which becomes the workspace's owner.
const SIGN_UP_PATH: &str = "/sign-up";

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
    pub lang: Lang,
    pub app_version: String,
    pub screen: Screen,
}

/// Which screen the window shows: the role question, the member wizard or the server.
#[tauri::command]
pub async fn app_state(state: AppState<'_>) -> Result<WindowState, ()> {
    let app = state.inner().clone();
    Ok(tauri::async_runtime::spawn_blocking(move || WindowState {
        lang: app.lang,
        app_version: app.app_version.clone(),
        screen: state::screen(
            app.role(),
            app.in_applications,
            engine::locate_here().is_some(),
        ),
    })
    .await
    .expect("app state task panicked"))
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
        start_server(&handle, &app);
    }
    app.request_refresh(false);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerState {
    pub status: server::Status,
    /// A start runs, from before its first step until it ends.
    pub starting: bool,
    /// The step of a start in progress.
    pub step: Option<server::Step>,
    pub error: Option<UiError>,
    /// What the server keeps on this computer (the database, backups, files), in bytes.
    pub data_bytes: Option<u64>,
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
                error: Some(UiError::from(&error)),
                data_bytes: None,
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
        ServerState {
            error: status.error.as_ref().map(UiError::from),
            status,
            starting,
            step: *app.server_step.lock().unwrap(),
            data_bytes: Some(data_bytes),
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

/// Starts the server on a thread of its own; a start already running is left to finish. Each step goes
/// out as `server-progress`, the end as `server-changed`. The first time the server is up, the browser
/// opens its sign-up page.
pub fn start_server(handle: &AppHandle, app: &Arc<App>) {
    let Some(sup) = app.server.clone() else {
        return;
    };
    if app.server_starting.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = handle.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        // Cleared however the start ends, a panic included, or no start could run again.
        let _starting = Starting(&app);
        // The download reports every chunk; the window hears each whole percent.
        let last_percent = AtomicU64::new(u64::MAX);
        let result = sup.start(Source::Download, &|step| {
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
        });
        drop(_starting);
        if result.is_ok()
            && app.first_server_start()
            && let Some(url) = sup.status().url
        {
            app::open_url(&format!("{url}{SIGN_UP_PATH}"));
        }
        let _ = handle.emit(CHANGED_EVENT, ());
        app.request_refresh(false);
    });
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
fn unavailable(app: &App) -> ServerError {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_error_becomes_one_message_and_action() {
        let e = UiError::from(&ServerError::new("DOWNLOAD", "x: connection reset"));
        assert_eq!(e.key, "serverDownload");
        assert_eq!(e.action, state::Action::Retry);
        assert_eq!(e.detail, "x: connection reset");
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
}
