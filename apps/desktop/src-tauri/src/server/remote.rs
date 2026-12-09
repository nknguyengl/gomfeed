//! Sharing the server on the internet through Tailscale Funnel. Tailscale's own command line tool does
//! the work: this module finds it, reads where it stands, turns the public address on and off, and
//! checks that it still serves the web app. While sharing is on, the public address is the hub's
//! origin, so sign-in cookies and the links in emails name it.
//!
//! Funnel takes the whole of port 443 on this computer's Tailscale name: turning sharing on or off
//! replaces whatever else was served there.
use super::{ServerError, Supervisor};
use crate::process::{self, Stream};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime};

/// Where Tailscale is downloaded.
pub const DOWNLOAD: &str = "https://tailscale.com/download";
/// The tailnet's list of computers, where a new one is approved and a key renewed.
pub const MACHINES: &str = "https://login.tailscale.com/admin/machines";
/// Links Tailscale prints for a person to open: a sign-in, the tailnet admin's approval.
const LINK_PREFIX: &str = "https://login.tailscale.com/";
/// How long the person has to sign in or approve once the link opened.
const APPROVE_WITHIN: Duration = Duration::from_secs(15 * 60);
/// How long a command that waits for nobody may take.
const QUICK: Duration = Duration::from_secs(20);
/// From this many days before this computer's Tailscale key expires, the window warns.
const KEY_WARN_DAYS: i64 = 14;
/// Failed checks in a row before sharing shows as broken (a check runs once a minute).
const LOST_AFTER: u32 = 2;

/// Where sharing stands, for the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShareStep {
    /// Not shared: the server answers on this computer only.
    #[default]
    Off,
    /// Tailscale is not installed.
    Install,
    /// Tailscale is installed but not signed in; `link` is its sign-in page once known.
    Login,
    /// Tailscale is signed in but not connected, or the tailnet has not approved this computer.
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
    /// Days until this computer's Tailscale key expires, once few are left; sharing stops then.
    pub key_days: Option<i64>,
    pub error: Option<ServerError>,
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

/// Where Tailscale's command line tool may be, in the order looked at. On macOS the app's own binary
/// is the tool; the App Store and the standalone app both put it there.
#[cfg_attr(test, allow(dead_code))]
fn candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
        ]
        .into_iter()
        .map(PathBuf::from)
        .collect()
    }
    #[cfg(windows)]
    {
        let program_files = std::env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| "C:\\Program Files".into());
        vec![program_files.join("Tailscale").join("tailscale.exe")]
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        ["/usr/bin/tailscale", "/usr/local/bin/tailscale"]
            .into_iter()
            .map(PathBuf::from)
            .collect()
    }
}

/// What `tailscale status --json` says of this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    /// `Running`, `NeedsLogin`, `NeedsMachineAuth`, `Stopped`, `Starting` or `NoState`.
    pub state: String,
    /// Its name on the tailnet, without the final dot.
    pub host: Option<String>,
    /// When its key expires (RFC 3339), unless it never does.
    pub key_expiry: Option<String>,
}

impl Node {
    /// Days left before the key expires, once `KEY_WARN_DAYS` or fewer (0 or less: expired).
    pub fn key_days(&self, now: SystemTime) -> Option<i64> {
        let expiry = days_since_epoch(self.key_expiry.as_deref()?)?;
        let today = now.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_secs() as i64 / 86_400;
        Some(expiry - today).filter(|d| *d <= KEY_WARN_DAYS)
    }
}

#[derive(Deserialize)]
struct RawStatus {
    #[serde(rename = "BackendState", default)]
    backend_state: String,
    #[serde(rename = "Self")]
    me: Option<RawSelf>,
}

#[derive(Deserialize)]
struct RawSelf {
    #[serde(rename = "DNSName", default)]
    dns_name: String,
    #[serde(rename = "KeyExpiry")]
    key_expiry: Option<String>,
}

pub fn parse_status(json: &str) -> Result<Node, ServerError> {
    let raw: RawStatus = serde_json::from_str(json)
        .map_err(|e| ServerError::new("TAILSCALE", &format!("tailscale status: {e}")))?;
    let me = raw.me;
    Ok(Node {
        state: raw.backend_state,
        host: me
            .as_ref()
            .map(|m| m.dns_name.trim_end_matches('.').to_string())
            .filter(|h| !h.is_empty()),
        key_expiry: me.and_then(|m| m.key_expiry),
    })
}

