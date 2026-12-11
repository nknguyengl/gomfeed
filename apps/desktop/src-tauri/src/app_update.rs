//! The app's own updates: once a day the app looks for a newer Gomfeed app, says so, and installs it
//! only when the person clicks. The download is checked against the key built into the app before
//! anything is replaced. On the computer that runs the server, the server stops first and the new
//! app starts it again.
use crate::app::{App, UiError};
use crate::host;
use crate::state::Action;
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

/// Every change of the state goes to the window with the whole state.
pub const EVENT: &str = "app-update";
/// Asks the server window to show its Updates tab.
pub const OPEN_EVENT: &str = "app-update-open";
/// The first look a while after the app starts, then once a day, as for the server.
const FIRST_CHECK: Duration = Duration::from_secs(10 * 60);
const CHECK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// The file the release pipeline publishes beside the installers.
const MANIFEST: &str = "latest/download/desktop-update.json";
/// Left in the settings folder before an install: the new app opens its window even when the old one
/// was started at login, hidden in the tray.
const REOPEN_FILE: &str = "reopen-window";
/// How long an install waits for the server's own work (a backup, its update) to end before it gives up.
const SERVER_WAIT: Duration = Duration::from_secs(10 * 60);
/// How long a tray click waits for a look that is already running.
const CHECK_WAIT: Duration = Duration::from_secs(2 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Task {
    Checking,
    /// `total` is unknown when the host does not say the size.
    Downloading {
        got: u64,
        total: Option<u64>,
    },
    Installing,
}

/// A newer app found by the last check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub version: String,
    /// Plain text; the window never reads it as markup.
    pub notes: Option<String>,
    /// As the release says it (RFC 3339).
    pub date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateState {
    /// The app version in use.
    pub current: String,
    /// When the last check ended (RFC 3339); nothing is kept across restarts.
    pub checked_at: Option<String>,
    pub available: Option<Found>,
    pub task: Option<Task>,
    /// The last check or install that failed.
    pub failure: Option<UiError>,
}

/// The one copy of the app's update state, managed by Tauri.
pub struct AppUpdater {
    inner: Mutex<Inner>,
}

struct Inner {
    view: AppUpdateState,
    /// What the last check found, for the install to download.
    update: Option<Update>,
    /// The tray asked to show the app's update before the server window could hear it.
    open_asked: bool,
}

impl AppUpdater {
    pub fn new(current: String) -> Self {
        Self {
            inner: Mutex::new(Inner {
                view: AppUpdateState {
                    current,
                    checked_at: None,
                    available: None,
                    task: None,
                    failure: None,
                },
                update: None,
                open_asked: false,
            }),
        }
    }

    pub fn view(&self) -> AppUpdateState {
        self.inner.lock().unwrap().view.clone()
    }

    /// The newer version found, for the tray.
    pub fn found_version(&self) -> Option<String> {
        self.inner
            .lock()
            .unwrap()
            .view
            .available
            .as_ref()
            .map(|f| f.version.clone())
    }

    /// Starts `task` unless another one runs.
    fn start(&self, task: Task) -> Result<(), UiError> {
        let mut inner = self.inner.lock().unwrap();
        if inner.view.task.is_some() {
            return Err(busy());
        }
        inner.view.task = Some(task);
        inner.view.failure = None;
        Ok(())
    }

    /// Starts `task`; the claim ends it however the work ends.
    fn claim(self: &Arc<Self>, handle: &AppHandle, task: Task) -> Result<Claim, UiError> {
        self.start(task)?;
        let claim = Claim {
            updater: self.clone(),
            handle: handle.clone(),
            done: false,
        };
        claim.changed();
        Ok(claim)
    }

    fn change(&self, f: impl FnOnce(&mut Inner)) {
        f(&mut self.inner.lock().unwrap());
    }

    fn checking(&self) -> bool {
        self.inner.lock().unwrap().view.task == Some(Task::Checking)
    }
}

/// Held while a check or an install runs.
struct Claim {
    updater: Arc<AppUpdater>,
    handle: AppHandle,
    /// The new app is in place and this one is about to exit: the task stays shown, so nothing
    /// offers to install again meanwhile.
    done: bool,
}

impl Claim {
    fn set(&self, f: impl FnOnce(&mut Inner)) {
        self.updater.change(f);
        self.changed();
    }

    fn changed(&self) {
        let _ = self.handle.emit(EVENT, self.updater.view());
    }

    fn fail(&self, error: UiError) -> UiError {
        self.set(|i| i.view.failure = Some(error.clone()));
        error
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        self.updater.change(|i| i.view.task = None);
        self.changed();
        // The tray shows or hides its update item.
        self.handle.state::<Arc<App>>().request_refresh(false);
    }
}

fn updater(handle: &AppHandle) -> Arc<AppUpdater> {
    handle.state::<Arc<AppUpdater>>().inner().clone()
}

/// The update file on the releases page, or on the host `GOMFEED_DOWNLOAD_URL` names.
fn manifest_url(base: &str) -> String {
    format!("{base}/{MANIFEST}")
}

/// Only a finished release newer than this app counts: a test release (`1.2.0-beta.1`) never does.
fn counts(current: &semver::Version, offered: &semver::Version) -> bool {
    offered.pre.is_empty() && offered > current
}

/// Asks the releases page for a newer app. Downloads nothing.
async fn look(handle: &AppHandle) -> Result<Option<Update>, UpdaterError> {
    let endpoint = manifest_url(&crate::server::payload::releases_base());
    let url: tauri::Url = endpoint.parse()?;
    handle
        .updater_builder()
        .endpoints(vec![url])?
        .version_comparator(|current, release| counts(&current, &release.version))
        // A link that stops answering ends the work instead of holding it forever.
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(60))
        })
        .build()?
        .check()
        .await
}

