//! The Gomfeed server bundled in the app: Postgres, the hub and the web app, started in that order,
//! watched, restarted when they fail, and stopped with the app.
pub mod backup;
pub mod bundle;
pub mod check;
pub mod diagnostic_facts;
pub mod docker_import;
pub mod health;
pub mod history;
pub mod integrations;
pub mod log;
pub mod logs;
pub mod memory;
pub mod paths;
pub mod payload;
pub mod postgres;
pub mod remote;
pub mod schedule;
pub mod secrets;
pub mod services;
pub mod update;
pub mod update_check;
pub mod watchdog;

pub use paths::Paths;

use crate::process::{self, Job};
use health::{Awake, Backoff};
use integrations::Integrations;
use postgres::Postgres;
use secrets::Secrets;
use serde::{Deserialize, Serialize};
use services::{Layout, Service};
use std::ffi::OsString;
use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ServerError {
    pub code: String,
    pub message: String,
}

impl ServerError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn io(what: &str, e: std::io::Error) -> Self {
        Self::new("IO", &format!("{what}: {e}"))
    }
}

impl fmt::Display for ServerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

/// Variables a child inherits from the app; everything else is dropped, so a `DATABASE_URL` or `PG*`
/// in the member's own environment never reaches the server. `pg_bin` goes first on `PATH`.
const PASSED_ENV: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "LANG",
    "SystemRoot",
    "SystemDrive",
    "windir",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "USERNAME",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "PATHEXT",
    "COMSPEC",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
];

pub fn base_env(pg_bin: Option<&Path>) -> Vec<(OsString, OsString)> {
    let mut out: Vec<(OsString, OsString)> = PASSED_ENV
        .iter()
        .filter_map(|k| std::env::var_os(k).map(|v| (OsString::from(k), v)))
        .collect();
    let mut path: Vec<PathBuf> = pg_bin.map(Path::to_path_buf).into_iter().collect();
    if let Some(system) = std::env::var_os("PATH") {
        path.extend(std::env::split_paths(&system));
    }
    if let Ok(joined) = std::env::join_paths(path) {
        out.push(("PATH".into(), joined));
    }
    out
}

/// Runs `cmd` to its end with its output appended to `log` (never a pipe), inside `job` when given.
/// Returns the exit code, or None when it was killed at the deadline.
pub fn run_logged(
    cmd: Command,
    job: Option<&Job>,
    log: &Path,
    timeout: Duration,
) -> std::io::Result<Option<i32>> {
    run_logged_with(cmd, Stdio::null(), job, log, timeout)
}

/// `run_logged` with `stdin` as the child's input.
pub fn run_logged_with(
    mut cmd: Command,
    stdin: Stdio,
    job: Option<&Job>,
    log: &Path,
    timeout: Duration,
) -> std::io::Result<Option<i32>> {
    if std::fs::metadata(log).is_ok_and(|m| m.len() > log::MAX_BYTES) {
        let mut old = log.as_os_str().to_owned();
        old.push(".1");
        let _ = std::fs::rename(log, old);
    }
    let out: File = OpenOptions::new().create(true).append(true).open(log)?;
    cmd.stdin(stdin).stdout(out.try_clone()?).stderr(out);
    let mut child = match job {
        Some(job) => job.spawn(&mut cmd)?,
        None => cmd.spawn()?,
    };
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.code());
        }
        if Instant::now() >= deadline {
            process::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// What a command run by `run_captured` printed, and how it ended.
pub struct Captured {
    /// None when it was killed by a signal.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// Runs `cmd` to its end inside `job` and returns what it printed, or None when it was killed at the
/// deadline. For a command whose output is its answer (a token, a list): nothing is written to a log.
pub fn run_captured(
    mut cmd: Command,
    job: &Job,
    timeout: Duration,
) -> std::io::Result<Option<Captured>> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = job.spawn(&mut cmd)?;
    fn drain(pipe: Option<impl Read + Send + 'static>) -> thread::JoinHandle<String> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    }
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if Instant::now() >= deadline {
            process::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    Ok(status.map(|status| Captured {
        code: status.code(),
        stdout,
        stderr,
    }))
}

pub fn port_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn pick_port() -> Result<u16, ServerError> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .map_err(|e| ServerError::io("find a free port", e))
}

/// What the app remembers between runs: the ports (reused, so addresses stay put), the payload
/// version in use, and the pids a watchdog or the next start has to stop.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    pub version: Option<String>,
    pub pg_port: Option<u16>,
    pub web_port: Option<u16>,
    pub hub_pid: Option<u32>,
    pub web_pid: Option<u32>,
    /// A server version an update moved to, failed with and was taken back from: not tried again on
    /// its own, only from the window's button.
    pub failed_update: Option<String>,
    /// The dump of an update or restore that finished but whose marker could not be removed: a marker
    /// naming it is not undone.
    pub committed: Option<PathBuf>,
    /// The public address while sharing on the internet is on: the hub's origin.
    pub share: Option<String>,
    /// The tunnel that serves the public address, until it is seen stopped: a watchdog or the next
    /// start stops one an app that was killed left behind.
    pub tunnel_pid: Option<u32>,
    /// A downloaded server version the person chose to install when the app quits: the next start
    /// installs it.
    pub install_on_quit: Option<String>,
}

impl Saved {
    pub fn load(paths: &Paths) -> Self {
        std::fs::read(paths.state())
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, paths: &Paths) {
        let json = serde_json::to_vec_pretty(self).expect("state serializes");
        let _ = secrets::write_private(&paths.state(), &json);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Stopped,
    Starting,
    Running,
    Stopping,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Health {
    Stopped,
    Starting,
    Up,
    Down,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    pub postgres: Health,
    pub hub: Health,
    pub web: Health,
    /// The web app's address on this computer, while it runs.
    pub url: Option<String>,
    pub error: Option<ServerError>,
    /// The computer is kept awake for a running job.
    pub awake: bool,
}

impl Default for Status {
    fn default() -> Self {
        Self {
            phase: Phase::Stopped,
            postgres: Health::Stopped,
            hub: Health::Stopped,
            web: Health::Stopped,
            url: None,
            error: None,
            awake: false,
        }
    }
}

/// A step of a start, for a progress line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "step")]
pub enum Step {
    Download {
        got: u64,
        total: u64,
    },
    Unpack,
    Database,
    Migrate,
    Hub,
    Web,
    /// A dump of the database before it is changed.
    Backup,
    /// The database is being replaced.
    Restore,
}

/// A part of the server that restarts on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Postgres,
    Hub,
    Web,
}

impl Part {
    fn noun(self) -> &'static str {
        match self {
            Part::Postgres => "database",
            Part::Hub => "hub",
            Part::Web => "web app",
        }
    }
}

/// What the running parts use.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Usage {
    pub pg_port: u16,
    pub web_port: u16,
    /// Resident bytes per part; Postgres counts its children too.
    pub memory: Vec<(Part, u64)>,
}

