//! Sharing the server on the internet through Tailscale Funnel. The app's own tunnel, `gomfeed-tunnel`,
//! ships next to the app's binary. It joins the person's tailnet as a computer of its own and passes
//! what reaches its public address to the web app on this computer. This module starts it, reads the
//! events it prints, stops it, and checks once a minute that it still serves. While sharing is on, the
//! public address is the hub's origin, so sign-in cookies and the links in emails name it.
//!
//! The public address lives as long as the tunnel's process. That process runs only while sharing is
//! on (or being turned on) and the server runs, and it stops with either. Its tailnet sign-in stays in
//! `<data>/tunnel` until the person signs out.
use super::{Paths, ServerError, Supervisor, base_env, log, run_captured};
use crate::process::{self, Job};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

/// The tailnet's list of computers, where a new one is approved and a key renewed.
pub const MACHINES: &str = "https://login.tailscale.com/admin/machines";
/// Pages the tunnel gives for a person to open: a sign-in, the tailnet admin's approval.
const LINK_PREFIX: &str = "https://login.tailscale.com/";
/// How long the person has to sign in or approve once sharing is being turned on.
pub(super) const APPROVE_WITHIN: Duration = Duration::from_secs(15 * 60);
/// How long a check waits for a tunnel it just started to say where it stands.
const SETTLE_WITHIN: Duration = Duration::from_secs(20);
/// How long a sign-out may take; the tunnel's own limit is 30 seconds.
const LOGOUT_WITHIN: Duration = Duration::from_secs(45);
/// How long the tunnel has to end on its own once its input closes.
const STOP_GRACE: Duration = Duration::from_secs(5);
/// From this many days before the tunnel's Tailscale key expires, the window warns.
const KEY_WARN_DAYS: i64 = 14;
/// Checks in a row that found the tunnel not connected before sharing shows as broken (a check runs
/// once a minute).
const LOST_AFTER: u32 = 2;
/// The tunnel's program name, without the platform's suffix.
const TUNNEL: &str = "gomfeed-tunnel";
/// The file in the tunnel's folder that holds its tailnet sign-in.
const STATE_FILE: &str = "tailscaled.state";
/// The key in the tunnel's state file that only a finished sign-in writes.
const SIGNED_IN_KEY: &str = "_current-profile";

/// Where sharing stands, for the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShareStep {
    /// Not shared: the server answers on this computer only.
    #[default]
    Off,
    /// The tunnel is not signed in to Tailscale; `link` is its sign-in page once known.
    Login,
    /// The tailnet has not approved the tunnel's computer yet; `link` is the tailnet's computers.
    Connect,
    /// Waiting for the tailnet's admin to allow Funnel at `link`.
    Approve,
    /// Checking or changing something; no step for the person.
    Working,
    /// The public address serves Gomfeed.
    On,
    /// Sharing is on but the public address stopped working; `error` says why. Retried each minute.
    Lost,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub step: ShareStep,
    /// The public address while sharing is on.
    pub url: Option<String>,
    /// The page the step needs opened: Tailscale's sign-in, the approval, the tailnet's computers.
    pub link: Option<String>,
    /// Days until the tunnel's Tailscale key expires, once few are left; sharing stops then.
    pub key_days: Option<i64>,
    /// The tunnel's computer while sharing is on, as its last `serving` event named it.
    pub node: Option<Tailnet>,
    pub error: Option<ServerError>,
}

/// The tunnel's computer as the window shows it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tailnet {
    /// Its name on the tailnet: the first part of the public address's host.
    pub machine: String,
    /// The Tailscale account it is signed in to. A tunnel from before the account was sent has none.
    pub account: Option<String>,
    /// When its key expires (RFC 3339), unless it never does.
    pub key_expiry: Option<String>,
}

impl Share {
    /// What the window shows from whether sharing is on alone: off, or being checked until the next
    /// check says whether the public address works.
    pub fn from_intent(origin: Option<String>) -> Self {
        Self {
            step: if origin.is_some() {
                ShareStep::Working
            } else {
                ShareStep::Off
            },
            url: origin,
            ..Self::default()
        }
    }
}

/// The tunnel's computer on the tailnet, as its `serving` event names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    /// Its name on the tailnet: the public address's host.
    pub host: String,
    /// When its key expires (RFC 3339), unless it never does.
    pub key_expiry: Option<String>,
    /// The login name of the Tailscale account it is signed in to, when the tunnel sends it.
    pub user: Option<String>,
}

impl Node {
    /// What the window shows of it.
    pub fn tailnet(&self) -> Tailnet {
        Tailnet {
            machine: self.host.split('.').next().unwrap_or_default().to_string(),
            account: self.user.clone(),
            key_expiry: self.key_expiry.clone(),
        }
    }

    /// Days left before the key expires, once `KEY_WARN_DAYS` or fewer (0 or less: expired).
    pub fn key_days(&self, now: SystemTime) -> Option<i64> {
        let expiry = days_since_epoch(self.key_expiry.as_deref()?)?;
        let today = now.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_secs() as i64 / 86_400;
        Some(expiry - today).filter(|d| *d <= KEY_WARN_DAYS)
    }

    fn origin(&self) -> String {
        format!("https://{}", self.host)
    }
}

/// Days since 1970-01-01 of the date an RFC 3339 time starts with.
fn days_since_epoch(rfc3339: &str) -> Option<i64> {
    let date = rfc3339.get(..10)?;
    let mut parts = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// One line the tunnel prints. Fields an event does not carry are empty.
#[derive(Deserialize)]
struct Event {
    event: String,
    #[serde(default)]
    state: String,
    #[serde(default, rename = "authUrl")]
    auth_url: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    host: String,
    #[serde(default, rename = "keyExpiry")]
    key_expiry: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    message: String,
}

/// What a tunnel has said so far. Each tunnel has its own, so nothing an earlier one printed reaches
/// the next.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Heard {
    /// Its node's state: `NeedsLogin`, `NeedsMachineAuth`, `Starting`, `Running`...
    state: String,
    /// The sign-in page, while it needs a login.
    auth_url: Option<String>,
    /// The page where the tailnet's admin turns Funnel on, while that is waited for.
    enable: Option<String>,
    /// The node the public address is served from, while it is.
    serving: Option<Node>,
    /// Why it stopped for good: its code and words.
    error: Option<(String, String)>,
    /// Its output ended: it exited or is about to.
    ended: bool,
}

/// Where sharing stands from what a tunnel said.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Seen {
    /// The person has a step to take, or the tunnel is getting there (`Working`): the step and its page.
    Waiting(ShareStep, Option<String>),
    Serving(Node),
    Failed(ServerError),
}