fn found(update: &Update) -> Found {
    Found {
        version: update.version.clone(),
        notes: update.body.clone().filter(|n| !n.trim().is_empty()),
        date: update.raw_json["pub_date"].as_str().map(str::to_string),
    }
}

/// Looks for a newer app. `quiet` is the daily look: a failure there is not shown, as the person did
/// not ask.
pub async fn check(handle: &AppHandle, quiet: bool) -> Result<Option<Found>, UiError> {
    let me = updater(handle);
    let claim = me.claim(handle, Task::Checking)?;
    match look(handle).await {
        Ok(update) => {
            let available = update.as_ref().map(found);
            claim.set(|i| {
                i.view.checked_at = Some(jiff::Timestamp::now().to_string());
                i.view.available = available.clone();
                i.update = update;
            });
            Ok(available)
        }
        Err(e) if quiet => Err(explain(&e)),
        Err(e) => Err(claim.fail(explain(&e))),
    }
}

/// Downloads the newer app, checks it, installs it and opens it again. On Windows the installer
/// ends this app and opens the new one; elsewhere the app restarts once the new one is in place.
pub async fn install(handle: AppHandle) -> Result<(), UiError> {
    let me = updater(&handle);
    let mut claim = me.claim(
        &handle,
        Task::Downloading {
            got: 0,
            total: None,
        },
    )?;
    let stored = me.inner.lock().unwrap().update.clone();
    let update = match stored {
        Some(update) => update,
        None => match look(&handle).await {
            Ok(Some(update)) => {
                let available = found(&update);
                claim.set(|i| {
                    i.view.available = Some(available);
                    i.update = Some(update.clone());
                });
                update
            }
            Ok(None) => return Err(claim.fail(no_update())),
            Err(e) => return Err(claim.fail(explain(&e))),
        },
    };

    // The window hears each whole percent, not each chunk.
    let mut got = 0u64;
    let mut shown = u64::MAX;
    let bytes = update
        .download(
            |chunk, total| {
                got += chunk as u64;
                let step = total.map_or(got >> 20, |t| got * 100 / t.max(1));
                if step != shown {
                    shown = step;
                    claim.set(|i| i.view.task = Some(Task::Downloading { got, total }));
                }
            },
            || {},
        )
        .await
        .map_err(|e| claim.fail(explain(&e)))?;

    claim.set(|i| i.view.task = Some(Task::Installing));
    let app = handle.state::<Arc<App>>().inner().clone();
    let worker = handle.clone();
    let installed =
        tauri::async_runtime::spawn_blocking(move || put_in_place(&worker, &app, &update, &bytes))
            .await
            .unwrap_or_else(|_| Err(failed("the install ended unexpectedly")));
    if let Err(e) = installed {
        return Err(claim.fail(e));
    }
    claim.done = true;
    // From a thread that is not the main one: the app exits as usual (the server already stopped),
    // the single-instance lock is let go, then the new app starts.
    handle.request_restart();
    Ok(())
}