/// Where the payload comes from.
pub enum Source {
    /// The release of the version this app was built for.
    Download,
    /// A release folder on disk (`index.json`, `index.json.sig`, the archive), checked against `keys`.
    Release { dir: PathBuf, keys: Vec<[u8; 32]> },
}

struct Running {
    layout: Layout,
    pg: Postgres,
    secrets: Secrets,
    /// What the hub runs with now: the saved file, or the settings it ran with before a change failed.
    integrations: Integrations,
    pg_port: u16,
    web_port: u16,
    hub: Option<Service>,
    web: Option<Service>,
    watchdog: Option<std::process::Child>,
    /// The tunnel serving the public address, while sharing is on.
    tunnel: Option<remote::Tunnel>,
}

impl Running {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.web_port)
    }
}

pub struct Supervisor {
    paths: Paths,
    job: Job,
    /// Start the watchdog that stops the server if the app is killed (macOS; the job object does
    /// that on Windows). Off in unit tests, whose binary is not the app.
    watchdog: bool,
    status: Mutex<Status>,
    running: Mutex<Option<Running>>,
    stop: AtomicBool,
    monitor: Mutex<Option<thread::JoinHandle<()>>>,
    /// Held by a start, an update, a backup, a restore, a delete and a change of the integrations, so
    /// only one of them runs.
    maint: Mutex<()>,
    work: Mutex<update::Work>,
    /// When the scheduler next looks for a newer server.
    next_check: Mutex<SystemTime>,
    /// Before this the scheduler does not retry a failed daily backup.
    next_backup: Mutex<SystemTime>,
    /// The app is quitting: nothing starts any more.
    quitting: AtomicBool,
    share: Mutex<remote::Share>,
    /// Set by `cancel_share`: the wait it stopped is no failure.
    share_cancel: AtomicBool,
    /// Checks of the public address that failed in a row.
    share_misses: AtomicU32,
    /// A turning on of sharing runs, from Tailscale's first step until the hub has its new origin.
    share_busy: AtomicBool,
    /// Holds back a tunnel that keeps ending.
    share_backoff: Mutex<Backoff>,
    /// The tunnel failed in a way that waits for the person (a broken install, Funnel not allowed):
    /// checks leave it until sharing is turned on again.
    share_halted: AtomicBool,
    /// Held while `Saved` is read and written back, so two changes do not undo each other.
    saved: Mutex<()>,
    /// When the running server finished starting; a restart of one service keeps it.
    started_at: Mutex<Option<Instant>>,
    /// The web app listens on the local network, not only on this computer.
    lan: AtomicBool,
    /// The tunnel the tests use in place of the real one.
    #[cfg(test)]
    fake_tunnel: Mutex<Option<PathBuf>>,
    /// How long the tests give a sign-in.
    #[cfg(test)]
    approve_within: Mutex<Duration>,
}

/// How often the monitor looks.
const TICK: Duration = Duration::from_secs(5);
/// Failed health checks in a row before a running service is restarted.
const FAILURES_BEFORE_RESTART: u32 = 3;