#[derive(Deserialize, Default)]
struct RawServe {
    #[serde(rename = "Web", default)]
    web: HashMap<String, RawWeb>,
    #[serde(rename = "AllowFunnel", default)]
    allow_funnel: HashMap<String, bool>,
}

#[derive(Deserialize)]
struct RawWeb {
    #[serde(rename = "Handlers", default)]
    handlers: HashMap<String, RawHandler>,
}

#[derive(Deserialize)]
struct RawHandler {
    #[serde(rename = "Proxy", default)]
    proxy: String,
}

/// Whether `tailscale funnel status --json` shows `host`'s public address passing everything to the
/// web app on `port`.
pub fn serves(json: &str, host: &str, port: u16) -> bool {
    let raw: RawServe = serde_json::from_str(json).unwrap_or_default();
    let site = format!("{host}:443");
    let target = raw
        .web
        .get(&site)
        .and_then(|w| w.handlers.get("/"))
        .map(|h| h.proxy.trim_end_matches('/'));
    raw.allow_funnel.get(&site) == Some(&true)
        && [
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ]
        .iter()
        .any(|want| target == Some(want.as_str()))
}

/// Whether Funnel still puts this computer's port 443 on the public internet. A Funnel the person set
/// up on another port is theirs, and stays.
fn funnels_443(json: &str) -> bool {
    serde_json::from_str::<RawServe>(json)
        .unwrap_or_default()
        .allow_funnel
        .iter()
        .any(|(site, on)| *on && site.ends_with(":443"))
}

