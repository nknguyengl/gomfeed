//! What the tray and the wizard share: the engine as last seen, the one long call a cancel stops, and
//! the approval page of a login in progress.
use crate::chrome;
use crate::cli::{self as agent_cli, AgentStatus, Cli, CliError, Doctor, ProfileLogin};
use crate::engine::{self, Located, Verdict};
use crate::i18n::{Lang, Strings};
use crate::process::{self, Slot};
use crate::state::{self, Action, TrayState};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

pub const CHROME_DOWNLOAD: &str = "https://www.google.com/chrome/";

/// The engine as one look found it.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub located: Option<Located>,
    pub engine_version: Option<String>,
    pub verdict: Verdict,
    pub status: Option<AgentStatus>,
    pub error: Option<CliError>,
    pub tray: TrayState,
}

/// An error as the wizard shows it: the message key under `errors.`, one action, and the agent's own
/// words for the details line.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiError {
    pub code: String,
    pub key: String,
    pub action: Action,
    pub detail: String,
}

impl From<CliError> for UiError {
    fn from(e: CliError) -> Self {
        let (key, action) = state::explain(&e.code, &e.message);
        let detail = match &e.hint {
            Some(h) => format!("{}\n{}", e.message, h),
            None => e.message.clone(),
        };
        Self {
            code: e.code,
            key: key.into(),
            action,
            detail,
        }
    }
}

pub struct App {
    pub lang: Lang,
    pub strings: Strings,
    pub app_version: String,
    /// The bundled `install/` folder with install.sh and install.ps1.
    pub install_dir: PathBuf,
    /// False when macOS runs the app from the dmg or a translocated copy: the app then only says so.
    pub in_applications: bool,
    pub slot: Slot,
    last: Mutex<Option<Snapshot>>,
    last_doctor: Mutex<Option<Doctor>>,
    login_url: Mutex<Option<String>>,
    /// The tray asked to turn posting on: the wizard window shows the confirmation until it is answered.
    writes_confirm: AtomicBool,
    /// Set while an install, login or finish runs (see `begin`).
    busy: AtomicBool,
    /// Asks the tray poll for a look now; `true` runs doctor too.
    refresh: Mutex<Option<Sender<bool>>>,
}

impl App {
    pub fn new(app_version: String, install_dir: PathBuf, in_applications: bool) -> Self {
        let lang = Lang::detect();
        Self {
            lang,
            strings: Strings::load(lang),
            app_version,
            install_dir,
            in_applications,
            slot: Slot::default(),
            last: Mutex::new(None),
            last_doctor: Mutex::new(None),
            login_url: Mutex::new(None),
            writes_confirm: AtomicBool::new(false),
            busy: AtomicBool::new(false),
            refresh: Mutex::new(None),
        }
    }

    pub fn set_refresh(&self, tx: Sender<bool>) {
        *self.refresh.lock().unwrap() = Some(tx);
    }

    /// Asks the tray for a fresh look (after an action changed something).
    pub fn request_refresh(&self, with_doctor: bool) {
        if let Some(tx) = self.refresh.lock().unwrap().as_ref() {
            let _ = tx.send(with_doctor);
        }
    }

    pub fn cli(&self, located: &Located) -> Cli {
        Cli::new(located.exe.clone(), self.slot.clone())
    }

    /// Finds the engine and asks it for its status. Blocking: call off the main thread.
    pub fn look(&self, with_doctor: bool) -> Snapshot {
        let located = engine::locate_here();
        let mut engine_version = None;
        let mut status = None;
        let mut error = None;
        if let Some(found) = &located {
            let cli = self.cli(found);
            match cli.status() {
                Ok(s) => {
                    engine_version = Some(s.version.clone());
                    status = Some(s);
                }
                Err(e) => {
                    // An engine without `--json` still prints its version.
                    engine_version = cli.version().ok();
                    error = Some(e);
                }
            }
            if with_doctor && status.as_ref().is_some_and(|s| s.logged_in) {
                *self.last_doctor.lock().unwrap() = cli.doctor().ok();
            }
        }
        let verdict = engine::verdict(
            located
                .as_ref()
                .map(|l| (l.source, engine_version.as_deref().unwrap_or(""))),
            &self.app_version,
        );
        if status.as_ref().is_none_or(|s| !s.logged_in) {
            *self.last_doctor.lock().unwrap() = None;
        }
        let tray = state::tray_state(
            verdict,
            status.as_ref(),
            self.last_doctor.lock().unwrap().as_ref(),
        );
        let snap = Snapshot {
            located,
            engine_version,
            verdict,
            status,
            error,
            tray,
        };
        *self.last.lock().unwrap() = Some(snap.clone());
        snap
    }

    pub fn last(&self) -> Option<Snapshot> {
        self.last.lock().unwrap().clone()
    }

    pub fn set_login_url(&self, url: Option<String>) {
        *self.login_url.lock().unwrap() = url;
    }