/// Replaces the app with the downloaded one. In the server role the server stops first, once its own
/// work has ended, and starts again if the install fails and it was running; it never runs while its
/// files could be replaced.
fn put_in_place(
    handle: &AppHandle,
    app: &Arc<App>,
    update: &Update,
    bytes: &[u8],
) -> Result<(), UiError> {
    let reopen = app.config_dir.as_deref().map(|d| d.join(REOPEN_FILE));
    // Before the install: on Windows it never returns.
    if let Some(file) = &reopen {
        let _ = std::fs::write(file, b"");
    }
    let installed = if app.is_server() && app.server.is_some() {
        // Refused (BUSY) while the server starts, updates, backs up or restores: wait for that to end.
        let deadline = Instant::now() + SERVER_WAIT;
        let (result, was_running) = loop {
            let attempt = host::exclusive(handle, app, |sup, _| {
                let was_running = sup.status().phase == crate::server::Phase::Running;
                sup.stop();
                let result = update.install(bytes);
                if result.is_ok() {
                    // Nothing starts it again before the app restarts.
                    sup.quit();
                }
                Ok((result, was_running))
            });
            match attempt {
                Err(e) if e.code == "BUSY" && Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_secs(2));
                }
                other => break other.map_err(|e| UiError::from(&e))?,
            }
        };
        if result.is_err() && was_running {
            host::start_server(handle, app);
        }
        result.map_err(|e| explain(&e))
    } else {
        update.install(bytes).map_err(|e| explain(&e))
    };
    if installed.is_err()
        && let Some(file) = &reopen
    {
        let _ = std::fs::remove_file(file);
    }
    installed
}

/// True once after an update: the new app shows its window even if it was started for the tray.
pub fn take_reopen(config_dir: Option<&Path>) -> bool {
    config_dir
        .map(|d| d.join(REOPEN_FILE))
        .is_some_and(|f| std::fs::remove_file(f).is_ok())
}

/// The daily look, on every role. A look never downloads.
pub fn start_daily_check(handle: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        loop {
            let _ = tauri::async_runtime::block_on(check(&handle, true));
            std::thread::sleep(CHECK_EVERY);
        }
    });
}

/// From the tray: in the server role the window's Updates tab says the server stops first; a
/// member's app updates at once, its window showing how far it got. A look still running is waited
/// for, so the click is not lost.
pub fn from_tray(handle: &AppHandle, app: &App) {
    crate::window::show_main(handle);
    if app.is_server() {
        updater(handle).change(|i| i.open_asked = true);
        let _ = handle.emit(OPEN_EVENT, ());
    } else {
        let handle = handle.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + CHECK_WAIT;
            loop {
                match tauri::async_runtime::block_on(install(handle.clone())) {
                    Err(e)
                        if e.code == "BUSY"
                            && updater(&handle).checking()
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(500));
                    }
                    _ => break,
                }
            }
        });
    }
}