impl Supervisor {
    pub fn new(paths: Paths, watchdog: bool) -> Result<Self, ServerError> {
        // Sharing on from an earlier run shows as being checked until the first check after a start.
        let share = remote::Share::from_intent(Saved::load(&paths).share);
        Ok(Self {
            paths,
            job: Job::new().map_err(|e| ServerError::io("create the job object", e))?,
            watchdog,
            status: Mutex::new(Status::default()),
            running: Mutex::new(None),
            stop: AtomicBool::new(false),
            monitor: Mutex::new(None),
            maint: Mutex::new(()),
            work: Mutex::new(update::Work::default()),
            next_check: Mutex::new(SystemTime::now() + update::FIRST_CHECK),
            next_backup: Mutex::new(SystemTime::UNIX_EPOCH),
            quitting: AtomicBool::new(false),
            share: Mutex::new(share),
            share_cancel: AtomicBool::new(false),
            share_misses: AtomicU32::new(0),
            share_busy: AtomicBool::new(false),
            share_backoff: Mutex::new(Backoff::default()),
            share_halted: AtomicBool::new(false),
            saved: Mutex::new(()),
            started_at: Mutex::new(None),
            lan: AtomicBool::new(false),
            #[cfg(test)]
            fake_tunnel: Mutex::new(None),
            #[cfg(test)]
            approve_within: Mutex::new(remote::APPROVE_WITHIN),
        })
    }

    /// Changes what is kept between runs and writes it back.
    fn edit_saved<T>(&self, f: impl FnOnce(&mut Saved) -> T) -> T {
        let _held = self.saved.lock().unwrap();
        let mut saved = Saved::load(&self.paths);
        let out = f(&mut saved);
        saved.save(&self.paths);
        out
    }

    /// Stops the server for good, as the app quits: what runs stops, a start or a task in progress
    /// starts nothing more, and a Postgres a task runs on its own is stopped too. A task cut this way
    /// is undone by the next start.
    pub fn quit(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        // A wait for a sign-in or an approval would turn Funnel on after the app is gone.
        self.cancel_share();
        self.stop();
        if self.maint.try_lock().is_err() {
            let _ = self.stop_postgres();
        }
    }

    fn quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    fn check_quitting(&self) -> Result<(), ServerError> {
        if self.quitting() {
            return Err(ServerError::new("NOT_RUNNING", "Gomfeed is quitting"));
        }
        Ok(())
    }

