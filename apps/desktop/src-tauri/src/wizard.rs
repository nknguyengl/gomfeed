//! The commands the wizard window may call. Each takes nothing or an enum, never a command line, a
//! path or a URL: what runs and what opens is decided here.
use crate::app::{self, App, UiError};
use crate::cli::{Check, CliError, DaemonAction, ProfileLogin};
use crate::engine::{self, InstallFailure, Source, Verdict};
use crate::i18n::Lang;
use crate::state::{self, Action, Facts, Step};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

type AppState<'a> = State<'a, Arc<App>>;

/// Runs blocking work off the main thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .expect("wizard task panicked")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WizardState {
    pub lang: Lang,
    pub app_version: String,
    pub step: Step,
    pub verdict: Verdict,
    pub source: Option<Source>,
    pub engine_version: Option<String>,
    /// The first profile, the one the wizard sets up.
    pub profile: Option<String>,
    pub profile_login: Option<ProfileLogin>,
    pub running: bool,
    /// The tray asked to turn posting on: the window asks the member first.
    pub confirm_writes: bool,
    /// An installed engine that answered with an error.
    pub error: Option<UiError>,
}

/// Where the member is, derived from the engine every time. `networks_skipped` is the window's own
/// "skip, do it later" choice.
#[tauri::command]
pub async fn wizard_state(
    state: AppState<'_>,
    networks_skipped: bool,
) -> Result<WizardState, UiError> {
    let app = state.inner().clone();
    Ok(blocking(move || {
        let snap = app.look(false);
        let profile_login = app.first_profile(&snap).ok().flatten();
        let facts = Facts {
            in_applications: app.in_applications,
            chrome_found: app::chrome_found(),
            verdict: snap.verdict,
            status: snap.status.as_ref(),
            first_profile: profile_login.as_ref(),
            networks_skipped,
        };
        let step = state::next_step(&facts);
        WizardState {
            lang: app.lang,
            app_version: app.app_version.clone(),
            step,
            verdict: snap.verdict,
            source: snap.located.as_ref().map(|l| l.source),
            engine_version: snap.engine_version.clone(),
            profile: snap
                .status
                .as_ref()
                .and_then(|s| s.profiles.first())
                .map(|p| p.name.clone()),
            profile_login,
            running: snap.status.as_ref().is_some_and(|s| s.running),
            confirm_writes: app.writes_confirm(false)
                && snap.status.as_ref().is_some_and(|s| s.logged_in),
            error: snap
                .error
                .clone()
                .filter(|_| matches!(snap.verdict, Verdict::Current | Verdict::Older))
                .map(UiError::from),
        }
    })
    .await)
}

fn install_error(failure: InstallFailure, tail: String) -> UiError {
    let key = match failure {
        InstallFailure::LinkConflict => "linkConflict",
        InstallFailure::InUse => "inUse",
        InstallFailure::Download => "download",
        InstallFailure::Cancelled => "cancelled",
        InstallFailure::Other => "installFailed",
    };
    UiError {
        code: "INSTALL_FAILED".into(),
        key: key.into(),
        action: Action::Retry,
        detail: tail,
    }
}

/// Installs or updates the engine with the bundled script, for the app's own version. Each output
/// line is sent as an `install-log` event.
#[tauri::command]
pub async fn install_engine(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        engine::install(&app.install_dir, &app.app_version, &app.slot, |_, line| {
            let _ = handle.emit("install-log", line.to_string());
        })
        .map_err(|(failure, tail)| install_error(failure, tail))
    })
    .await;
    state.request_refresh(false);
    result
}

/// `gomfeed login`: the agent opens the approval page; its address is sent as `login-url` and kept for
/// "open the page again".
#[tauri::command]
pub async fn login(handle: AppHandle, state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        let Some(found) = engine::locate_here() else {
            return Err(UiError::from(CliError::new(
                "NEED_SETUP",
                "gomfeed is not installed",
            )));
        };
        app.set_login_url(None);
        let cli = app.cli(&found);
        let res = cli.login(|url| {
            app.set_login_url(Some(url.to_string()));
            let _ = handle.emit("login-url", ());
        });
        app.set_login_url(None);
        res.map_err(UiError::from)
    })
    .await;
    state.request_refresh(true);
    result
}