fn error(code: &str, detail: String) -> UiError {
    let (key, action) = explain_code(code);
    UiError {
        code: code.into(),
        key: key.into(),
        action,
        detail,
    }
}

fn busy() -> UiError {
    error("BUSY", String::new())
}

fn no_update() -> UiError {
    error("APP_UPDATE_NONE", "no newer app was found".into())
}

fn failed(detail: &str) -> UiError {
    error("APP_UPDATE_FAILED", detail.into())
}

/// The plain words for each failure; the plugin's own words go to the details line.
fn explain(e: &UpdaterError) -> UiError {
    let code = match e {
        UpdaterError::Reqwest(_) | UpdaterError::Network(_) => "APP_UPDATE_OFFLINE",
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => "APP_UPDATE_BAD_FILE",
        UpdaterError::AuthenticationFailed => "APP_UPDATE_NO_ACCESS",
        UpdaterError::Io(io) if io.kind() == std::io::ErrorKind::PermissionDenied => {
            "APP_UPDATE_NO_ACCESS"
        }
        UpdaterError::ReleaseNotFound
        | UpdaterError::TargetNotFound(_)
        | UpdaterError::TargetsNotFound(_)
        | UpdaterError::Serialization(_)
        | UpdaterError::Semver(_)
        | UpdaterError::UrlParse(_)
        | UpdaterError::InsecureTransportProtocol => "APP_UPDATE_CHECK",
        _ => "APP_UPDATE_FAILED",
    };
    error(code, e.to_string())
}

/// The message key under `errors.` and the one action for each code.
fn explain_code(code: &str) -> (&'static str, Action) {
    match code {
        "BUSY" => ("busy", Action::Retry),
        "APP_UPDATE_OFFLINE" => ("appUpdateOffline", Action::Retry),
        "APP_UPDATE_BAD_FILE" => ("appUpdateBadFile", Action::CopyDetails),
        "APP_UPDATE_NO_ACCESS" => ("appUpdateNoAccess", Action::CopyDetails),
        "APP_UPDATE_CHECK" => ("appUpdateCheck", Action::Retry),
        "APP_UPDATE_NONE" => ("appUpdateNone", Action::Retry),
        _ => ("appUpdateFailed", Action::CopyDetails),
    }
}

#[tauri::command]
pub async fn app_update_state(handle: AppHandle) -> Result<AppUpdateState, ()> {
    Ok(updater(&handle).view())
}

/// True once after the tray asked to show the app's update: a window that was not listening yet still
/// opens its Updates tab.
#[tauri::command]
pub async fn app_update_take_open(handle: AppHandle) -> Result<bool, ()> {
    let me = updater(&handle);
    let mut inner = me.inner.lock().unwrap();
    Ok(std::mem::take(&mut inner.open_asked))
}

/// Looks for a newer app; installs nothing.
#[tauri::command]
pub async fn app_update_check(handle: AppHandle) -> Result<Option<Found>, UiError> {
    check(&handle, false).await
}