    /// Stops a Postgres of this data folder that runs outside `running` (a task's own, or an earlier
    /// run's), whatever payload it came from.
    fn stop_postgres(&self) -> Result<(), ServerError> {
        let installed = std::fs::read_dir(self.paths.payloads())
            .map(|entries| {
                entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.join("VERSION").is_file())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        // The version in use first: its pg_ctl matches the cluster.
        let dirs: Vec<PathBuf> = payload::current(&self.paths)
            .into_iter()
            .chain(installed)
            .collect();
        let Some(first) = dirs.first() else {
            // No payload: nothing of this folder can run.
            return Ok(());
        };
        if Postgres::new(first, &self.paths).postmaster_pid().is_none() {
            return Ok(());
        }
        let mut last = Ok(());
        for dir in &dirs {
            match Postgres::new(dir, &self.paths).clear_stale() {
                Ok(()) => return Ok(()),
                Err(e) => last = Err(e),
            }
        }
        last
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    pub fn paths(&self) -> &Paths {
        &self.paths
    }

    fn set_status(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().unwrap());
    }

    /// The pids of Postgres, the hub and the web app while they run.
    pub fn pids(&self) -> Vec<(&'static str, u32)> {
        let guard = self.running.lock().unwrap();
        let Some(run) = guard.as_ref() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if let Some(pid) = run.pg.postmaster_pid() {
            out.push(("postgres", pid));
        }
        for (name, svc) in [("hub", &run.hub), ("web", &run.web)] {
            if let Some(svc) = svc {
                out.push((name, svc.pid()));
            }
        }
        out
    }

    /// How long the server has run since it last finished starting. A restart of one part keeps
    /// counting; stopping or restarting the whole server starts again from zero.
    pub fn uptime(&self) -> Option<Duration> {
        self.started_at.lock().unwrap().map(|t| t.elapsed())
    }

    /// The ports and resident memory of the running parts. `None` when nothing runs, or while a
    /// restart holds the server: a poll never waits for it.
    pub fn usage(&self) -> Option<Usage> {
        let (pg_port, web_port, pids) = {
            let guard = self.running.try_lock().ok()?;
            let run = guard.as_ref()?;
            let mut pids: Vec<(Part, u32)> = Vec::new();
            if let Some(pid) = run.pg.postmaster_pid() {
                pids.push((Part::Postgres, pid));
            }
            for (part, svc) in [(Part::Hub, &run.hub), (Part::Web, &run.web)] {
                if let Some(svc) = svc {
                    pids.push((part, svc.pid()));
                }
            }
            (run.pg_port, run.web_port, pids)
        };
        let probes: Vec<memory::Probe> = pids
            .iter()
            .map(|(part, pid)| memory::Probe {
                pid: *pid,
                tree: *part == Part::Postgres,
            })
            .collect();
        let memory = pids
            .iter()
            .zip(memory::resident(&probes))
            .filter_map(|((part, _), bytes)| Some((*part, bytes?)))
            .collect();
        Some(Usage {
            pg_port,
            web_port,
            memory,
        })
    }

    /// Whether the web app is set to listen on the local network.
    pub fn lan_access(&self) -> bool {
        self.lan.load(Ordering::SeqCst)
    }

    /// Sets whether the web app listens on the local network from its next start; true when this
    /// changed it. A running server takes it after [`Self::restart_for_lan`].
    pub fn set_lan_access(&self, on: bool) -> bool {
        self.lan.swap(on, Ordering::SeqCst) != on
    }

    /// The web app's address on the local network, while the server runs with that access on.
    pub fn lan_url(&self) -> Option<String> {
        let port = self.running.try_lock().ok()?.as_ref()?.web_port;
        self.lan_origin_for(port)
    }

    fn lan_origin_for(&self, web_port: u16) -> Option<String> {
        if !self.lan_access() {
            return None;
        }
        Some(match services::lan_address()? {
            std::net::IpAddr::V4(ip) => format!("http://{ip}:{web_port}"),
            std::net::IpAddr::V6(ip) => format!("http://[{ip}]:{web_port}"),
        })
    }

    /// Starts the web app and the hub again so the web app listens where it is now told and the hub
    /// trusts its address on the network. Nothing to do when the server is not running.
    pub fn restart_for_lan(&self) -> Result<(), ServerError> {
        if self.running.lock().unwrap().is_none() {
            return Ok(());
        }
        self.restart_part(Part::Web)?;
        self.restart_part(Part::Hub)
    }

    /// Stops the whole server and starts it again on the version in use.
    pub fn restart(self: &Arc<Self>, progress: &dyn Fn(Step)) -> Result<(), ServerError> {
        self.check_quitting()?;
        self.stop();
        self.start(Source::Download, progress)
    }

    /// Restarts one part of the running server and waits until it answers. Postgres takes the web
    /// app and the hub down with it and brings them back after it, in the start order.
    pub fn restart_part(&self, part: Part) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.check_quitting()?;
        let mut guard = self.running.lock().unwrap();
        let run = guard
            .as_mut()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        log::shared(self.paths.logs().join(log::EVENTS))
            .lock()
            .unwrap()
            .line(&format!("the {} is starting again, as asked", part.noun()));
        let affected: &[Part] = match part {
            Part::Postgres => &[Part::Postgres, Part::Hub, Part::Web],
            Part::Hub => &[Part::Hub],
            Part::Web => &[Part::Web],
        };
        let mark = |health: Health| {
            self.set_status(|s| {
                for p in affected {
                    match p {
                        Part::Postgres => s.postgres = health,
                        Part::Hub => s.hub = health,
                        Part::Web => s.web = health,
                    }
                }
            })
        };
        mark(Health::Starting);
        let result = self.restart_part_in(run, part);
        match &result {
            Ok(()) => mark(Health::Up),
            Err(e) => {
                mark(Health::Down);
                log::shared(self.paths.logs().join(log::EVENTS))
                    .lock()
                    .unwrap()
                    .line(&format!("the {} did not start again: {e}", part.noun()));
            }
        }
        result
    }

    fn restart_part_in(&self, run: &mut Running, part: Part) -> Result<(), ServerError> {
        match part {
            Part::Hub => self.restart_hub_in(run),
            Part::Web => {
                if let Some(old) = run.web.take() {
                    old.stop(Duration::from_secs(5));
                }
                self.spawn_web(run)?;
                self.edit_saved(|s| s.web_pid = run.web.as_ref().map(Service::pid));
                self.wait_ready(run, "web")
            }
            Part::Postgres => {
                // The web app and the hub hold connections: they go first, as on a full stop.
                if let Some(web) = run.web.take() {
                    web.stop(Duration::from_secs(5));
                }
                if let Some(hub) = run.hub.take() {
                    hub.stop(Duration::from_secs(10));
                }
                self.edit_saved(|s| {
                    s.hub_pid = None;
                    s.web_pid = None;
                });
                run.pg.stop();
                run.pg.clear_stale()?;
                run.pg.start(&self.job)?;
                self.spawn_web(run)?;
                self.edit_saved(|s| s.web_pid = run.web.as_ref().map(Service::pid));
                self.wait_ready(run, "web")?;
                self.spawn_hub(run)?;
                self.edit_saved(|s| s.hub_pid = run.hub.as_ref().map(Service::pid));
                self.wait_ready(run, "hub")
            }
        }
    }

