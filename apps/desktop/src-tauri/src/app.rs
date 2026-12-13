//! What the tray and the window share: the engine as last seen, the one long call a cancel stops, the
//! approval page of a login in progress, the computer's role and the server it may run.
use crate::chrome;
use crate::cli::{self as agent_cli, AgentStatus, Cli, CliError, Doctor, ProfileLogin};
use crate::engine::{self, Located, Verdict};
use crate::i18n::{Lang, Strings};
use crate::prefs::Prefs;
use crate::process::{self, Slot};
use crate::server::{self, Supervisor};
use crate::state::{self, Action, Role, TrayState};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, RwLock};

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
    /// The language the app shows now; the person may change it while it runs.
    lang: RwLock<Lang>,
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
    /// The app's own settings folder: the chosen role lives there.
    pub config_dir: Option<PathBuf>,
    role: Mutex<Option<Role>>,
    /// The server this computer runs in the server role (none where the app cannot run it).
    pub server: Option<Arc<Supervisor>>,
    /// Why there is no server here, for the window to say.
    pub server_unavailable: Option<server::ServerError>,
    /// The last measure of the server's data and when it was taken: walking the folders is not free.
    pub server_size: Mutex<Option<(std::time::Instant, u64)>>,
    /// The step of a server start in progress, for a window opened meanwhile.
    pub server_step: Mutex<Option<server::Step>>,
    /// Set while the server starts; a second start waits for the first instead.
    pub server_starting: AtomicBool,
}

impl App {
    pub fn new(app_version: String, install_dir: PathBuf, in_applications: bool) -> Self {
        Self {
            lang: RwLock::new(Lang::detect()),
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
            config_dir: None,
            role: Mutex::new(None),
            server: None,
            server_unavailable: None,
            server_size: Mutex::new(None),
            server_step: Mutex::new(None),
            server_starting: AtomicBool::new(false),
        }
    }

    /// Reads the role chosen on an earlier run from `config_dir`; `server` is the supervisor, or why
    /// this computer cannot have one.
    pub fn with_settings(
        mut self,
        config_dir: PathBuf,
        server: Result<Arc<Supervisor>, server::ServerError>,
    ) -> Self {
        let mut role = read_role(&config_dir.join(ROLE_FILE));
        *self.lang.get_mut().unwrap() = Prefs::load(&config_dir).language.resolve();
        self.config_dir = Some(config_dir);
        match server {
            Ok(sup) => {
                // A server's data with no saved role: the app was removed with its settings (the
                // Windows uninstaller deletes them) and installed again. The data says what this is.
                if role.is_none() && sup.paths().secrets().is_file() {
                    role = Some(Role::Server);
                }
                self.server = Some(sup);
            }
            Err(e) => self.server_unavailable = Some(e),
        }
        *self.role.get_mut().unwrap() = role;
        self
    }

    pub fn lang(&self) -> Lang {
        *self.lang.read().unwrap()
    }

    pub fn set_lang(&self, lang: Lang) {
        *self.lang.write().unwrap() = lang;
    }

    /// `section.key` in the app's language now.
    pub fn t(&self, key: &str) -> String {
        Strings::of(self.lang()).get(key)
    }

    pub fn role(&self) -> Option<Role> {
        *self.role.lock().unwrap()
    }

    pub fn is_server(&self) -> bool {
        self.role() == Some(Role::Server)
    }

    /// Keeps the member's choice for the next runs.
    pub fn set_role(&self, role: Role) -> std::io::Result<()> {
        if let Some(dir) = &self.config_dir {
            std::fs::create_dir_all(dir)?;
            let text = serde_json::to_string(&role).map_err(std::io::Error::other)?;
            std::fs::write(dir.join(ROLE_FILE), text)?;
        }
        *self.role.lock().unwrap() = Some(role);
        Ok(())
    }