/// Downloads, installs and reopens the app; resolves only when the install failed or was refused.
#[tauri::command]
pub async fn app_update_install(handle: AppHandle) -> Result<(), UiError> {
    install(handle).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::{Lang, Strings};

    const CODES: &[&str] = &[
        "BUSY",
        "APP_UPDATE_OFFLINE",
        "APP_UPDATE_BAD_FILE",
        "APP_UPDATE_NO_ACCESS",
        "APP_UPDATE_CHECK",
        "APP_UPDATE_NONE",
        "APP_UPDATE_FAILED",
    ];

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    #[test]
    fn only_a_newer_finished_release_counts() {
        assert!(counts(&v("0.1.2"), &v("0.1.3")));
        assert!(counts(&v("0.1.2"), &v("1.0.0")));
        assert!(!counts(&v("0.1.2"), &v("0.1.2")));
        assert!(!counts(&v("0.1.2"), &v("0.1.1")));
        assert!(!counts(&v("0.1.2"), &v("0.2.0-beta.1")));
        assert!(!counts(&v("0.1.2"), &v("0.1.3-rc.1")));
    }

    #[test]
    fn the_update_file_follows_the_download_override() {
        use crate::server::payload::releases_base_from;
        assert_eq!(
            manifest_url(&releases_base_from(None)),
            "https://releases.gomfeed.com/latest/download/desktop-update.json"
        );
        assert_eq!(
            manifest_url(&releases_base_from(Some("http://127.0.0.1:8099/"))),
            "http://127.0.0.1:8099/latest/download/desktop-update.json"
        );
        assert_eq!(
            manifest_url(&releases_base_from(Some("  "))),
            "https://releases.gomfeed.com/latest/download/desktop-update.json"
        );
    }

    #[test]
    fn failures_are_told_apart() {
        let code = |e: UpdaterError| explain(&e).code;
        assert_eq!(
            code(UpdaterError::Network("refused".into())),
            "APP_UPDATE_OFFLINE"
        );
        assert_eq!(
            code(UpdaterError::MissingSignedVersion),
            "APP_UPDATE_BAD_FILE"
        );
        assert_eq!(
            code(UpdaterError::SignedVersionMismatch {
                signed: "0.1.3".into(),
                announced: "0.1.4".into()
            }),
            "APP_UPDATE_BAD_FILE"
        );
        assert_eq!(
            code(UpdaterError::Io(std::io::Error::from(
                std::io::ErrorKind::PermissionDenied
            ))),
            "APP_UPDATE_NO_ACCESS"
        );
        assert_eq!(code(UpdaterError::ReleaseNotFound), "APP_UPDATE_CHECK");
        assert_eq!(
            code(UpdaterError::InsecureTransportProtocol),
            "APP_UPDATE_CHECK"
        );
        assert_eq!(code(UpdaterError::UnsupportedOs), "APP_UPDATE_FAILED");
    }

    #[test]
    fn every_update_failure_has_its_own_words_in_both_languages() {
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for code in CODES {
                let path = format!("errors.{}", explain_code(code).0);
                assert_ne!(s.get(&path), path, "{code} in {lang:?}");
            }
        }
    }

    #[test]
    fn one_task_at_a_time() {
        let me = AppUpdater::new("0.1.2".into());
        me.change(|i| i.view.failure = Some(failed("an earlier try")));
        assert!(me.start(Task::Checking).is_ok());
        assert!(
            me.view().failure.is_none(),
            "a new try clears the last failure"
        );
        let refused = me.start(Task::Installing).unwrap_err();
        assert_eq!(
            (refused.code.as_str(), refused.key.as_str()),
            ("BUSY", "busy")
        );
        assert_eq!(me.view().task, Some(Task::Checking));
        me.change(|i| i.view.task = None);
        assert!(me.start(Task::Installing).is_ok());
    }

    #[test]
    fn the_window_comes_back_once_after_an_update() {
        let dir = std::env::temp_dir().join(format!("gomfeed-reopen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!take_reopen(Some(&dir)));
        std::fs::write(dir.join(REOPEN_FILE), b"").unwrap();
        assert!(take_reopen(Some(&dir)));
        assert!(!take_reopen(Some(&dir)));
        assert!(!take_reopen(None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_state_reads_as_the_window_expects() {
        let mut state = AppUpdater::new("0.1.2".into()).view();
        state.task = Some(Task::Downloading {
            got: 5,
            total: Some(10),
        });
        state.available = Some(Found {
            version: "0.1.3".into(),
            notes: None,
            date: None,
        });
        let json = serde_json::to_value(&state).unwrap();
        assert_eq!(json["current"], "0.1.2");
        assert_eq!(json["checkedAt"], serde_json::Value::Null);
        assert_eq!(json["task"]["kind"], "downloading");
        assert_eq!(json["task"]["got"], 5);
        assert_eq!(json["available"]["version"], "0.1.3");
    }
}