impl Heard {
    /// Takes in one line of the tunnel's output. A line that is no event is skipped, as are events
    /// this app does not know.
    fn hear(&mut self, line: &str) {
        let Ok(ev) = serde_json::from_str::<Event>(line) else {
            return;
        };
        let some = |s: String| Some(s).filter(|s| !s.is_empty());
        match ev.event.as_str() {
            "state" => {
                if ev.state != "Running" {
                    self.serving = None;
                    self.enable = None;
                }
                self.state = ev.state;
                self.auth_url = some(ev.auth_url);
            }
            "enable" => self.enable = some(ev.url),
            "serving" => {
                self.enable = None;
                self.serving = Some(Node {
                    host: ev.host,
                    key_expiry: some(ev.key_expiry),
                    user: some(ev.user),
                });
            }
            "error" => self.error = Some((ev.code, ev.message)),
            _ => {}
        }
    }

    fn seen(&self) -> Seen {
        if let Some((code, message)) = &self.error {
            let code = match code.as_str() {
                "SHARE_NOT_ALLOWED" => "SHARE_NOT_ALLOWED",
                _ => "TAILSCALE",
            };
            return Seen::Failed(ServerError::new(code, message));
        }
        if self.ended {
            return Seen::Failed(ServerError::new(
                "TAILSCALE",
                "the tunnel ended; tunnel.log says why",
            ));
        }
        let links = [&self.auth_url, &self.enable];
        if links
            .into_iter()
            .flatten()
            .any(|l| !l.starts_with(LINK_PREFIX))
        {
            return Seen::Failed(ServerError::new(
                "TAILSCALE",
                "the tunnel gave a page that is not on login.tailscale.com",
            ));
        }
        if let Some(node) = &self.serving {
            return Seen::Serving(node.clone());
        }
        match self.state.as_str() {
            "NeedsLogin" => Seen::Waiting(ShareStep::Login, self.auth_url.clone()),
            "NeedsMachineAuth" => Seen::Waiting(ShareStep::Connect, Some(MACHINES.into())),
            "Running" if self.enable.is_some() => {
                Seen::Waiting(ShareStep::Approve, self.enable.clone())
            }
            _ => Seen::Waiting(ShareStep::Working, None),
        }
    }
}

/// The tunnel's program: next to the app's own binary, where the app's bundle puts it.
pub fn tunnel_exe() -> PathBuf {
    let dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_default();
    dir.join(format!("{TUNNEL}{}", std::env::consts::EXE_SUFFIX))
}

/// A command of the tunnel on the node kept in `paths`. It inherits only the variables every child
/// does: none of the hub's secrets.
fn tunnel_command(exe: &Path, what: &str, paths: &Paths) -> Command {
    let mut cmd = process::command(exe);
    cmd.arg(what)
        .arg("--dir")
        .arg(paths.tunnel())
        .env_clear()
        .envs(base_env(None))
        // Tailscale's logging service gets nothing from this app.
        .env("TS_NO_LOGS_NO_SUPPORT", "true");
    cmd
}

/// A running tunnel.
pub(super) struct Tunnel {
    child: Child,
    /// Its input: closing it tells the tunnel to stop.
    stdin: Option<ChildStdin>,
    heard: Arc<Mutex<Heard>>,
}