/// The sign-in or approval link a line of Tailscale's output carries.
pub fn find_link(line: &str) -> Option<&str> {
    let start = line.find(LINK_PREFIX)?;
    line[start..].split_whitespace().next()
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

/// Tailscale's command line tool.
pub struct Tailscale {
    exe: PathBuf,
}

impl Tailscale {
    #[cfg_attr(test, allow(dead_code))]
    pub fn find() -> Option<Self> {
        candidates()
            .into_iter()
            .find(|p| p.is_file())
            .map(|exe| Self { exe })
    }

    #[cfg(test)]
    pub fn at(exe: PathBuf) -> Self {
        Self { exe }
    }

    /// Runs the tool to the end or `within`. A link it prints goes to `on_link` once; the pid to
    /// `on_spawn`, for a cancel.
    fn run(
        &self,
        args: &[&str],
        within: Duration,
        on_spawn: impl FnOnce(u32),
        mut on_link: impl FnMut(&str),
    ) -> Result<String, ServerError> {
        let mut cmd = process::command(&self.exe);
        cmd.args(args);
        // A stop or a cancel then reaches whatever the command started.
        process::own_group(&mut cmd);
        let mut linked = false;
        let out = process::run(cmd, within, on_spawn, |_: Stream, line| {
            if !linked && let Some(link) = find_link(line) {
                linked = true;
                on_link(link);
            }
        })
        .map_err(|e| ServerError::io("run tailscale", e))?;
        let what = format!("tailscale {}", args.join(" "));
        if out.timed_out {
            return Err(ServerError::new(
                "SHARE_TIMEOUT",
                &format!(
                    "{what}: nothing happened in {} minutes",
                    within.as_secs() / 60
                ),
            ));
        }
        if out.code != Some(0) {
            let said = [out.stderr.trim(), out.stdout.trim()]
                .into_iter()
                .find(|s| !s.is_empty())
                .unwrap_or("no output");
            return Err(ServerError::new("TAILSCALE", &format!("{what}: {said}")));
        }
        Ok(out.stdout)
    }

    fn quick(&self, args: &[&str]) -> Result<String, ServerError> {
        self.run(args, QUICK, |_| {}, |_| {})
    }

    pub fn status(&self) -> Result<Node, ServerError> {
        parse_status(&self.quick(&["status", "--json"])?)
    }

    pub fn serves(&self, host: &str, port: u16) -> Result<bool, ServerError> {
        Ok(serves(
            &self.quick(&["funnel", "status", "--json"])?,
            host,
            port,
        ))
    }

    /// Serves the web app on `port` at the public address, in the background. When the tailnet has
    /// not allowed Funnel yet, Tailscale prints the admin's approval link and waits up to `within`.
    pub fn funnel_on(
        &self,
        port: u16,
        within: Duration,
        on_spawn: impl FnOnce(u32),
        on_link: impl FnMut(&str),
    ) -> Result<(), ServerError> {
        let port = port.to_string();
        self.run(
            &["funnel", "--bg", "--yes", &port],
            within,
            on_spawn,
            on_link,
        )
        .map(|_| ())
    }

    /// `funnel_on` where nobody waits: a link to approve ends it at once, as a failure.
    pub fn funnel_on_now(&self, port: u16) -> Result<(), ServerError> {
        let pid = Cell::new(None);
        let asked = Cell::new(false);
        let res = self.funnel_on(
            port,
            QUICK,
            |p| pid.set(Some(p)),
            |_| {
                asked.set(true);
                if let Some(p) = pid.get() {
                    process::kill_tree(p);
                }
            },
        );
        if asked.get() {
            return Err(ServerError::new(
                "SHARE_LOST",
                "the tailnet no longer allows Funnel for this computer",
            ));
        }
        res
    }

    /// Takes the public address down. Done when port 443 is funneled no more, whatever the command said
    /// (it fails when there was nothing to remove).
    pub fn funnel_off(&self) -> Result<(), ServerError> {
        let off = self.quick(&["funnel", "--https=443", "off"]);
        if funnels_443(&self.quick(&["funnel", "status", "--json"])?) {
            return Err(off.err().unwrap_or_else(|| {
                ServerError::new(
                    "TAILSCALE",
                    "the public address is still on after turning it off",
                )
            }));
        }
        Ok(())
    }

    /// Signs this computer in to Tailscale: the sign-in link goes to `on_link`, then it waits.
    pub fn login(
        &self,
        on_spawn: impl FnOnce(u32),
        on_link: impl FnMut(&str),
    ) -> Result<(), ServerError> {
        self.run(&["login"], APPROVE_WITHIN, on_spawn, on_link)
            .map(|_| ())
    }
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

    fn tailscale(&self) -> Option<Tailscale> {
        #[cfg(test)]
        {
            self.tailscale.lock().unwrap().clone().map(Tailscale::at)
        }
        #[cfg(not(test))]
        {
            Tailscale::find()
        }
    }

    /// A turning on of sharing runs.
    pub fn share_pending(&self) -> bool {
        self.share_busy.load(Ordering::SeqCst)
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

    /// Stops a sign-in or an approval being waited for; a turning on still to spawn its next command
    /// sees the cancel first.
    pub fn cancel_share(&self) {
        let mut pid = self.share_pid.lock().unwrap();
        self.share_cancel.store(true, Ordering::SeqCst);
        if let Some(pid) = pid.take() {
            process::kill_tree(pid);
        }
    }

    /// Keeps the pid of a command that waits for the person, to stop it; one spawned after a cancel
    /// stops at once.
    fn track(&self, pid: u32) {
        let mut held = self.share_pid.lock().unwrap();
        if self.share_cancelled() {
            process::kill_tree(pid);
        } else {
            *held = Some(pid);
        }
    }

    fn untrack(&self) {
        *self.share_pid.lock().unwrap() = None;
    }

    /// Notes why sharing did not turn on, and shows it: lost while sharing stays on, off otherwise.
    pub fn share_failed(&self, e: &ServerError) {
        self.note(&format!("sharing did not turn on: {e}"));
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

    /// Takes sharing as far as it goes without the person: reads Tailscale, signs in, and waits for the
    /// tailnet admin's approval, each link going to `open`. Returns the public origin once Funnel
    /// serves the web app. A step the person must take in Tailscale (install it, connect) is left in
    /// `share()` and gives None, as does `cancel_share` while this waits. Runs inside `begin_share`.
    pub fn prepare_share(&self, open: &dyn Fn(&str)) -> Result<Option<String>, ServerError> {
        let res = self.prepare_share_inner(open);
        self.untrack();
        if self.share_cancelled() {
            self.abandon_share();
            return Ok(None);
        }
        match res {
            Err(e) => {
                self.share_failed(&e);
                Err(e)
            }
            ok => ok,
        }
    }

    fn prepare_share_inner(&self, open: &dyn Fn(&str)) -> Result<Option<String>, ServerError> {
        let port = self
            .web_port()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        let step = |step: ShareStep, link: Option<&str>| {
            if self.share_cancelled() {
                return;
            }
            self.set_share(|s| {
                s.step = step;
                s.link = link.map(str::to_string);
                s.error = None;
            })
        };
        let Some(ts) = self.tailscale() else {
            step(ShareStep::Install, None);
            return Ok(None);
        };
        step(ShareStep::Working, None);
        let mut node = ts.status()?;
        if node.state == "NeedsLogin" {
            step(ShareStep::Login, None);
            self.check_cancelled()?;
            let signed_in = ts.login(
                |pid| self.track(pid),
                |link| {
                    step(ShareStep::Login, Some(link));
                    open(link);
                },
            );
            self.untrack();
            signed_in?;
            step(ShareStep::Working, None);
            node = ts.status()?;
        }
        let waiting = match node.state.as_str() {
            "Running" => None,
            "NeedsLogin" => Some((ShareStep::Login, None)),
            "NeedsMachineAuth" => Some((ShareStep::Connect, Some(MACHINES))),
            _ => Some((ShareStep::Connect, None)),
        };
        if let Some((next, link)) = waiting {
            step(next, link);
            return Ok(None);
        }
        let host = node.host.clone().ok_or_else(|| {
            ServerError::new("TAILSCALE", "Tailscale did not say this computer's name")
        })?;
        self.set_share(|s| s.key_days = node.key_days(SystemTime::now()));
        self.check_cancelled()?;
        // Kept first: a Funnel turned on and then left by a cancel or a quit is still taken down.
        self.record_funnel(port);
        ts.funnel_on(
            port,
            APPROVE_WITHIN,
            |pid| self.track(pid),
            |link| {
                step(ShareStep::Approve, Some(link));
                open(link);
            },
        )?;
        self.untrack();
        step(ShareStep::Working, None);
        if !ts.serves(&host, port)? {
            return Err(ServerError::new(
                "TAILSCALE",
                "Funnel was turned on but does not serve Gomfeed",
            ));
        }
        Ok(Some(format!("https://{host}")))
    }

    /// After a cancel: takes down what came on, and shows sharing as it stands without the turning on.
    pub fn abandon_share(&self) {
        let _ = self.take_funnel_down();
        let origin = self.public_origin();
        self.set_share(|s| *s = Share::from_intent(origin));
    }

    /// Takes down a Funnel this app turned on and has not seen off. Safe to call when there is none.
    pub fn take_funnel_down(&self) -> Result<(), ServerError> {
        let Some(port) = super::Saved::load(&self.paths).funnel else {
            return Ok(());
        };
        // Without the tool there is no Funnel to take down.
        if let Some(ts) = self.tailscale() {
            // Only a Funnel to Gomfeed comes down: one the person has put on the address since stays.
            let res = ts.status().and_then(|node| {
                let host = node.host.ok_or_else(|| {
                    ServerError::new("TAILSCALE", "this computer is not signed in to Tailscale")
                })?;
                match ts.serves(&host, port)? {
                    true => ts.funnel_off(),
                    false => Ok(()),
                }
            });
            if let Err(e) = res {
                self.note(&format!("the public address could not be taken down: {e}"));
                return Err(e);
            }
        }
        self.edit_saved(|s| s.funnel = None);
        Ok(())
    }

    /// Notes that a Funnel to the web app on `port` is, or is about to be, this app's to take down.
    fn record_funnel(&self, port: u16) {
        if super::Saved::load(&self.paths).funnel != Some(port) {
            self.edit_saved(|s| s.funnel = Some(port));
        }
    }

    /// Turns sharing off: the public address goes down and the hub gets this computer's address back.
    /// A Funnel that cannot be taken down now (Tailscale not running) is taken down by a later check.
    pub fn unshare(&self) -> Result<(), ServerError> {
        let _ = self.take_funnel_down();
        self.use_share(None)
    }

    /// Makes `origin` the hub's and restarts the hub when it changed; None goes back to this computer's
    /// address. Everyone signs in again after a change: the cookies were made for the other address.
    pub fn use_share(&self, origin: Option<String>) -> Result<(), ServerError> {
        let changed = self.edit_saved(|s| {
            let changed = s.share != origin;
            s.share = origin.clone();
            changed
        });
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

    /// After a start and once a minute. While sharing is on, the public address serves this run's web
    /// app, turned on again when it does not; after a few failures in a row it shows as lost. While it
    /// is off, a Funnel this app left behind is taken down. Leaves a turning on alone.
    pub fn keep_share(&self) {
        if self.share_busy.load(Ordering::SeqCst) {
            return;
        }
        let Some(origin) = self.public_origin() else {
            let _ = self.take_funnel_down();
            return;
        };
        let Some(port) = self.web_port() else {
            return;
        };
        let res = (|| {
            let ts = self
                .tailscale()
                .ok_or_else(|| ServerError::new("SHARE_LOST", "Tailscale is not installed"))?;
            let node = ts.status()?;
            if node.state != "Running" {
                return Err(ServerError::new(
                    "SHARE_LOST",
                    &format!("Tailscale is not connected ({})", node.state),
                ));
            }
            let host = node.host.clone().unwrap_or_default();
            if format!("https://{host}") != origin {
                return Err(ServerError::new(
                    "SHARE_LOST",
                    &format!("this computer's Tailscale name is now {host}"),
                ));
            }
            // Noted even when it already serves: a stop during a turning on may have dropped the note.
            self.record_funnel(port);
            if !ts.serves(&host, port)? {
                ts.funnel_on_now(port)?;
                if !ts.serves(&host, port)? {
                    return Err(ServerError::new(
                        "SHARE_LOST",
                        "Funnel does not serve Gomfeed",
                    ));
                }
                self.note("the public address was set up again");
            }
            Ok(node.key_days(SystemTime::now()))
        })();
        match res {
            Ok(key_days) => {
                self.share_misses.store(0, Ordering::SeqCst);
                self.set_share(|s| {
                    *s = Share {
                        step: ShareStep::On,
                        url: Some(origin),
                        key_days,
                        ..Share::default()
                    }
                });
            }
            Err(e) => {
                let misses = self.share_misses.fetch_add(1, Ordering::SeqCst) + 1;
                self.note(&format!("the public address does not work: {e}"));
                if misses >= LOST_AFTER {
                    self.set_share(|s| {
                        s.step = ShareStep::Lost;
                        s.url = Some(origin);
                        s.link = None;
                        s.error = Some(e);
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_this_computer_from_the_status() {
        let json = r#"{"Version":"1.104.7","BackendState":"Running","Self":{"DNSName":"mini.tail1.ts.net.","KeyExpiry":"2027-03-31T10:23:38Z"},"CertDomains":["mini.tail1.ts.net"]}"#;
        let node = parse_status(json).unwrap();
        assert_eq!(node.state, "Running");
        assert_eq!(node.host.as_deref(), Some("mini.tail1.ts.net"));
        let logged_out = parse_status(r#"{"BackendState":"NeedsLogin","Self":{"DNSName":""}}"#);
        assert_eq!(logged_out.unwrap().host, None);
        assert_eq!(parse_status("{}").unwrap().state, "");
        assert_eq!(parse_status("not json").unwrap_err().code, "TAILSCALE");
    }

    #[test]
    fn warns_of_a_key_that_expires_soon() {
        let at = |date: &str| {
            SystemTime::UNIX_EPOCH
                + Duration::from_secs(days_since_epoch(date).unwrap() as u64 * 86_400 + 3_600)
        };
        let node = Node {
            state: "Running".into(),
            host: None,
            key_expiry: Some("2027-03-31T10:23:38Z".into()),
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
    fn knows_when_funnel_serves_the_web_app() {
        let on = r#"{"TCP":{"443":{"HTTPS":true}},"Web":{"mini.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:4100"}}}},"AllowFunnel":{"mini.ts.net:443":true}}"#;
        assert!(serves(on, "mini.ts.net", 4100));
        assert!(!serves(on, "mini.ts.net", 4200), "another port");
        assert!(!serves(on, "other.ts.net", 4100), "another name");
        let tailnet_only = on.replace("true}}", "false}}");
        assert!(!serves(&tailnet_only, "mini.ts.net", 4100));
        assert!(!serves("{}", "mini.ts.net", 4100));
        assert!(funnels_443(on));
        assert!(!funnels_443("{}"));
        assert!(!funnels_443(&tailnet_only));
        let theirs = r#"{"AllowFunnel":{"mini.ts.net:8443":true}}"#;
        assert!(
            !funnels_443(theirs),
            "the person's own Funnel on another port"
        );
    }

    #[test]
    fn finds_the_link_to_open() {
        let line = "         https://login.tailscale.com/f/funnel?node=abc123  ";
        assert_eq!(
            find_link(line),
            Some("https://login.tailscale.com/f/funnel?node=abc123")
        );
        assert_eq!(
            find_link("To authenticate, visit:\thttps://login.tailscale.com/a/xyz"),
            Some("https://login.tailscale.com/a/xyz")
        );
        assert_eq!(
            find_link("Available on the internet: https://mini.ts.net/"),
            None
        );
    }

    /// A stand-in for the tool: answers from files the test writes, and logs each call.
    #[cfg(unix)]
    fn fake(dir: &std::path::Path, funnel: &str) -> Tailscale {
        use std::os::unix::fs::PermissionsExt;
        let exe = dir.join("tailscale");
        let script = format!(
            r#"#!/bin/sh
echo "$*" >> "{dir}/calls"
case "$*" in
  "status --json") cat "{dir}/status.json" ;;
  "funnel status --json") cat "{dir}/funnel.json" ;;
  "funnel --https=443 off") echo '{{}}' > "{dir}/funnel.json" ;;
  funnel\ --bg*) {funnel} ;;
  *) echo "unknown: $*" >&2; exit 1 ;;
esac
"#,
            dir = dir.display()
        );
        std::fs::write(&exe, script).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.join("funnel.json"), "{}").unwrap();
        std::fs::write(
            dir.join("status.json"),
            r#"{"BackendState":"Running","Self":{"DNSName":"mini.ts.net."}}"#,
        )
        .unwrap();
        Tailscale::at(exe)
    }

    #[cfg(unix)]
    fn serving(port: u16) -> String {
        format!(
            r#"{{"Web":{{"mini.ts.net:443":{{"Handlers":{{"/":{{"Proxy":"http://127.0.0.1:{port}"}}}}}}}},"AllowFunnel":{{"mini.ts.net:443":true}}}}"#
        )
    }

    #[cfg(unix)]
    #[test]
    fn turns_funnel_on_after_the_approval_and_off_again() {
        let dir = super::super::test_dir("funnel");
        std::fs::write(dir.join("serving.json"), serving(4100)).unwrap();
        let ts = fake(
            &dir,
            &format!(
                r#"echo "Funnel is not enabled on your tailnet."; echo "To enable, visit:"; echo; echo "   https://login.tailscale.com/f/funnel?node=n1"; sleep 1; cp "{0}/serving.json" "{0}/funnel.json"; echo "Available on the internet: https://mini.ts.net/""#,
                dir.display()
            ),
        );
        let mut links = Vec::new();
        ts.funnel_on(4100, QUICK, |_| {}, |l| links.push(l.to_string()))
            .unwrap();
        assert_eq!(links, ["https://login.tailscale.com/f/funnel?node=n1"]);
        assert!(ts.serves("mini.ts.net", 4100).unwrap());
        ts.funnel_off().unwrap();
        assert!(!ts.serves("mini.ts.net", 4100).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_where_nobody_waits_is_a_lost_share() {
        let dir = super::super::test_dir("funnel-now");
        let ts = fake(
            &dir,
            r#"echo "   https://login.tailscale.com/f/funnel?node=n1"; sleep 30"#,
        );
        let started = std::time::Instant::now();
        let err = ts.funnel_on_now(4100).unwrap_err();
        assert_eq!(err.code, "SHARE_LOST");
        assert!(started.elapsed() < Duration::from_secs(10));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A supervisor of a fresh data folder whose Tailscale is `ts`.
    #[cfg(unix)]
    fn supervisor(dir: &std::path::Path, ts: &Tailscale) -> Supervisor {
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let sup = Supervisor::new(super::super::Paths::new(dir.join("data")), false).unwrap();
        *sup.tailscale.lock().unwrap() = Some(ts.exe.clone());
        sup
    }

    #[cfg(unix)]
    fn calls(dir: &std::path::Path) -> String {
        std::fs::read_to_string(dir.join("calls")).unwrap_or_default()
    }

    #[cfg(unix)]
    #[test]
    fn a_funnel_left_after_sharing_went_off_is_taken_down() {
        let dir = super::super::test_dir("funnel-left");
        let ts = fake(&dir, "exit 0");
        std::fs::write(dir.join("funnel.json"), serving(4100)).unwrap();
        let sup = supervisor(&dir, &ts);
        sup.edit_saved(|s| s.funnel = Some(4100));
        sup.keep_share();
        assert!(calls(&dir).contains("funnel --https=443 off"));
        assert_eq!(super::super::Saved::load(&sup.paths).funnel, None);
        // Seen off: the next check asks Tailscale nothing.
        std::fs::remove_file(dir.join("calls")).unwrap();
        sup.keep_share();
        assert_eq!(calls(&dir), "");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_funnel_the_person_put_on_the_address_since_stays() {
        let dir = super::super::test_dir("funnel-theirs");
        let ts = fake(&dir, "exit 0");
        std::fs::write(dir.join("funnel.json"), serving(9000)).unwrap();
        let sup = supervisor(&dir, &ts);
        sup.edit_saved(|s| s.funnel = Some(4100));
        sup.take_funnel_down().unwrap();
        assert!(!calls(&dir).contains("off"), "{}", calls(&dir));
        assert_eq!(super::super::Saved::load(&sup.paths).funnel, None);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_takes_the_public_address_down_and_keeps_sharing_on() {
        let dir = super::super::test_dir("funnel-stop");
        let ts = fake(&dir, "exit 0");
        std::fs::write(dir.join("funnel.json"), serving(4100)).unwrap();
        let sup = supervisor(&dir, &ts);
        sup.edit_saved(|s| {
            s.share = Some("https://mini.ts.net".into());
            s.funnel = Some(4100);
        });
        sup.stop();
        assert!(calls(&dir).contains("funnel --https=443 off"));
        let saved = super::super::Saved::load(&sup.paths);
        assert_eq!(saved.funnel, None);
        assert_eq!(saved.share.as_deref(), Some("https://mini.ts.net"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn turning_off_drops_the_public_origin_even_when_tailscale_does_not_answer() {
        let dir = super::super::test_dir("funnel-down");
        let ts = fake(&dir, "exit 0");
        // Tailscale is not running: every command fails.
        std::fs::write(
            &ts.exe,
            "#!/bin/sh\necho \"failed to connect to local tailscaled\" >&2\nexit 1\n",
        )
        .unwrap();
        let sup = supervisor(&dir, &ts);
        sup.edit_saved(|s| {
            s.share = Some("https://mini.ts.net".into());
            s.funnel = Some(4100);
        });
        sup.unshare().unwrap();
        let saved = super::super::Saved::load(&sup.paths);
        assert_eq!(saved.share, None);
        assert_eq!(
            saved.funnel,
            Some(4100),
            "left for a later check to take down"
        );
        assert_eq!(sup.share().step, ShareStep::Off);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn one_turning_on_at_a_time_and_a_command_spawned_after_a_cancel_stops() {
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

    #[cfg(unix)]
    #[test]
    fn a_failing_command_says_what_tailscale_said() {
        let dir = super::super::test_dir("funnel-fail");
        let ts = fake(&dir, r#"echo "serve config denied" >&2; exit 1"#);
        let err = ts.funnel_on(4100, QUICK, |_| {}, |_| {}).unwrap_err();
        assert_eq!(err.code, "TAILSCALE");
        assert!(
            err.message.contains("serve config denied"),
            "{}",
            err.message
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