    /// Installs what is missing and starts Postgres, `hub prestart`, the hub and the web app, each
    /// once the one before is ready. Blocks until the web app answers or a step fails. An update or a
    /// restore an earlier run left half done is undone first.
    pub fn start(
        self: &Arc<Self>,
        source: Source,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        if self.running.lock().unwrap().is_none() {
            self.paths.prepare()?;
            if let Err(e) = self.recover() {
                self.set_status(|s| {
                    *s = Status {
                        phase: Phase::Failed,
                        error: Some(e.clone()),
                        ..Status::default()
                    }
                });
                return Err(e);
            }
        }
        self.start_locked(source, progress)
    }

    fn start_locked(
        self: &Arc<Self>,
        source: Source,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        if self.running.lock().unwrap().is_some() {
            return Ok(());
        }
        self.check_quitting()?;
        self.stop.store(false, Ordering::SeqCst);
        self.set_status(|s| {
            *s = Status {
                phase: Phase::Starting,
                postgres: Health::Starting,
                hub: Health::Starting,
                web: Health::Starting,
                ..Status::default()
            }
        });
        match self.bring_up(source, progress) {
            Ok(run) => {
                let url = run.origin();
                *self.running.lock().unwrap() = Some(run);
                *self.started_at.lock().unwrap() = Some(Instant::now());
                self.set_status(|s| {
                    s.phase = Phase::Running;
                    s.postgres = Health::Up;
                    s.hub = Health::Up;
                    s.web = Health::Up;
                    s.url = Some(url);
                });
                let me = Arc::clone(self);
                *self.monitor.lock().unwrap() = Some(thread::spawn(move || me.monitor()));
                // The web app's port can change between runs: the tunnel starts on this run's. Off the
                // caller's thread: a tunnel takes a few seconds to say it serves.
                let me = Arc::clone(self);
                thread::spawn(move || me.keep_share());
                Ok(())
            }
            Err(e) => {
                self.set_status(|s| {
                    *s = Status {
                        phase: Phase::Failed,
                        error: Some(e.clone()),
                        ..Status::default()
                    }
                });
                Err(e)
            }
        }
    }

    fn bring_up(&self, source: Source, progress: &dyn Fn(Step)) -> Result<Running, ServerError> {
        if let Ok(exe) = std::env::current_exe() {
            paths::check_not_translocated(&exe)?;
        }
        self.paths.prepare()?;
        // The version in use stays until an update moves it: an app older than its server runs that
        // server. The first start installs the release this app was built for; a lost pointer brings
        // back the last version that ran when it is newer, never an older one under its data.
        let payload = match source {
            Source::Download => match payload::current(&self.paths) {
                Some(dir) => dir,
                None => {
                    let want = Saved::load(&self.paths)
                        .version
                        .filter(|v| payload::newer(v, payload::SERVER_VERSION))
                        .unwrap_or_else(|| payload::SERVER_VERSION.to_string());
                    payload::ensure(&self.paths, &want, &|got, total| {
                        progress(Step::Download { got, total })
                    })?
                }
            },
            Source::Release { dir, keys } => {
                progress(Step::Unpack);
                let (version, dir) = payload::install_release_dir(&self.paths, &dir, &keys)?;
                payload::set_current(&self.paths, &version)?;
                dir
            }
        };
        let version = std::fs::read_to_string(payload.join("VERSION"))
            .map(|v| v.trim().to_string())
            .map_err(|e| ServerError::io("read the payload version", e))?;
        let secrets = secrets::load_or_create(&self.paths.secrets())?;
        let integrations = Integrations::load(&self.paths.integrations())?;
        let saved = Saved::load(&self.paths);
        watchdog::stop_children(&self.paths, &saved, &self.tunnel_program());

        progress(Step::Database);
        let pg = Postgres::new(&payload, &self.paths);
        pg.clear_stale()?;
        if !pg.initialized() {
            pg.init(&secrets.postgres)?;
        }
        let pg_port = match saved.pg_port.filter(|p| port_free(*p)) {
            Some(port) => port,
            None => pick_port()?,
        };
        pg.configure(pg_port)?;
        pg.start(&self.job)?;
        self.edit_saved(|s| {
            s.version = Some(version);
            s.pg_port = Some(pg_port);
            s.hub_pid = None;
            s.web_pid = None;
        });

        let mut run = Running {
            layout: Layout::new(&payload),
            pg,
            secrets,
            integrations,
            pg_port,
            web_port: 0,
            hub: None,
            web: None,
            watchdog: None,
            tunnel: None,
        };
        // From here on a failure stops what has started.
        if let Err(e) = self.bring_up_services(&mut run, saved.web_port, progress) {
            self.shut_down(run);
            return Err(e);
        }
        Ok(run)
    }