    /// Forgets the role and that the sign-up page was opened, after the server's data was deleted.
    pub fn forget_role(&self) -> std::io::Result<()> {
        if let Some(dir) = &self.config_dir {
            for file in [ROLE_FILE, SIGNUP_OPENED_FILE] {
                match std::fs::remove_file(dir.join(file)) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
        }
        *self.role.lock().unwrap() = None;
        Ok(())
    }

    /// True once: the first time the server is up, the browser opens its sign-up page.
    pub fn first_server_start(&self) -> bool {
        let Some(dir) = &self.config_dir else {
            return false;
        };
        let mark = dir.join(SIGNUP_OPENED_FILE);
        if mark.exists() {
            return false;
        }
        std::fs::write(&mark, b"").is_ok()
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
        if self.is_server() {
            return self.server.as_ref().map(|s| s.paths().logs());
        }
        agent_logs_dir(self.last().and_then(|s| s.status).as_ref())
    }

    pub fn hub_url(&self) -> Option<String> {
        if self.is_server() {
            return self.server.as_ref().and_then(|s| s.status().url);
        }
        agent_hub_url(self.last().and_then(|s| s.status).as_ref())
    }

    /// Where to open Gomfeed in the browser: in the server role the public address while sharing is on.
    pub fn open_address(&self) -> Option<String> {
        if self.is_server() {
            return self.server.as_ref().and_then(|s| s.open_address());
        }
        self.hub_url()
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

const ROLE_FILE: &str = "role.json";
const SIGNUP_OPENED_FILE: &str = "signup-opened";

/// The role chosen on an earlier run, read from the settings folder without the app.
pub fn saved_role(config_dir: &Path) -> Option<Role> {
    read_role(&config_dir.join(ROLE_FILE))
}

/// The saved role; a missing or unreadable file means none was chosen.
fn read_role(file: &Path) -> Option<Role> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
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

/// Shows a file in Finder or Explorer, selected.
pub fn reveal_file(file: &Path) {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = process::command("/usr/bin/open");
        c.arg("-R").arg(file);
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| "C:\\Windows".into());
        let mut c = process::command(system.join("explorer.exe"));
        let mut select = std::ffi::OsString::from("/select,");
        select.push(file);
        c.arg(select);
        c
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut cmd = {
        let mut c = process::command("xdg-open");
        c.arg(file.parent().unwrap_or(file));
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

/// The agent's logs folder, as it reports it: the server's logs are elsewhere.
pub fn agent_logs_dir(status: Option<&AgentStatus>) -> Option<PathBuf> {
    status
        .and_then(|s| s.logs_dir.clone())
        .map(PathBuf::from)
        .or_else(engine::default_logs_dir)
}

/// The Gomfeed the agent logged in to, when its address is one a browser may open.
pub fn agent_hub_url(status: Option<&AgentStatus>) -> Option<String> {
    status
        .and_then(|s| s.hub_url.clone())
        .filter(|u| u.starts_with("https://") || agent_cli::is_loopback_http(u))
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
    fn the_agents_own_address_and_logs_come_from_its_status() {
        let status = |json: &str| crate::cli::parse_json::<AgentStatus>(json).unwrap();
        let local = status(
            r#"{"loggedIn":true,"version":"0.1.10","hubUrl":"http://127.0.0.1:64786","logsDir":"/a/logs"}"#,
        );
        assert_eq!(
            agent_hub_url(Some(&local)).as_deref(),
            Some("http://127.0.0.1:64786")
        );
        assert_eq!(agent_logs_dir(Some(&local)), Some(PathBuf::from("/a/logs")));
        // An address a browser should not be sent to in the clear is not shown.
        let plain = status(r#"{"loggedIn":true,"version":"0.1.10","hubUrl":"http://g.example"}"#);
        assert_eq!(agent_hub_url(Some(&plain)), None);
        assert_eq!(agent_logs_dir(Some(&plain)), engine::default_logs_dir());
    }

    #[test]
    fn the_role_is_kept_for_the_next_run_and_sign_up_opens_once() {
        let dir = server::test_dir("role");
        let app = App::new("0.2.0".into(), PathBuf::new(), true).with_settings(
            dir.clone(),
            Err(server::ServerError::new("IO", "none in tests")),
        );
        assert_eq!(app.role(), None);
        app.set_role(Role::Server).unwrap();
        assert!(app.is_server());
        let again = App::new("0.2.0".into(), PathBuf::new(), true).with_settings(
            dir.clone(),
            Err(server::ServerError::new("IO", "none in tests")),
        );
        assert_eq!(again.role(), Some(Role::Server));
        assert!(again.first_server_start());
        assert!(!again.first_server_start());
        std::fs::write(dir.join(ROLE_FILE), "garbage").unwrap();
        let broken = App::new("0.2.0".into(), PathBuf::new(), true).with_settings(
            dir.clone(),
            Err(server::ServerError::new("IO", "none in tests")),
        );
        assert_eq!(broken.role(), None);
        std::fs::remove_dir_all(dir).unwrap();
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