impl Tunnel {
    /// Starts the tunnel to the web app on `web_port`, inside `job`, so it ends with the app. Its
    /// events are read by a thread of their own; what it logs goes to `tunnel.log`.
    fn spawn(exe: &Path, paths: &Paths, web_port: u16, job: &Job) -> Result<Self, ServerError> {
        let broken = |why: String| ServerError::new("SHARE_BROKEN", &why);
        if !exe.is_file() {
            return Err(broken(format!(
                "{} is missing; install Gomfeed again",
                exe.display()
            )));
        }
        let mut cmd = tunnel_command(exe, "serve", paths);
        cmd.arg("--target")
            .arg(format!("127.0.0.1:{web_port}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = job
            .spawn(&mut cmd)
            .map_err(|e| broken(format!("{} did not start: {e}", exe.display())))?;
        if let Some(err) = child.stderr.take() {
            log::pump(err, log::shared(paths.logs().join("tunnel.log")));
        }
        let heard = Arc::new(Mutex::new(Heard::default()));
        let out = child.stdout.take();
        let into = Arc::clone(&heard);
        thread::spawn(move || {
            if let Some(out) = out {
                let mut reader = BufReader::new(out);
                let mut raw = Vec::new();
                loop {
                    raw.clear();
                    match reader.read_until(b'\n', &mut raw) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => into
                            .lock()
                            .unwrap()
                            .hear(String::from_utf8_lossy(&raw).trim()),
                    }
                }
            }
            into.lock().unwrap().ended = true;
        });
        Ok(Self {
            stdin: child.stdin.take(),
            child,
            heard,
        })
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Closes its input, which tells it to stop, waits a little, then kills whatever is left.
    pub(super) fn stop(mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + STOP_GRACE;
        while self.alive() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        if self.alive() {
            process::kill_tree(self.child.id());
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

/// Whether a failure needs the person before the tunnel is tried again: a broken install, or a
/// tailnet that does not allow Funnel. Retried only when they turn sharing on again.
fn halts(e: &ServerError) -> bool {
    matches!(e.code.as_str(), "SHARE_BROKEN" | "SHARE_NOT_ALLOWED")
}

/// Marks the turning on of sharing as over when dropped.
pub struct ShareFlight<'a>(&'a Supervisor);

impl Drop for ShareFlight<'_> {
    fn drop(&mut self) {
        self.0.share_busy.store(false, Ordering::SeqCst);
    }
}

impl Supervisor {
    pub fn share(&self) -> Share {
        self.share.lock().unwrap().clone()
    }

    fn set_share(&self, f: impl FnOnce(&mut Share)) {
        f(&mut self.share.lock().unwrap());
    }

    pub(super) fn tunnel_program(&self) -> PathBuf {
        #[cfg(test)]
        if let Some(fake) = self.fake_tunnel.lock().unwrap().clone() {
            return fake;
        }
        tunnel_exe()
    }

    fn approve_within(&self) -> Duration {
        #[cfg(test)]
        return *self.approve_within.lock().unwrap();
        #[cfg(not(test))]
        APPROVE_WITHIN
    }

    /// A turning on of sharing runs.
    pub fn share_pending(&self) -> bool {
        self.share_busy.load(Ordering::SeqCst)
    }

    /// The tunnel keeps a computer of its own in Tailscale, which signing out forgets. tsnet writes
    /// its state file on the first start; the current profile appears in it once a sign-in finished.
    pub fn tunnel_signed_in(&self) -> bool {
        std::fs::read(self.paths.tunnel().join(STATE_FILE))
            .ok()
            .and_then(|raw| serde_json::from_slice::<serde_json::Map<_, _>>(&raw).ok())
            .is_some_and(|state| state.contains_key(SIGNED_IN_KEY))
    }

    /// Whether sharing is on: the public address the hub is told, even while it does not work.
    pub fn public_origin(&self) -> Option<String> {
        super::Saved::load(&self.paths).share
    }

    /// The public address while it works.
    pub fn shared_origin(&self) -> Option<String> {
        let share = self.share();
        share.url.filter(|_| share.step == ShareStep::On)
    }

    /// Where to open Gomfeed while it runs: the public address while it works (the hub's sign-in
    /// cookies are made for it), this computer's address otherwise.
    pub fn open_address(&self) -> Option<String> {
        let local = self.status().url?;
        Some(self.shared_origin().unwrap_or(local))
    }

    /// One turning on of sharing at a time, until the guard drops: a second gets BUSY.
    pub fn begin_share(&self) -> Result<ShareFlight<'_>, ServerError> {
        if self.share_busy.swap(true, Ordering::SeqCst) {
            return Err(ServerError::new(
                "BUSY",
                "sharing is already being turned on",
            ));
        }
        self.share_cancel.store(false, Ordering::SeqCst);
        Ok(ShareFlight(self))
    }

    /// Sharing was turned off since the turning on began.
    pub fn share_cancelled(&self) -> bool {
        self.share_cancel.load(Ordering::SeqCst)
    }

    fn check_cancelled(&self) -> Result<(), ServerError> {
        if self.share_cancelled() {
            return Err(ServerError::new("CANCELLED", "sharing was turned off"));
        }
        Ok(())
    }

    /// Ends a wait for a sign-in or an approval: the turning on sees it within a moment and stops the
    /// tunnel it started.
    pub fn cancel_share(&self) {
        self.share_cancel.store(true, Ordering::SeqCst);
    }

    /// What the running tunnel has said, starting one first when none runs. Done with the running
    /// server held, so there is never more than one. Nothing starts while the server is not running,
    /// while the app quits, or once sharing is neither on nor being turned on.
    fn ensure_tunnel(&self) -> Result<Arc<Mutex<Heard>>, ServerError> {
        let mut guard = self.running.lock().unwrap();
        let run = guard
            .as_mut()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        self.check_quitting()?;
        let wanted = match self.share_pending() {
            true => !self.share_cancelled(),
            false => self.public_origin().is_some(),
        };
        if !wanted {
            return Err(ServerError::new("CANCELLED", "sharing is off"));
        }
        if let Some(tunnel) = run.tunnel.as_mut() {
            if tunnel.alive() {
                return Ok(Arc::clone(&tunnel.heard));
            }
            if let Some(ended) = run.tunnel.take() {
                ended.stop();
            }
        }
        let tunnel = Tunnel::spawn(&self.tunnel_program(), &self.paths, run.web_port, &self.job)?;
        let heard = Arc::clone(&tunnel.heard);
        let pid = tunnel.pid();
        run.tunnel = Some(tunnel);
        self.edit_saved(|s| s.tunnel_pid = Some(pid));
        self.note("the tunnel started");
        Ok(heard)
    }

    /// What the tunnel has said, while one runs.
    fn live_tunnel(&self) -> Option<Arc<Mutex<Heard>>> {
        let mut guard = self.running.lock().unwrap();
        let tunnel = guard.as_mut()?.tunnel.as_mut()?;
        tunnel.alive().then(|| Arc::clone(&tunnel.heard))
    }

    /// Stops the tunnel and waits for it to end. The public address goes down with it.
    pub(super) fn stop_tunnel(&self) {
        let tunnel = self
            .running
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|run| run.tunnel.take());
        if let Some(tunnel) = tunnel {
            let pid = tunnel.pid();
            tunnel.stop();
            self.edit_saved(|s| {
                if s.tunnel_pid == Some(pid) {
                    s.tunnel_pid = None;
                }
            });
            self.note("the tunnel stopped");
        }
    }

    /// Shows a step of a turning on, unless it was cancelled.
    fn show_step(&self, step: ShareStep, link: Option<&str>) {
        if self.share_cancelled() {
            return;
        }
        self.set_share(|s| {
            s.step = step;
            s.link = link.map(str::to_string);
            s.error = None;
        });
    }

    /// Notes why sharing did not turn on, stops the tunnel, and shows it: lost while sharing stays on,
    /// off otherwise.
    pub fn share_failed(&self, e: &ServerError) {
        self.note(&format!("sharing did not turn on: {e}"));
        self.stop_tunnel();
        let on = self.public_origin();
        self.set_share(|s| {
            s.step = if on.is_some() {
                ShareStep::Lost
            } else {
                ShareStep::Off
            };
            s.url = on;
            s.link = None;
            s.error = Some(e.clone());
        });
    }

    /// Takes sharing as far as it goes: starts the tunnel (or uses the one running) and waits until it
    /// serves, showing each step the person takes and sending each new page to `open`: Tailscale's
    /// sign-in, the tailnet admin's approval. Returns the public origin once it serves, None after
    /// `cancel_share`. Every way out but serving stops the tunnel. Runs inside `begin_share`.
    pub fn prepare_share(&self, open: &dyn Fn(&str)) -> Result<Option<String>, ServerError> {
        // Turning sharing on is how the person retries after a failure that waits for them.
        self.share_halted.store(false, Ordering::SeqCst);
        self.share_backoff.lock().unwrap().reset();
        let res = self.prepare_share_inner(open);
        if self.share_cancelled() {
            self.abandon_share();
            return Ok(None);
        }
        match res {
            Ok(origin) => Ok(Some(origin)),
            Err(e) => {
                if halts(&e) {
                    self.share_halted.store(true, Ordering::SeqCst);
                }
                self.share_failed(&e);
                Err(e)
            }
        }
    }

    fn prepare_share_inner(&self, open: &dyn Fn(&str)) -> Result<String, ServerError> {
        self.show_step(ShareStep::Working, None);
        let heard = self.ensure_tunnel()?;
        let until = Instant::now() + self.approve_within();
        let mut opened: Option<String> = None;
        loop {
            self.check_cancelled()?;
            let seen = heard.lock().unwrap().seen();
            match seen {
                Seen::Serving(node) => {
                    self.set_share(|s| {
                        s.key_days = node.key_days(SystemTime::now());
                        s.node = Some(node.tailnet());
                    });
                    return Ok(node.origin());
                }
                Seen::Failed(e) => return Err(e),
                Seen::Waiting(step, link) => {
                    self.show_step(step, link.as_deref());
                    // The tailnet's computers are for its admin: shown, not opened.
                    if step != ShareStep::Connect
                        && let Some(link) = link
                        && opened.as_ref() != Some(&link)
                    {
                        open(&link);
                        opened = Some(link);
                    }
                }
            }
            if Instant::now() >= until {
                return Err(ServerError::new(
                    "SHARE_TIMEOUT",
                    &format!(
                        "the step in Tailscale was not finished in {} minutes",
                        self.approve_within().as_secs() / 60
                    ),
                ));
            }
            thread::sleep(Duration::from_millis(200));
        }
    }

    /// After a cancel: stops the tunnel, and shows sharing as it stands without the turning on.
    pub fn abandon_share(&self) {
        self.stop_tunnel();
        let origin = self.public_origin();
        self.set_share(|s| *s = Share::from_intent(origin));
    }

    /// Before the first start, when the person chose that sharing does not turn on again by itself:
    /// it begins off. The Tailscale sign-in stays, so turning it on takes one click.
    pub fn start_unshared(&self) {
        if self.edit_saved(|s| s.share.take().is_some()) {
            self.set_share(|s| *s = Share::default());
            self.note("sharing starts off, as chosen");
        }
    }

    /// Turns sharing off: the tunnel stops, which takes the public address down, and the hub gets this
    /// computer's address back.
    pub fn unshare(&self) -> Result<(), ServerError> {
        self.use_share(None)
    }

    /// Makes `origin` the hub's and restarts the hub when it changed; None stops the tunnel and goes
    /// back to this computer's address. Everyone signs in again after a change: the cookies were made
    /// for the other address.
    pub fn use_share(&self, origin: Option<String>) -> Result<(), ServerError> {
        let changed = self.edit_saved(|s| {
            let changed = s.share != origin;
            s.share = origin.clone();
            changed
        });
        // After the intent is gone, so a check cannot start it again.
        if origin.is_none() {
            self.stop_tunnel();
        }
        self.share_misses.store(0, Ordering::SeqCst);
        self.set_share(|s| {
            *s = Share {
                step: if origin.is_some() {
                    ShareStep::On
                } else {
                    ShareStep::Off
                },
                url: origin.clone(),
                key_days: s.key_days.filter(|_| origin.is_some()),
                node: s.node.clone().filter(|_| origin.is_some()),
                ..Share::default()
            }
        });
        if changed && self.web_port().is_some() {
            self.note(&match &origin {
                Some(o) => format!("sharing on at {o}: restarting the hub"),
                None => "sharing off: restarting the hub".into(),
            });
            self.restart_hub()?;
        }
        Ok(())
    }

    /// Signs the tunnel out of Tailscale and forgets its computer: sharing goes off, and the next
    /// turning on signs in again, to whichever account the person picks.
    pub fn sign_out(&self) -> Result<(), ServerError> {
        let _flight = self.begin_sign_out()?;
        self.stop_tunnel();
        if self.tunnel_signed_in() {
            self.log_out_tunnel();
        }
        match std::fs::remove_dir_all(self.paths.tunnel()) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(ServerError::io("forget the tunnel's sign-in", e));
            }
            _ => {}
        }
        self.share_halted.store(false, Ordering::SeqCst);
        self.share_backoff.lock().unwrap().reset();
        self.note("signed out of Tailscale");
        self.use_share(None)
    }

    /// Holds off every turning on and every check's start of a tunnel while the node folder goes:
    /// a check that already passed its pending test sees the cancel and starts nothing.
    fn begin_sign_out(&self) -> Result<ShareFlight<'_>, ServerError> {
        let flight = self.begin_share()?;
        self.cancel_share();
        Ok(flight)
    }

    /// Tells Tailscale the tunnel's computer signs out, so it leaves the tailnet's list. A failure
    /// (no network) is noted and passed over: the sign-in is forgotten on this computer either way.
    pub(super) fn log_out_tunnel(&self) {
        let exe = self.tunnel_program();
        if !exe.is_file() {
            return;
        }
        let cmd = tunnel_command(&exe, "logout", &self.paths);
        match run_captured(cmd, &self.job, LOGOUT_WITHIN) {
            Ok(Some(out)) if out.code == Some(0) => {}
            Ok(Some(out)) => {
                let mut log = super::log::RotatingLog::open(self.paths.logs().join("tunnel.log"));
                out.stderr.lines().for_each(|line| log.line(line));
                self.note(&format!(
                    "the tunnel did not sign out of Tailscale (exit code {:?}); tunnel.log says why",
                    out.code
                ));
            }
            Ok(None) => self.note("the tunnel did not sign out of Tailscale in time"),
            Err(e) => self.note(&format!("the tunnel's sign-out did not start: {e}")),
        }
    }

    /// After a start and once a minute. While sharing is on, the tunnel runs and serves this run's web
    /// app: one that ended starts again, with backoff. One that waits for a sign-in or an approval is
    /// left waiting, and sharing shows as lost with the page to open. While sharing is off, no tunnel
    /// runs. Leaves a turning on alone.
    pub fn keep_share(&self) {
        if self.share_pending() {
            return;
        }
        let Some(origin) = self.public_origin() else {
            self.stop_tunnel();
            return;
        };
        if self.web_port().is_none() || self.share_halted.load(Ordering::SeqCst) {
            return;
        }
        let heard = match self.live_tunnel() {
            Some(heard) => heard,
            None => {
                if !self
                    .share_backoff
                    .lock()
                    .unwrap()
                    .try_restart(Instant::now())
                {
                    return self.share_missed(
                        origin,
                        ServerError::new("SHARE_LOST", "the tunnel stopped; it starts again soon"),
                    );
                }
                match self.ensure_tunnel() {
                    Ok(heard) => heard,
                    Err(e) if e.code == "CANCELLED" || e.code == "NOT_RUNNING" => return,
                    Err(e) => return self.share_broke(origin, e),
                }
            }
        };
        // A tunnel that just started takes a few seconds to say where it stands.
        let until = Instant::now() + SETTLE_WITHIN;
        let seen = loop {
            let seen = heard.lock().unwrap().seen();
            let settled = seen != Seen::Waiting(ShareStep::Working, None);
            if settled || Instant::now() >= until || self.share_pending() || self.quitting() {
                break seen;
            }
            thread::sleep(Duration::from_millis(200));
        };
        if self.share_pending() {
            return;
        }
        match seen {
            Seen::Serving(node) if node.origin() == origin => {
                self.share_misses.store(0, Ordering::SeqCst);
                self.share_backoff.lock().unwrap().healthy(Instant::now());
                let key_days = node.key_days(SystemTime::now());
                self.set_share(|s| {
                    *s = Share {
                        step: ShareStep::On,
                        url: Some(origin),
                        key_days,
                        node: Some(node.tailnet()),
                        ..Share::default()
                    }
                });
            }
            Seen::Serving(node) => self.share_lost(
                origin,
                None,
                ServerError::new(
                    "SHARE_LOST",
                    &format!("the tunnel's Tailscale name is now {}", node.host),
                ),
            ),
            Seen::Waiting(ShareStep::Working, _) => self.share_missed(
                origin,
                ServerError::new("SHARE_LOST", "the tunnel is not connected to Tailscale"),
            ),
            Seen::Waiting(step, link) => self.share_lost(
                origin,
                link,
                ServerError::new(
                    "SHARE_LOST",
                    &format!("the tunnel waits for the person ({step:?})"),
                ),
            ),
            Seen::Failed(e) => self.share_broke(origin, e),
        }
    }

    /// A check found the tunnel failed: it stops, and starts again at a later check unless the failure
    /// waits for the person.
    fn share_broke(&self, origin: String, e: ServerError) {
        if halts(&e) {
            self.share_halted.store(true, Ordering::SeqCst);
        }
        self.stop_tunnel();
        self.share_lost(origin, None, e);
    }

    /// A check found the public address not working; it shows as lost after a few in a row.
    fn share_missed(&self, origin: String, e: ServerError) {
        let misses = self.share_misses.fetch_add(1, Ordering::SeqCst) + 1;
        if misses >= LOST_AFTER {
            self.share_lost(origin, None, e);
        } else {
            self.note(&format!("the public address does not work: {e}"));
        }
    }

    /// Shows sharing as lost, with the page that brings it back when there is one. The page is kept
    /// for the window's button, never opened from here.
    fn share_lost(&self, origin: String, link: Option<String>, e: ServerError) {
        self.note(&format!("the public address does not work: {e}"));
        self.set_share(|s| {
            s.step = ShareStep::Lost;
            s.url = Some(origin);
            s.link = link;
            s.error = Some(e);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warns_of_a_key_that_expires_soon() {
        let at = |date: &str| {
            SystemTime::UNIX_EPOCH
                + Duration::from_secs(days_since_epoch(date).unwrap() as u64 * 86_400 + 3_600)
        };
        let node = Node {
            host: "gomfeed.tail1.ts.net".into(),
            key_expiry: Some("2027-03-31T10:23:38Z".into()),
            user: None,
        };
        assert_eq!(node.key_days(at("2026-12-09")), None);
        assert_eq!(node.key_days(at("2027-03-21")), Some(10));
        assert_eq!(node.key_days(at("2027-04-02")), Some(-2));
        assert_eq!(days_since_epoch("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(days_since_epoch("2000-03-01"), Some(11_017));
        assert_eq!(
            days_since_epoch("0001-01-01T00:00:00Z").map(|d| d < 0),
            Some(true)
        );
        assert_eq!(days_since_epoch("2027-13-01"), None);
        let never = Node {
            key_expiry: None,
            ..node
        };
        assert_eq!(never.key_days(at("2027-04-02")), None);
    }

    #[test]
    fn names_the_account_when_the_tunnel_sends_it_and_none_from_an_older_tunnel() {
        let with = r#"{"event":"serving","host":"gomfeed.tail1.ts.net","keyExpiry":"2027-06-01T00:00:00Z","user":"someone@example.com"}"#;
        let Seen::Serving(node) = heard(&[RUNNING, with]).seen() else {
            panic!("not serving");
        };
        assert_eq!(
            node.tailnet(),
            Tailnet {
                machine: "gomfeed".into(),
                account: Some("someone@example.com".into()),
                key_expiry: Some("2027-06-01T00:00:00Z".into()),
            }
        );
        let Seen::Serving(old) = heard(&[RUNNING, SERVING]).seen() else {
            panic!("not serving");
        };
        assert_eq!(old.tailnet().account, None);
        assert_eq!(old.tailnet().machine, "gomfeed");
    }

    fn heard(lines: &[&str]) -> Heard {
        let mut h = Heard::default();
        for line in lines {
            h.hear(line);
        }
        h
    }

    const LOGIN: &str =
        r#"{"event":"state","state":"NeedsLogin","authUrl":"https://login.tailscale.com/a/abc"}"#;
    const RUNNING: &str = r#"{"event":"state","state":"Running"}"#;
    const SERVING: &str =
        r#"{"event":"serving","host":"gomfeed.tail1.ts.net","keyExpiry":"2027-06-01T00:00:00Z"}"#;

    #[test]
    fn reads_where_the_tunnel_stands_from_its_events() {
        assert_eq!(heard(&[]).seen(), Seen::Waiting(ShareStep::Working, None));
        assert_eq!(
            heard(&[r#"{"event":"hello","protocol":1}"#, LOGIN]).seen(),
            Seen::Waiting(
                ShareStep::Login,
                Some("https://login.tailscale.com/a/abc".into())
            )
        );
        assert_eq!(
            heard(&[r#"{"event":"state","state":"NeedsMachineAuth"}"#]).seen(),
            Seen::Waiting(ShareStep::Connect, Some(MACHINES.into()))
        );
        let enable = r#"{"event":"enable","url":"https://login.tailscale.com/f/funnel?node=n1"}"#;
        assert_eq!(
            heard(&[RUNNING, enable]).seen(),
            Seen::Waiting(
                ShareStep::Approve,
                Some("https://login.tailscale.com/f/funnel?node=n1".into())
            )
        );
        let serving = Seen::Serving(Node {
            host: "gomfeed.tail1.ts.net".into(),
            key_expiry: Some("2027-06-01T00:00:00Z".into()),
            user: None,
        });
        assert_eq!(heard(&[RUNNING, enable, SERVING]).seen(), serving);
        // A key that expired: the node needs a login again, and no longer serves.
        assert_eq!(
            heard(&[RUNNING, SERVING, LOGIN]).seen(),
            Seen::Waiting(
                ShareStep::Login,
                Some("https://login.tailscale.com/a/abc".into())
            )
        );
        // Lines that are no event, and events this app does not know, change nothing.
        assert_eq!(
            heard(&[
                RUNNING,
                SERVING,
                "not json",
                "",
                "{\"event\":\"later\"}",
                "\u{fffd}"
            ])
            .seen(),
            serving
        );
    }

    #[test]
    fn a_failure_or_an_end_of_the_tunnel_is_a_failure() {
        let not_allowed =
            r#"{"event":"error","code":"SHARE_NOT_ALLOWED","message":"Funnel is not allowed"}"#;
        let Seen::Failed(e) = heard(&[RUNNING, not_allowed]).seen() else {
            panic!("not a failure");
        };
        assert_eq!(e.code, "SHARE_NOT_ALLOWED");
        assert!(halts(&e));
        let failed = r#"{"event":"error","code":"TUNNEL_FAILED","message":"listen: denied"}"#;
        let Seen::Failed(e) = heard(&[failed]).seen() else {
            panic!("not a failure");
        };
        assert_eq!(e.code, "TAILSCALE");
        assert!(!halts(&e));
        let mut ended = heard(&[RUNNING, SERVING]);
        ended.ended = true;
        assert!(matches!(ended.seen(), Seen::Failed(e) if e.code == "TAILSCALE"));
    }

    #[test]
    fn a_page_outside_tailscale_is_refused() {
        for line in [
            r#"{"event":"state","state":"NeedsLogin","authUrl":"https://evil.example/a/abc"}"#,
            r#"{"event":"state","state":"NeedsLogin","authUrl":"https://login.tailscale.com.evil.example/a"}"#,
        ] {
            assert!(
                matches!(heard(&[line]).seen(), Seen::Failed(e) if e.code == "TAILSCALE"),
                "{line}"
            );
        }
        let enable = r#"{"event":"enable","url":"http://login.tailscale.com/f/funnel"}"#;
        assert!(matches!(heard(&[RUNNING, enable]).seen(), Seen::Failed(_)));
    }

    #[test]
    fn one_turning_on_at_a_time_and_a_cancel_is_seen() {
        let dir = super::super::test_dir("share-flight");
        let sup = Supervisor::new(super::super::Paths::new(&dir), false).unwrap();
        let flight = sup.begin_share().unwrap();
        assert!(sup.share_pending());
        assert_eq!(sup.begin_share().err().map(|e| e.code), Some("BUSY".into()));
        sup.cancel_share();
        assert!(sup.check_cancelled().is_err());
        drop(flight);
        assert!(!sup.share_pending());
        let _again = sup.begin_share().unwrap();
        assert!(
            !sup.share_cancelled(),
            "a new turning on starts uncancelled"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sharing_from_an_earlier_run_shows_as_checked_and_only_a_working_address_is_opened() {
        let dir = super::super::test_dir("share-seed");
        let paths = super::super::Paths::new(&dir);
        let mut saved = super::super::Saved::load(&paths);
        saved.share = Some("https://mini.ts.net".into());
        saved.save(&paths);
        let sup = Supervisor::new(paths, false).unwrap();
        let share = sup.share();
        assert_eq!(share.step, ShareStep::Working);
        assert_eq!(share.url.as_deref(), Some("https://mini.ts.net"));
        assert_eq!(sup.shared_origin(), None);
        sup.set_share(|s| s.step = ShareStep::On);
        assert_eq!(sup.shared_origin().as_deref(), Some("https://mini.ts.net"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sharing_chosen_not_to_turn_on_again_starts_off_and_keeps_the_sign_in() {
        let dir = super::super::test_dir("share-unshared");
        let paths = super::super::Paths::new(&dir);
        let mut saved = super::super::Saved::load(&paths);
        saved.share = Some("https://mini.ts.net".into());
        saved.save(&paths);
        std::fs::create_dir_all(paths.tunnel()).unwrap();
        std::fs::write(paths.tunnel().join(STATE_FILE), b"{}").unwrap();
        let sup = Supervisor::new(paths.clone(), false).unwrap();
        sup.start_unshared();
        assert_eq!(sup.share().step, ShareStep::Off);
        assert_eq!(sup.public_origin(), None);
        assert!(paths.tunnel().join(STATE_FILE).is_file());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    mod with_a_fake_tunnel {
        use super::super::super::{Paths, Saved, test_dir};
        use super::*;
        use std::sync::atomic::AtomicBool;

        const ORIGIN: &str = "https://gomfeed.tail1.ts.net";

        /// A stand-in for the tunnel: logs each call to `calls`, runs the events the test wrote to
        /// `scenario` (a piece of shell), then waits for its input to close, as the real one does.
        struct Fake {
            dir: PathBuf,
            sup: Supervisor,
        }

        impl Fake {
            fn new(name: &str, scenario: &str) -> Self {
                use std::os::unix::fs::PermissionsExt;
                let dir = test_dir(name);
                let exe = dir.join("gomfeed-tunnel");
                let script = format!(
                    r#"#!/bin/sh
echo "$*" >> "{dir}/calls"
case "$1" in
  logout) [ -f "{dir}/logout-fails" ] && {{ echo "logout: no network" >&2; exit 1; }}; exit 0 ;;
  serve) ;;
  *) exit 2 ;;
esac
. "{dir}/scenario"
cat > /dev/null
"#,
                    dir = dir.display()
                );
                std::fs::write(&exe, script).unwrap();
                std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
                std::fs::write(dir.join("scenario"), scenario).unwrap();
                let paths = Paths::new(dir.join("data"));
                paths.prepare().unwrap();
                let sup = Supervisor::new(paths, false).unwrap();
                *sup.fake_tunnel.lock().unwrap() = Some(exe);
                Self { dir, sup }
            }

            /// The server as if it ran, with nothing behind its web app's port.
            fn running(self) -> Self {
                self.sup.pretend_running(4100);
                self
            }

            fn sharing(self) -> Self {
                self.sup.edit_saved(|s| s.share = Some(ORIGIN.into()));
                self
            }

            fn calls(&self) -> String {
                std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default()
            }

            fn serves(&self) -> usize {
                self.calls()
                    .lines()
                    .filter(|l| l.starts_with("serve "))
                    .count()
            }

            /// Lets a scenario waiting on `wait_for <name>` go on.
            fn go(&self, name: &str) {
                std::fs::write(self.dir.join(name), "").unwrap();
            }

            fn tunnel_pid(&self) -> Option<u32> {
                Saved::load(&self.sup.paths).tunnel_pid
            }

            fn prepare(&self) -> (Result<Option<String>, ServerError>, Vec<String>) {
                let opened = Mutex::new(Vec::new());
                let _flight = self.sup.begin_share().unwrap();
                let res = self
                    .sup
                    .prepare_share(&|l| opened.lock().unwrap().push(l.to_string()));
                (res, opened.into_inner().unwrap())
            }
        }

        impl Drop for Fake {
            fn drop(&mut self) {
                self.sup.stop();
                std::fs::remove_dir_all(&self.dir).ok();
            }
        }

        /// A piece of scenario that waits until the test calls `go(name)`.
        fn wait_for(dir_name: &str) -> String {
            format!(r#"while [ ! -e "$(dirname "$0")/{dir_name}" ]; do sleep 0.05; done"#)
        }

        fn echo(line: &str) -> String {
            format!("echo '{line}'")
        }

        fn alive(pid: u32) -> bool {
            unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
        }

        #[test]
        fn signs_in_then_serves_and_opens_the_sign_in_once() {
            let fake = Fake::new(
                "tunnel-login",
                &[
                    echo(r#"{"event":"state","state":"NeedsLogin"}"#),
                    "sleep 0.3".into(),
                    echo(LOGIN),
                    "sleep 0.6".into(),
                    echo(LOGIN),
                    echo(RUNNING),
                    echo(SERVING),
                ]
                .join("\n"),
            )
            .running();
            let (res, opened) = fake.prepare();
            assert_eq!(res.unwrap().as_deref(), Some(ORIGIN));
            assert_eq!(opened, ["https://login.tailscale.com/a/abc"]);
            assert!(fake.calls().contains("serve --dir"), "{}", fake.calls());
            assert!(fake.calls().contains("--target 127.0.0.1:4100"));
            assert!(fake.tunnel_pid().is_some_and(alive));
        }

        #[test]
        fn turns_funnel_on_after_the_approval() {
            let fake = Fake::new(
                "tunnel-approve",
                &[
                    echo(RUNNING),
                    echo(r#"{"event":"enable","url":"https://login.tailscale.com/f/funnel?node=n1"}"#),
                    wait_for("approved"),
                    echo(SERVING),
                ]
                .join("\n"),
            )
            .running();
            let sup = &fake.sup;
            let res = thread::scope(|s| {
                let turning_on = s.spawn(|| fake.prepare());
                let deadline = Instant::now() + Duration::from_secs(10);
                while sup.share().step != ShareStep::Approve && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(50));
                }
                assert_eq!(
                    sup.share().link.as_deref(),
                    Some("https://login.tailscale.com/f/funnel?node=n1")
                );
                fake.go("approved");
                turning_on.join().unwrap()
            });
            assert_eq!(res.0.unwrap().as_deref(), Some(ORIGIN));
            assert_eq!(res.1, ["https://login.tailscale.com/f/funnel?node=n1"]);
        }

        #[test]
        fn a_cancel_while_waiting_stops_the_tunnel() {
            let fake = Fake::new("tunnel-cancel", &echo(LOGIN)).running();
            let sup = &fake.sup;
            let (res, _) = thread::scope(|s| {
                let turning_on = s.spawn(|| fake.prepare());
                let deadline = Instant::now() + Duration::from_secs(10);
                while sup.share().step != ShareStep::Login && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(50));
                }
                let pid = fake.tunnel_pid().unwrap();
                sup.cancel_share();
                let out = turning_on.join().unwrap();
                assert!(!alive(pid), "the tunnel still runs");
                out
            });
            assert_eq!(res.unwrap(), None);
            assert_eq!(fake.tunnel_pid(), None);
            assert_eq!(sup.share().step, ShareStep::Off);
        }

        #[test]
        fn waiting_too_long_stops_the_tunnel() {
            let fake = Fake::new("tunnel-timeout", &echo(LOGIN)).running();
            *fake.sup.approve_within.lock().unwrap() = Duration::from_secs(1);
            // Whether the sign-in was shown before the second ran out depends on how fast the system
            // starts a new script: only the end matters here.
            let (res, _) = fake.prepare();
            assert_eq!(res.unwrap_err().code, "SHARE_TIMEOUT");
            assert_eq!(fake.tunnel_pid(), None);
            assert!(fake.sup.live_tunnel().is_none());
            let share = fake.sup.share();
            assert_eq!(share.step, ShareStep::Off);
            assert_eq!(
                share.error.map(|e| e.code).as_deref(),
                Some("SHARE_TIMEOUT")
            );
        }

        #[test]
        fn a_page_outside_tailscale_is_not_opened() {
            let fake = Fake::new(
                "tunnel-evil",
                &echo(
                    r#"{"event":"state","state":"NeedsLogin","authUrl":"https://evil.example/a"}"#,
                ),
            )
            .running();
            let (res, opened) = fake.prepare();
            assert_eq!(res.unwrap_err().code, "TAILSCALE");
            assert!(opened.is_empty());
            assert_eq!(fake.tunnel_pid(), None);
        }

        #[test]
        fn a_tunnel_that_ended_starts_again_after_a_backoff() {
            let fake = Fake::new("tunnel-again", &[echo(RUNNING), echo(SERVING)].join("\n"))
                .running()
                .sharing();
            let started = Instant::now();
            fake.sup.keep_share();
            assert_eq!(fake.sup.share().step, ShareStep::On);
            let pid = fake.tunnel_pid().unwrap();
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
            let deadline = Instant::now() + Duration::from_secs(5);
            while fake.sup.live_tunnel().is_some() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(50));
            }
            // Within two seconds of the first start, the backoff holds the next one back. A busy
            // machine can take longer than that to get here: then there is nothing to see.
            fake.sup.keep_share();
            if started.elapsed() < Duration::from_millis(1_900) {
                assert_eq!(fake.serves(), 1);
                thread::sleep(Duration::from_millis(2_100));
            }
            fake.sup.keep_share();
            assert_eq!(fake.serves(), 2);
            assert_eq!(fake.sup.share().step, ShareStep::On);
            assert_ne!(fake.tunnel_pid(), Some(pid));
        }

        #[test]
        fn a_tunnel_waiting_for_a_sign_in_is_left_waiting() {
            let fake = Fake::new("tunnel-waits", &echo(LOGIN)).running().sharing();
            fake.sup.keep_share();
            fake.sup.keep_share();
            assert_eq!(fake.serves(), 1, "started once");
            let share = fake.sup.share();
            assert_eq!(share.step, ShareStep::Lost);
            assert_eq!(share.url.as_deref(), Some(ORIGIN));
            assert_eq!(
                share.link.as_deref(),
                Some("https://login.tailscale.com/a/abc")
            );
            assert!(fake.tunnel_pid().is_some_and(alive));
        }

        #[test]
        fn an_expired_key_signs_in_again_and_comes_back_on() {
            let expired = r#"{"event":"serving","host":"gomfeed.tail1.ts.net","keyExpiry":"2020-01-01T00:00:00Z"}"#;
            let fake = Fake::new(
                "tunnel-key",
                &[
                    echo(RUNNING),
                    echo(expired),
                    wait_for("expire"),
                    echo(LOGIN),
                    wait_for("signed-in"),
                    echo(RUNNING),
                    echo(SERVING),
                ]
                .join("\n"),
            )
            .running()
            .sharing();
            fake.sup.keep_share();
            let share = fake.sup.share();
            assert_eq!(share.step, ShareStep::On);
            assert!(share.key_days.is_some_and(|d| d < 0), "{share:?}");
            fake.go("expire");
            let deadline = Instant::now() + Duration::from_secs(10);
            while fake.sup.share().step != ShareStep::Lost && Instant::now() < deadline {
                fake.sup.keep_share();
                thread::sleep(Duration::from_millis(100));
            }
            assert!(fake.sup.share().link.is_some());
            // Turning sharing on again uses the waiting tunnel and opens its sign-in.
            let sup = &fake.sup;
            let (res, opened) = thread::scope(|s| {
                let turning_on = s.spawn(|| fake.prepare());
                thread::sleep(Duration::from_millis(500));
                fake.go("signed-in");
                turning_on.join().unwrap()
            });
            assert_eq!(res.unwrap().as_deref(), Some(ORIGIN));
            assert_eq!(opened, ["https://login.tailscale.com/a/abc"]);
            assert_eq!(fake.serves(), 1);
            sup.keep_share();
            let share = sup.share();
            assert_eq!(share.step, ShareStep::On);
            assert_eq!(share.key_days, None, "the new key is far from expiring");
        }

        #[test]
        fn a_new_name_is_a_lost_share() {
            let fake = Fake::new(
                "tunnel-name",
                &[
                    echo(RUNNING),
                    echo(r#"{"event":"serving","host":"gomfeed-1.tail1.ts.net"}"#),
                ]
                .join("\n"),
            )
            .running()
            .sharing();
            fake.sup.keep_share();
            let share = fake.sup.share();
            assert_eq!(share.step, ShareStep::Lost);
            let error = share.error.unwrap();
            assert_eq!(error.code, "SHARE_LOST");
            assert!(error.message.contains("gomfeed-1.tail1.ts.net"));
        }

        #[test]
        fn stopping_the_server_stops_the_tunnel_and_keeps_sharing_on() {
            let fake = Fake::new("tunnel-stop", &[echo(RUNNING), echo(SERVING)].join("\n"))
                .running()
                .sharing();
            fake.sup.keep_share();
            let pid = fake.tunnel_pid().unwrap();
            fake.sup.stop();
            assert!(!alive(pid));
            let saved = Saved::load(&fake.sup.paths);
            assert_eq!(saved.tunnel_pid, None);
            assert_eq!(saved.share.as_deref(), Some(ORIGIN));
        }

        #[test]
        fn turning_off_stops_the_tunnel() {
            let fake = Fake::new("tunnel-off", &[echo(RUNNING), echo(SERVING)].join("\n"))
                .running()
                .sharing();
            fake.sup.keep_share();
            let pid = fake.tunnel_pid().unwrap();
            // No hub to restart in a test: only what happens before that matters here.
            let _ = fake.sup.unshare();
            assert!(!alive(pid));
            assert_eq!(fake.sup.public_origin(), None);
            assert_eq!(fake.sup.share().step, ShareStep::Off);
            // Off, nothing starts it again.
            fake.sup.keep_share();
            assert_eq!(fake.serves(), 1);
        }

        #[test]
        fn a_missing_tunnel_is_broken_and_not_retried_until_turned_on_again() {
            let fake = Fake::new("tunnel-missing", "").running().sharing();
            *fake.sup.fake_tunnel.lock().unwrap() = Some(fake.dir.join("nowhere"));
            fake.sup.keep_share();
            let share = fake.sup.share();
            assert_eq!(share.step, ShareStep::Lost);
            assert_eq!(share.error.map(|e| e.code).as_deref(), Some("SHARE_BROKEN"));
            assert!(fake.sup.web_port().is_some(), "the server still runs");
            // Halted: a later check leaves it, a new error included.
            fake.sup.set_share(|s| s.error = None);
            fake.sup.keep_share();
            assert!(fake.sup.share().error.is_none());
            let (res, _) = fake.prepare();
            assert_eq!(res.unwrap_err().code, "SHARE_BROKEN");
        }

        const SIGNED_IN_STATE: &str = r#"{"_machinekey":"a","_current-profile":"b"}"#;

        #[test]
        fn no_tunnel_starts_while_signing_out() {
            let fake = Fake::new("tunnel-signout-race", "").running().sharing();
            let flight = fake.sup.begin_sign_out().unwrap();
            // A check that passed its pending test before the sign-out began.
            assert_eq!(fake.sup.ensure_tunnel().unwrap_err().code, "CANCELLED");
            assert_eq!(fake.serves(), 0);
            drop(flight);
        }

        #[test]
        fn a_failed_logout_says_why_in_the_tunnel_log() {
            let fake = Fake::new("tunnel-logout-fails", "").sharing();
            let node = fake.sup.paths.tunnel();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::write(node.join(STATE_FILE), SIGNED_IN_STATE).unwrap();
            std::fs::write(fake.dir.join("logout-fails"), "").unwrap();
            fake.sup.sign_out().unwrap();
            let log = std::fs::read_to_string(fake.sup.paths.logs().join("tunnel.log")).unwrap();
            assert!(log.contains("logout: no network"), "{log}");
            assert!(!node.exists(), "forgotten here either way");
        }

        #[test]
        fn signing_out_logs_the_tunnel_out_and_forgets_its_node() {
            let fake = Fake::new("tunnel-signout", "").sharing();
            let node = fake.sup.paths.tunnel();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::write(node.join(STATE_FILE), r#"{"_machinekey":"a"}"#).unwrap();
            assert!(!fake.sup.tunnel_signed_in(), "started, never signed in");
            std::fs::write(node.join(STATE_FILE), SIGNED_IN_STATE).unwrap();
            assert!(fake.sup.tunnel_signed_in());
            fake.sup.sign_out().unwrap();
            assert!(fake.calls().starts_with("logout --dir"), "{}", fake.calls());
            assert!(!node.exists());
            assert!(!fake.sup.tunnel_signed_in());
            assert_eq!(fake.sup.public_origin(), None);
            assert_eq!(fake.sup.share().step, ShareStep::Off);
            // Signed out already: nothing to tell Tailscale.
            std::fs::remove_file(fake.dir.join("calls")).unwrap();
            fake.sup.sign_out().unwrap();
            assert_eq!(fake.calls(), "");
        }

        #[test]
        fn deleting_the_data_logs_the_tunnel_out_only_when_it_signed_in() {
            let fake = Fake::new("tunnel-delete", "");
            fake.sup.delete_data().unwrap();
            assert_eq!(fake.calls(), "");
            let fake = Fake::new("tunnel-delete-signed-in", "");
            let node = fake.sup.paths.tunnel();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::write(node.join(STATE_FILE), SIGNED_IN_STATE).unwrap();
            fake.sup.delete_data().unwrap();
            assert!(fake.calls().starts_with("logout --dir"), "{}", fake.calls());
            assert!(!fake.sup.paths.root.exists());
        }

        #[test]
        fn a_new_tunnel_hears_nothing_its_predecessor_said() {
            let fake = Fake::new(
                "tunnel-generations",
                &[echo(RUNNING), echo(SERVING)].join("\n"),
            )
            .running()
            .sharing();
            fake.sup.keep_share();
            assert_eq!(fake.sup.share().step, ShareStep::On);
            fake.sup.stop_tunnel();
            std::fs::write(fake.dir.join("scenario"), echo(LOGIN)).unwrap();
            let flag = AtomicBool::new(false);
            let _flight = fake.sup.begin_share().unwrap();
            let heard = fake.sup.ensure_tunnel().unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while !flag.load(Ordering::SeqCst) && Instant::now() < deadline {
                flag.store(
                    heard.lock().unwrap().state == "NeedsLogin",
                    Ordering::SeqCst,
                );
                thread::sleep(Duration::from_millis(50));
            }
            let now = heard.lock().unwrap().clone();
            assert_eq!(now.state, "NeedsLogin");
            assert_eq!(now.serving, None);
            assert_eq!(fake.serves(), 2);
        }
    }
}