    fn bring_up_services(
        &self,
        run: &mut Running,
        web_port: Option<u16>,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        if self.watchdog {
            run.watchdog = watchdog::spawn(&self.paths)?;
        }
        progress(Step::Migrate);
        let log = self.paths.logs().join("prestart.log");
        let env = services::prestart_env(&run.layout, &self.paths, &run.secrets, run.pg_port);
        let cmd = services::prestart_command(&run.layout, env);
        match run_logged(cmd, Some(&self.job), &log, Duration::from_secs(15 * 60)) {
            Ok(Some(0)) => {}
            Ok(_) => {
                return Err(ServerError::new(
                    "PRESTART",
                    &format!("preparing the database failed:\n{}", log::tail(&log, 15)),
                ));
            }
            Err(e) => return Err(ServerError::io("run hub prestart", e)),
        }

        let hub_port = services::hub_port();
        if !port_free(hub_port) {
            return Err(ServerError::new(
                "PORT_IN_USE",
                &format!("port {hub_port} on this computer is used by another program"),
            ));
        }
        run.web_port = match web_port.filter(|p| port_free(*p)) {
            Some(port) => port,
            None => pick_port()?,
        };
        // The web app first: the hub sends messages and runs jobs once it is up, so after an update
        // it is the last step, and a failure before it puts the data back with nothing sent twice.
        // Each pid is kept as soon as it runs: if the app ends during the start, the watchdog and the
        // next start find it.
        progress(Step::Web);
        self.spawn_web(run)?;
        self.edit_saved(|s| {
            s.web_port = Some(run.web_port);
            s.web_pid = run.web.as_ref().map(Service::pid);
        });
        self.wait_ready(run, "web")?;

        progress(Step::Hub);
        self.spawn_hub(run)?;
        self.edit_saved(|s| s.hub_pid = run.hub.as_ref().map(Service::pid));
        self.wait_ready(run, "hub")?;
        Ok(())
    }

    fn spawn_hub(&self, run: &mut Running) -> Result<(), ServerError> {
        let mut env = services::hub_env(
            &run.layout,
            &self.paths,
            &run.secrets,
            &run.integrations,
            run.pg_port,
            &run.origin(),
            self.public_origin().as_deref(),
        );
        if let Some(lan) = self.lan_origin_for(run.web_port) {
            services::trust_origin(&mut env, &lan);
        }
        let cmd = services::hub_command(&run.layout, env);
        run.hub = Some(Service::spawn("hub", cmd, &self.job, &self.paths.logs())?);
        Ok(())
    }

    fn spawn_web(&self, run: &mut Running) -> Result<(), ServerError> {
        let env = services::web_env(run.web_port, self.lan.load(Ordering::SeqCst));
        let cmd = services::web_command(&run.layout, env);
        run.web = Some(Service::spawn("web", cmd, &self.job, &self.paths.logs())?);
        Ok(())
    }

    /// The web app's port on this computer, while the server runs.
    fn web_port(&self) -> Option<u16> {
        self.running.lock().unwrap().as_ref().map(|r| r.web_port)
    }

    /// Starts the hub again, with the origin it is told now, and waits until it answers.
    fn restart_hub(&self) -> Result<(), ServerError> {
        let mut guard = self.running.lock().unwrap();
        let run = guard
            .as_mut()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        self.restart_hub_in(run)
    }

    /// `restart_hub` with the running server already held.
    fn restart_hub_in(&self, run: &mut Running) -> Result<(), ServerError> {
        if let Some(old) = run.hub.take() {
            old.stop(Duration::from_secs(10));
        }
        self.spawn_hub(run)?;
        self.edit_saved(|s| s.hub_pid = run.hub.as_ref().map(Service::pid));
        self.wait_ready(run, "hub")
    }

    fn health_url(run: &Running, name: &str) -> String {
        if name == "hub" {
            format!("http://127.0.0.1:{}/healthz", services::hub_port())
        } else {
            format!("http://127.0.0.1:{}/icon.svg", run.web_port)
        }
    }

    fn wait_ready(&self, run: &mut Running, name: &'static str) -> Result<(), ServerError> {
        let url = Self::health_url(run, name);
        let svc = if name == "hub" {
            &mut run.hub
        } else {
            &mut run.web
        };
        let up = health::wait_for(&url, Duration::from_secs(120), &self.stop, || {
            svc.as_mut().is_some_and(|s| s.exited().is_none())
        });
        if up {
            return Ok(());
        }
        let log = svc
            .as_ref()
            .map(|s| log::tail(&s.log, 15))
            .unwrap_or_default();
        Err(ServerError::new(
            if name == "hub" {
                "HUB_START"
            } else {
                "WEB_START"
            },
            &format!("the {name} did not start:\n{log}"),
        ))
    }