    pub fn login_url(&self) -> Option<String> {
        self.login_url.lock().unwrap().clone()
    }

    pub fn ask_writes_confirm(&self) {
        self.writes_confirm.store(true, Ordering::Release);
    }

    /// Whether the confirmation is waiting; `take` also clears it.
    pub fn writes_confirm(&self, take: bool) -> bool {
        if take {
            self.writes_confirm.swap(false, Ordering::AcqRel)
        } else {
            self.writes_confirm.load(Ordering::Acquire)
        }
    }

    pub fn cancel(&self) -> bool {
        process::cancel(&self.slot)
    }

    /// The first profile's login as its open window shows it.
    pub fn first_profile(&self, snap: &Snapshot) -> Result<Option<ProfileLogin>, CliError> {
        let (Some(found), Some(status)) = (&snap.located, &snap.status) else {
            return Ok(None);
        };
        let Some(profile) = status.profiles.first() else {
            return Ok(None);
        };
        let report = self.cli(found).profile_status(&profile.name)?;
        Ok(report.profiles.into_iter().find(|p| p.name == profile.name))
    }

    pub fn logs_dir(&self) -> Option<PathBuf> {
        self.last()
            .and_then(|s| s.status)
            .and_then(|s| s.logs_dir)
            .map(PathBuf::from)
            .or_else(engine::default_logs_dir)
    }

    pub fn hub_url(&self) -> Option<String> {
        self.last()
            .and_then(|s| s.status)
            .and_then(|s| s.hub_url)
            .filter(|u| u.starts_with("https://") || agent_cli::is_loopback_http(u))
    }

    /// Claims the one long step (install, login, finish) for as long as the returned value lives.
    /// A second one while it runs gets `BUSY`: they would share the cancel slot, and two installs
    /// would write the same folder.
    pub fn begin(self: &Arc<Self>) -> Result<Busy, UiError> {
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err(UiError {
                code: "BUSY".into(),
                key: "busy".into(),
                action: Action::Retry,
                detail: String::new(),
            });
        }
        Ok(Busy(self.clone()))
    }
}

/// The claim `App::begin` hands out; dropping it frees the long step.
pub struct Busy(Arc<App>);

impl Drop for Busy {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

pub fn chrome_found() -> bool {
    chrome::chrome_found()
}

/// Opens a web page in the default browser. Only the app's own addresses reach here.
pub fn open_url(url: &str) {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = process::command("/usr/bin/open");
        c.arg(url);
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut c = process::command(system32("rundll32.exe"));
        c.arg("url.dll,FileProtocolHandler").arg(url);
        c
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut cmd = {
        let mut c = process::command("xdg-open");
        c.arg(url);
        c
    };
    spawn_detached(&mut cmd);
}

/// Opens a folder in Finder or Explorer; its parent when it does not exist yet.
pub fn open_folder(dir: &Path) {
    let dir = if dir.is_dir() {
        dir
    } else {
        dir.parent().unwrap_or(dir)
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = process::command("/usr/bin/open");
        // `open` launches a bundle (a folder named like `x.app`); show it in Finder instead.
        if dir.extension().is_some() {
            c.arg("-R");
        }
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| "C:\\Windows".into());
        process::command(system.join("explorer.exe"))
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut cmd = process::command("xdg-open");
    cmd.arg(dir);
    spawn_detached(&mut cmd);
}

#[cfg(windows)]
fn system32(exe: &str) -> PathBuf {
    let system = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| "C:\\Windows".into());
    system.join("System32").join(exe)
}

fn spawn_detached(cmd: &mut std::process::Command) {
    use std::process::Stdio;
    if let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        // Reap it so it never lingers as a zombie.
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_posting_confirmation_waits_until_it_is_answered_once() {
        let app = App::new("0.2.0".into(), PathBuf::new(), true);
        assert!(!app.writes_confirm(false));
        app.ask_writes_confirm();
        assert!(app.writes_confirm(false));
        assert!(app.writes_confirm(false));
        assert!(app.writes_confirm(true));
        assert!(!app.writes_confirm(false));
        assert!(!app.writes_confirm(true));
    }

    #[test]
    fn an_agent_error_becomes_one_message_and_action() {
        let e: UiError = CliError {
            code: "NEED_LOGIN".into(),
            message: "no answer".into(),
            hint: Some("hint text".into()),
        }
        .into();
        assert_eq!(e.key, "needLogin");
        assert_eq!(e.action, Action::LoginAgain);
        assert_eq!(e.detail, "no answer\nhint text");
    }

    #[test]
    fn one_long_step_at_a_time() {
        let app = Arc::new(App::new("0.1.2".into(), PathBuf::from("/x"), true));
        let first = app.begin().ok().unwrap();
        let second = app.begin().err().unwrap();
        assert_eq!(second.code, "BUSY");
        assert_eq!(second.key, "busy");
        drop(first);
        assert!(app.begin().is_ok());
    }
}