/// Opens the approval page of the login in progress again (the member closed the tab).
#[tauri::command]
pub fn reopen_login_page(state: AppState<'_>) -> bool {
    match state.login_url() {
        Some(url) => {
            app::open_url(&url);
            true
        }
        None => false,
    }
}

/// Stops the install or login in progress, with everything it started. Off the main thread: stopping
/// waits for the process tree.
#[tauri::command]
pub async fn cancel(state: AppState<'_>) -> Result<bool, ()> {
    let app = state.inner().clone();
    Ok(blocking(move || app.cancel()).await)
}

/// Opens the first profile's Chrome window for the member to sign in to the networks.
#[tauri::command]
pub async fn open_profile(state: AppState<'_>) -> Result<(), UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let snap = app.look(false);
        let (Some(found), Some(profile)) = (
            snap.located.as_ref(),
            snap.status.as_ref().and_then(|s| s.profiles.first()),
        ) else {
            return Err(UiError::from(CliError::new("NEED_SETUP", "no profile yet")));
        };
        app.cli(found)
            .profile_open(&profile.name)
            .map_err(UiError::from)
    })
    .await
}

/// The light poll of the networks step: the first profile's window, read every few seconds.
#[tauri::command]
pub async fn profile_status(state: AppState<'_>) -> Result<Option<ProfileLogin>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let snap = app.last().unwrap_or_else(|| app.look(false));
        app.first_profile(&snap).map_err(UiError::from)
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishResult {
    pub checks: Vec<Check>,
    /// The background agent was started (no check failed).
    pub started: bool,
}

/// The last step, as `gomfeed setup` ends: doctor, and the daemon only when no check failed.
#[tauri::command]
pub async fn finish(state: AppState<'_>) -> Result<FinishResult, UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        let Some(found) = engine::locate_here() else {
            return Err(UiError::from(CliError::new(
                "NEED_SETUP",
                "gomfeed is not installed",
            )));
        };
        let cli = app.cli(&found);
        let report = cli.doctor().map_err(UiError::from)?;
        if report.failed() {
            return Ok(FinishResult {
                checks: report.checks,
                started: false,
            });
        }
        cli.daemon(DaemonAction::Start).map_err(UiError::from)?;
        Ok(FinishResult {
            checks: report.checks,
            started: true,
        })
    })
    .await;
    state.request_refresh(true);
    result
}

/// The member's answer to "turn posting on?", the only way posting is turned on from the app. Refused
/// unless the tray asked: the window never turns posting on by itself.
#[tauri::command]
pub async fn answer_writes(state: AppState<'_>, accept: bool) -> Result<(), UiError> {
    let app = state.inner().clone();
    if !accept {
        app.writes_confirm(true);
        return Ok(());
    }
    let _busy = app.begin()?;
    let result = blocking(move || {
        if !app.writes_confirm(false) {
            return Err(UiError::from(CliError::new(
                "NOT_ASKED",
                "posting was not asked for from the tray",
            )));
        }
        let Some(found) = engine::locate_here() else {
            return Err(UiError::from(CliError::new(
                "NEED_SETUP",
                "gomfeed is not installed",
            )));
        };
        app.cli(&found).writes(true).map_err(UiError::from)?;
        app.writes_confirm(true);
        Ok(())
    })
    .await;
    state.request_refresh(false);
    result
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkKind {
    Hub,
    ChromeDownload,
    Logs,
}

#[tauri::command]
pub fn open_link(state: AppState<'_>, kind: LinkKind) -> bool {
    match kind {
        LinkKind::Hub => state.hub_url().map(|u| app::open_url(&u)).is_some(),
        LinkKind::ChromeDownload => {
            app::open_url(app::CHROME_DOWNLOAD);
            true
        }
        LinkKind::Logs => state.logs_dir().map(|d| app::open_folder(&d)).is_some(),
    }
}