    /// Stops the web app, the hub, then Postgres. Safe to call when nothing runs.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.monitor.lock().unwrap().take() {
            let _ = handle.join();
        }
        let run = self.running.lock().unwrap().take();
        *self.started_at.lock().unwrap() = None;
        if let Some(run) = run {
            self.set_status(|s| s.phase = Phase::Stopping);
            self.shut_down(run);
        }
        self.set_status(|s| *s = Status::default());
    }

    fn shut_down(&self, mut run: Running) {
        // First, so the public address never reaches a web app on its way down. Sharing stays on and
        // the next start brings the tunnel back.
        if let Some(tunnel) = run.tunnel.take() {
            tunnel.stop();
        }
        if let Some(web) = run.web.take() {
            web.stop(Duration::from_secs(5));
        }
        if let Some(hub) = run.hub.take() {
            hub.stop(Duration::from_secs(10));
        }
        run.pg.stop();
        if let Some(mut dog) = run.watchdog.take() {
            process::kill_tree(dog.id());
            let _ = dog.kill();
            let _ = dog.wait();
        }
        self.edit_saved(|s| {
            s.hub_pid = None;
            s.web_pid = None;
            s.tunnel_pid = None;
        });
    }

    fn sleep_tick(&self) -> bool {
        let until = Instant::now() + TICK;
        while Instant::now() < until {
            if self.stop.load(Ordering::SeqCst) {
                return false;
            }
            thread::sleep(Duration::from_millis(200));
        }
        !self.stop.load(Ordering::SeqCst)
    }

    /// Watches the services until `stop`: restarts one that ended or stopped answering, with backoff,
    /// looks again right after the computer wakes, and holds a wake lock while the hub runs a job.
    fn monitor(self: Arc<Self>) {
        let mut last_wall = SystemTime::now();
        let mut failures = [0u32; 2];
        let mut backoff = [Backoff::default(), Backoff::default(), Backoff::default()];
        let mut awake = Awake::default();
        let mut pass = 0u64;
        let events = log::shared(self.paths.logs().join("supervisor.log"));
        while self.sleep_tick() {
            pass += 1;
            let now_wall = SystemTime::now();
            if health::woke(last_wall, now_wall, TICK) {
                events
                    .lock()
                    .unwrap()
                    .line("the computer woke up: checking every service now");
                failures = [0; 2];
                backoff.iter_mut().for_each(Backoff::reset);
                self.share_backoff.lock().unwrap().reset();
            }
            last_wall = now_wall;
            let mut guard = self.running.lock().unwrap();
            let Some(run) = guard.as_mut() else { break };
            let now = Instant::now();
            for (i, name) in ["hub", "web"].into_iter().enumerate() {
                let url = Self::health_url(run, name);
                let svc = if i == 0 { &mut run.hub } else { &mut run.web };
                let ended = svc.as_mut().is_none_or(|s| s.exited().is_some());
                if !ended && health::ok(&url, Duration::from_secs(3)) {
                    failures[i] = 0;
                    backoff[i].healthy(now);
                    self.set_status(|s| {
                        if i == 0 {
                            s.hub = Health::Up
                        } else {
                            s.web = Health::Up
                        }
                    });
                    continue;
                }
                failures[i] += 1;
                self.set_status(|s| {
                    if i == 0 {
                        s.hub = Health::Down
                    } else {
                        s.web = Health::Down
                    }
                });
                if !ended && failures[i] < FAILURES_BEFORE_RESTART {
                    continue;
                }
                // A hub that cannot reach its database is fixed by restarting Postgres, not the hub.
                if i == 0 && !run.pg.running() {
                    self.set_status(|s| s.postgres = Health::Down);
                    if backoff[2].try_restart(now) {
                        events
                            .lock()
                            .unwrap()
                            .line("Postgres is not running: starting it again");
                        let started = run.pg.clear_stale().and_then(|_| run.pg.start(&self.job));
                        if let Err(e) = started {
                            events
                                .lock()
                                .unwrap()
                                .line(&format!("Postgres did not start: {e}"));
                        }
                    }
                    if !ended {
                        continue;
                    }
                }
                if !backoff[i].try_restart(now) {
                    continue;
                }
                events.lock().unwrap().line(&format!(
                    "the {name} {}: restarting it",
                    if ended { "ended" } else { "stopped answering" }
                ));
                if let Some(old) = svc.take() {
                    old.stop(Duration::from_secs(5));
                }
                let spawned = if i == 0 {
                    self.spawn_hub(run)
                } else {
                    self.spawn_web(run)
                };
                if let Err(e) = spawned {
                    events
                        .lock()
                        .unwrap()
                        .line(&format!("the {name} did not start: {e}"));
                }
                failures[i] = 0;
                self.edit_saved(|s| {
                    s.hub_pid = run.hub.as_ref().map(Service::pid);
                    s.web_pid = run.web.as_ref().map(Service::pid);
                });
            }
            if failures[0] == 0 {
                self.set_status(|s| s.postgres = Health::Up);
            }
            // Every third pass: hold the wake lock while pg-boss has a job running.
            if pass % 3 == 1 {
                let busy =
                    health::active_jobs(&run.pg.tool("psql"), run.pg_port, &run.secrets.postgres)
                        .is_some_and(|n| n > 0);
                awake.set(busy);
                self.set_status(|s| s.awake = busy);
            }
        }
        awake.set(false);
    }
}

#[cfg(test)]
impl Supervisor {
    /// Marks the server as running on `web_port` with nothing started: what the tests of sharing need.
    pub(crate) fn pretend_running(&self, web_port: u16) {
        let payload = self.paths.root.join("no-payload");
        *self.running.lock().unwrap() = Some(Running {
            layout: Layout::new(&payload),
            pg: Postgres::new(&payload, &self.paths),
            secrets: Secrets::generate().unwrap(),
            integrations: Integrations::default(),
            pg_port: 0,
            web_port,
            hub: None,
            web: None,
            watchdog: None,
            tunnel: None,
        });
        self.set_status(|s| {
            s.phase = Phase::Running;
            s.url = Some(format!("http://127.0.0.1:{web_port}"));
        });
    }
}

/// A fresh folder for a test, under the system's temporary folder.
#[cfg(test)]
pub fn test_dir(name: &str) -> PathBuf {
    use std::sync::atomic::AtomicU32;
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!(
        "gomfeed-desktop-{name}-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_child_environment_drops_what_is_not_listed() {
        // SAFETY: tests that read the environment do not run concurrently with this variable.
        unsafe { std::env::set_var("DATABASE_URL", "postgres://elsewhere") };
        let env = base_env(Some(Path::new("/payload/postgres/bin")));
        assert!(!env.iter().any(|(k, _)| k == "DATABASE_URL"));
        let path = env.iter().find(|(k, _)| k == "PATH").unwrap();
        let first = std::env::split_paths(&path.1).next().unwrap();
        assert_eq!(first, Path::new("/payload/postgres/bin"));
    }

    #[test]
    fn saved_state_round_trips_and_tolerates_a_bad_file() {
        let tmp = test_dir("saved");
        let paths = Paths::new(&tmp);
        assert_eq!(Saved::load(&paths), Saved::default());
        let saved = Saved {
            version: Some("0.1.0".into()),
            pg_port: Some(5555),
            web_port: Some(4000),
            hub_pid: Some(1),
            web_pid: None,
            failed_update: Some("0.2.0".into()),
            committed: Some(tmp.join("backups").join("hub-x.dump")),
            share: Some("https://gomfeed.tail1234.ts.net".into()),
            tunnel_pid: Some(2),
            install_on_quit: Some("0.3.0".into()),
        };
        saved.save(&paths);
        assert_eq!(Saved::load(&paths), saved);
        std::fs::write(paths.state(), b"nope").unwrap();
        assert_eq!(Saved::load(&paths), Saved::default());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_port_in_use_is_not_free() {
        let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = held.local_addr().unwrap().port();
        assert!(!port_free(port));
        drop(held);
        assert!(port_free(pick_port().unwrap()));
    }

    #[cfg(unix)]
    #[test]
    fn run_logged_writes_output_to_the_file_and_honours_the_deadline() {
        let tmp = test_dir("run-logged");
        let log = tmp.join("x.log");
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "echo out; echo err >&2; exit 4"]);
        assert_eq!(
            run_logged(cmd, None, &log, Duration::from_secs(10)).unwrap(),
            Some(4)
        );
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "out\nerr\n");
        // A child that leaves a grandchild holding the output does not hold up the call.
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 30 & exit 0"]);
        let started = Instant::now();
        assert_eq!(
            run_logged(cmd, None, &log, Duration::from_secs(10)).unwrap(),
            Some(0)
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 30"]);
        assert_eq!(
            run_logged(cmd, None, &log, Duration::from_millis(300)).unwrap(),
            None
        );
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn reports_ports_and_restarts_only_while_running() {
        let tmp = test_dir("usage");
        let sup = Supervisor::new(Paths::new(&tmp), false).unwrap();
        assert_eq!(sup.usage(), None);
        assert_eq!(sup.uptime(), None);
        let err = sup.restart_part(Part::Web).unwrap_err();
        assert_eq!(err.code, "NOT_RUNNING");
        sup.pretend_running(4321);
        let usage = sup.usage().unwrap();
        assert_eq!(usage.web_port, 4321);
        // Nothing was started, so there is no process to measure.
        assert!(usage.memory.is_empty());
        sup.stop();
        assert_eq!(sup.usage(), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn offers_a_local_network_address_only_when_access_is_on() {
        let tmp = test_dir("lan");
        let sup = Supervisor::new(Paths::new(&tmp), false).unwrap();
        sup.pretend_running(4321);
        assert!(!sup.lan_access());
        assert_eq!(sup.lan_url(), None);
        assert!(sup.set_lan_access(true));
        assert!(!sup.set_lan_access(true));
        // Offline machines have no such address; when there is one it is the web app's port.
        if let Some(url) = sup.lan_url() {
            assert!(
                url.starts_with("http://") && url.ends_with(":4321"),
                "{url}"
            );
            assert!(!url.contains("127.0.0.1"));
        }
        assert!(sup.set_lan_access(false));
        assert_eq!(sup.lan_url(), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
