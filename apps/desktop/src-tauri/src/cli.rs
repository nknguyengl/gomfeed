//! The only way the app talks to the agent: its `gomfeed` CLI, run by absolute path with `--json`.
//! stdout is one JSON object (shapes from `@gomfeed/contracts/agent`, agent-cli-json.ts); errors are
//! `CODE: message` on stderr with exit 2.
use crate::process::{self, Slot, Stream};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileState {
    pub name: String,
    pub chrome_profile: bool,
}

/// `gomfeed status --json`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub logged_in: bool,
    pub version: String,
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub hub_url: Option<String>,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub pid: Option<i64>,
    #[serde(default)]
    pub writes: bool,
    #[serde(default)]
    pub data_dir: Option<String>,
    /// The Chrome profiles and the update area: the data dir except on Windows.
    #[serde(default)]
    pub local_dir: Option<String>,
    #[serde(default)]
    pub logs_dir: Option<String>,
    #[serde(default)]
    pub profiles: Vec<ProfileState>,
    #[serde(default)]
    pub pending: Option<i64>,
    /// Whether the background agent starts at login; None from engines that do not say.
    #[serde(default)]
    pub autostart: Option<Autostart>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
pub enum Autostart {
    #[serde(rename = "on")]
    On,
    #[serde(rename = "off")]
    Off,
    /// The background agent was never started, so there is nothing to start at login yet.
    #[serde(rename = "not set up")]
    NotSetUp,
}

/// `gomfeed auth status --json`: the login, with the workspace's name when the hub could say it.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub logged_in: bool,
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub workspace_name: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
}

/// What became of the agent this computer had before a login to another workspace.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PreviousOutcome {
    Revoked,
    AlreadyGone,
    /// It could not be revoked and stays listed until someone revokes it on the web.
    Kept,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviousAgent {
    pub agent_id: Option<String>,
    pub outcome: PreviousOutcome,
    pub reason: Option<String>,
}

/// `gomfeed login --json`: the last line of stdout, after the approval page lines.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoginResult {
    pub agent_id: String,
    pub workspace_id: String,
    pub profiles: Vec<String>,
    pub previous: Option<PreviousAgent>,
}

/// `gomfeed profile add|remove <name> --json`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ProfileList {
    pub profiles: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileLogin {
    pub name: String,
    pub window_open: bool,
    /// None while unknown (window closed or unreadable).
    pub networks: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    Ok,
    Warn,
    Fail,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Check {
    pub name: String,
    pub status: CheckStatus,
    pub detail: String,
}

/// `gomfeed doctor --json`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Doctor {
    pub checks: Vec<Check>,
    pub profiles: Vec<ProfileLogin>,
}

impl Doctor {
    pub fn failed(&self) -> bool {
        self.checks.iter().any(|c| c.status == CheckStatus::Fail)
    }
    pub fn check(&self, name: &str) -> Option<&Check> {
        self.checks.iter().find(|c| c.name == name)
    }
}

/// `gomfeed profile status --json`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ProfileStatus {
    pub profiles: Vec<ProfileLogin>,
}

/// A failed CLI call: the agent's own code (`NEED_LOGIN`, `NEED_SETUP`, ...) or one of the app's
/// (`TIMEOUT`, `CANCELLED`, `SPAWN_FAILED`, `BAD_OUTPUT`, `INTERNAL`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CliError {
    pub code: String,
    pub message: String,
    pub hint: Option<String>,
}

impl CliError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            hint: None,
        }
    }
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

fn is_code(word: &str) -> bool {
    !word.is_empty() && word.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
}

/// The first `CODE: message` line of stderr and the `hint:` line after it; anything else (the launcher
/// front prints `gomfeed: ...`) is INTERNAL with the last lines kept.
pub fn parse_error(stderr: &str) -> CliError {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .collect();
    for (i, line) in lines.iter().enumerate() {
        if let Some((code, message)) = line.split_once(": ")
            && is_code(code)
        {
            let hint = lines
                .get(i + 1)
                .and_then(|l| l.strip_prefix("hint: "))
                .map(str::to_string);
            return CliError {
                code: code.to_string(),
                message: message.to_string(),
                hint,
            };
        }
    }
    let tail = lines
        .iter()
        .rev()
        .take(5)
        .rev()
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    CliError::new(
        "INTERNAL",
        if tail.is_empty() {
            "gomfeed stopped without saying why".to_string()
        } else {
            tail
        },
    )
}

/// The `gomfeed` CLI of one install, and the long call a cancel would stop.
#[derive(Clone)]
pub struct Cli {
    exe: PathBuf,
    running: Slot,
}

pub const QUICK: Duration = Duration::from_secs(30);
/// doctor reaches the hub and the profiles' windows.
pub const DOCTOR: Duration = Duration::from_secs(90);
/// Longer than the agent's own five-minute browser login wait, so the agent's message wins.
pub const LOGIN: Duration = Duration::from_secs(6 * 60);
/// `daemon stop` lets the current job finish first.
pub const DAEMON: Duration = Duration::from_secs(5 * 60);

impl Cli {
    /// `running` is shared with whatever else the cancel button stops.
    pub fn new(exe: PathBuf, running: Slot) -> Self {
        Self { exe, running }
    }

    /// Runs `gomfeed <args>`; returns stdout when the exit code is one of `ok_codes`.
    pub fn run(
        &self,
        args: &[&str],
        timeout: Duration,
        ok_codes: &[i32],
        cancellable: bool,
        mut on_line: impl FnMut(Stream, &str),
    ) -> Result<String, CliError> {
        let mut cmd = process::command(&self.exe);
        cmd.args(args);
        if cancellable {
            process::own_group(&mut cmd);
        }
        let running = self.running.clone();
        let out = process::run(
            cmd,
            timeout,
            |pid| {
                if cancellable {
                    *running.lock().unwrap() = Some(pid);
                }
            },
            |s, l| on_line(s, l),
        );
        let was_cancelled = cancellable && self.running.lock().unwrap().take().is_none();
        let out = out.map_err(|e| {
            CliError::new(
                "SPAWN_FAILED",
                format!("cannot start {}: {e}", self.exe.display()),
            )
        })?;
        if out.timed_out {
            return Err(CliError::new(
                "TIMEOUT",
                format!(
                    "gomfeed {} took longer than {} s",
                    args.first().unwrap_or(&""),
                    timeout.as_secs()
                ),
            ));
        }
        match out.code {
            Some(code) if ok_codes.contains(&code) => Ok(out.stdout),
            _ if was_cancelled => Err(CliError::new("CANCELLED", "stopped")),
            _ => Err(parse_error(&out.stderr)),
        }
    }

    fn json<T: DeserializeOwned>(
        &self,
        args: &[&str],
        timeout: Duration,
        ok_codes: &[i32],
    ) -> Result<T, CliError> {
        let stdout = self.run(args, timeout, ok_codes, false, |_, _| {})?;
        parse_json(&stdout)
    }

    pub fn version(&self) -> Result<String, CliError> {
        Ok(self
            .run(&["--version"], QUICK, &[0], false, |_, _| {})?
            .trim()
            .to_string())
    }

    pub fn status(&self) -> Result<AgentStatus, CliError> {
        self.json(&["status", "--json"], QUICK, &[0])
    }

    /// Exit 1 (a check failed) still carries the report.
    pub fn doctor(&self) -> Result<Doctor, CliError> {
        self.json(&["doctor", "--json"], DOCTOR, &[0, 1])
    }

    pub fn profile_status(&self, profile: &str) -> Result<ProfileStatus, CliError> {
        self.json(&["profile", "status", profile, "--json"], QUICK, &[0])
    }

    /// Every profile's window, as `profile status --json` reads them.
    pub fn profiles_status(&self) -> Result<ProfileStatus, CliError> {
        self.json(&["profile", "status", "--json"], QUICK, &[0])
    }

    /// `gomfeed auth status --json`; asks the hub for the workspace's name, briefly.
    pub fn auth_status(&self) -> Result<AuthStatus, CliError> {
        self.json(&["auth", "status", "--json"], QUICK, &[0])
    }

    /// Adds a profile here and on the hub; a running agent restarts to use it.
    pub fn profile_add(&self, name: &str) -> Result<ProfileList, CliError> {
        self.json(&["profile", "add", name, "--json"], DAEMON, &[0])
    }

    /// Removes a profile here and on the hub; its Chrome folder stays.
    pub fn profile_remove(&self, name: &str) -> Result<ProfileList, CliError> {
        self.json(&["profile", "remove", name, "--json"], DAEMON, &[0])
    }

    /// `gomfeed auth logout`; `revoke` revokes this computer on the hub first, and keeps the login
    /// when that fails.
    pub fn logout(&self, revoke: bool) -> Result<(), CliError> {
        let mut args = vec!["auth", "logout"];
        if revoke {
            args.push("--revoke");
        }
        self.run(&args, DAEMON, &[0], false, |_, _| {}).map(|_| ())
    }

    /// `gomfeed daemon autostart enable|disable`: whether the background agent starts at login.
    pub fn autostart(&self, on: bool) -> Result<(), CliError> {
        let word = if on { "enable" } else { "disable" };
        self.run(
            &["daemon", "autostart", word],
            DAEMON,
            &[0],
            false,
            |_, _| {},
        )
        .map(|_| ())
    }

    pub fn profile_open(&self, profile: &str) -> Result<(), CliError> {
        self.run(&["profile", "open", profile], QUICK, &[0], false, |_, _| {})
            .map(|_| ())
    }

    pub fn daemon(&self, action: DaemonAction) -> Result<(), CliError> {
        let word = match action {
            DaemonAction::Start => "start",
            DaemonAction::Stop => "stop",
            DaemonAction::Restart => "restart",
        };
        self.run(&["daemon", word], DAEMON, &[0], false, |_, _| {})
            .map(|_| ())
    }

    /// `gomfeed writes on|off`: whether this machine posts the comments approved in Gomfeed. The
    /// running agent reads it at its next poll.
    pub fn writes(&self, on: bool) -> Result<(), CliError> {
        let word = if on { "on" } else { "off" };
        self.run(&["writes", word], QUICK, &[0], false, |_, _| {})
            .map(|_| ())
    }

    /// `gomfeed login` to `url`, or without one to the address built into the engine (GOMFEED_URL
    /// still overrides it); `force` replaces the login there is. Calls `on_url` with the approval page
    /// the agent opened, for "open the page again".
    pub fn login(
        &self,
        url: Option<&str>,
        web_url: Option<&str>,
        force: bool,
        on_url: impl FnMut(&str),
    ) -> Result<(), CliError> {
        self.run_login(&login_args(url, web_url, force, false), on_url)
            .map(|_| ())
    }

    /// A new login replacing this one, to whichever workspace the member approves in the browser; the
    /// agent revokes the one it replaces. Said in the result, as the previous login's fate. Without
    /// `url` the agent keeps the Gomfeed it is logged in to; the server's own agent passes its hub.
    pub fn switch_login(
        &self,
        url: Option<&str>,
        web_url: Option<&str>,
        on_url: impl FnMut(&str),
    ) -> Result<LoginResult, CliError> {
        let stdout = self.run_login(&login_args(url, web_url, true, true), on_url)?;
        parse_json(&stdout)
    }

    fn run_login(&self, args: &[&str], mut on_url: impl FnMut(&str)) -> Result<String, CliError> {
        self.run(args, LOGIN, &[0], true, |stream, line| {
            if stream == Stream::Out
                && let Some(url) = approval_url(line)
            {
                on_url(url);
            }
        })
    }
}

fn login_args<'a>(
    url: Option<&'a str>,
    web_url: Option<&'a str>,
    force: bool,
    switch: bool,
) -> Vec<&'a str> {
    let mut args = vec!["login"];
    if let Some(url) = url {
        args.extend(["--url", url]);
    }
    if let Some(web_url) = web_url {
        args.extend(["--web-url", web_url]);
    }
    if force {
        args.push("--force");
    }
    if switch {
        args.extend(["--revoke-previous", "--json"]);
    }
    args
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonAction {
    Start,
    Stop,
    Restart,
}

/// An `http://` address on this computer: the host is exactly `127.0.0.1` or `localhost`, so
/// `http://localhost.example.com` is not one.
pub fn is_loopback_http(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let end = rest.find([':', '/', '?', '#']).unwrap_or(rest.len());
    matches!(&rest[..end], "127.0.0.1" | "localhost")
}

/// The approval page line `gomfeed login` prints: an https (or loopback http) URL on its own line
/// whose path is `/cli/authorize`.
pub fn approval_url(line: &str) -> Option<&str> {
    let line = line.trim();
    let ok_scheme = line.starts_with("https://") || is_loopback_http(line);
    (ok_scheme && !line.contains(char::is_whitespace) && line.contains("/cli/authorize?"))
        .then_some(line)
}

pub fn parse_json<T: DeserializeOwned>(stdout: &str) -> Result<T, CliError> {
    // One object, on the last non-empty line: anything printed before it is not ours to read.
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("");
    serde_json::from_str(line).map_err(|e| {
        CliError::new(
            "BAD_OUTPUT",
            format!("gomfeed printed no usable JSON ({e})"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_status_shapes_the_agent_prints() {
        let fresh: AgentStatus = parse_json(r#"{"loggedIn":false,"version":"0.2.0"}"#).unwrap();
        assert!(!fresh.logged_in);
        assert!(fresh.profiles.is_empty());
        let full: AgentStatus = parse_json(
            r#"{"loggedIn":true,"version":"0.2.0","agentId":"agt_1","workspaceId":"wsp_1","hubUrl":"https://gomfeed.example.com","running":true,"pid":42,"writes":false,"dataDir":"/d","logsDir":"/d/logs","profiles":[{"name":"Default","chromeProfile":true}],"pending":null,"futureField":1}"#,
        )
        .unwrap();
        assert!(full.running);
        assert_eq!(full.pid, Some(42));
        assert_eq!(
            full.profiles,
            vec![ProfileState {
                name: "Default".into(),
                chrome_profile: true
            }]
        );
        assert_eq!(full.logs_dir.as_deref(), Some("/d/logs"));
    }

    #[test]
    fn parses_doctor_and_profile_status() {
        let d: Doctor = parse_json(
            r#"{"checks":[{"name":"chrome","status":"fail","detail":"missing"},{"name":"hub","status":"ok","detail":"x"}],"profiles":[{"name":"Default","windowOpen":false,"networks":null}]}"#,
        )
        .unwrap();
        assert!(d.failed());
        assert_eq!(d.check("chrome").unwrap().status, CheckStatus::Fail);
        assert_eq!(d.profiles[0].networks, None);
        let p: ProfileStatus = parse_json("note\n{\"profiles\":[{\"name\":\"Default\",\"windowOpen\":true,\"networks\":[\"X\"]}]}\n").unwrap();
        assert_eq!(p.profiles[0].networks, Some(vec!["X".to_string()]));
        assert_eq!(
            parse_json::<ProfileStatus>("not json").unwrap_err().code,
            "BAD_OUTPUT"
        );
    }

    #[test]
    fn parses_what_the_member_controls_read() {
        let status: AgentStatus = parse_json(
            r#"{"loggedIn":true,"version":"0.1.10","dataDir":"/d","localDir":"/l","profiles":[],"autostart":"not set up"}"#,
        )
        .unwrap();
        assert_eq!(status.autostart, Some(Autostart::NotSetUp));
        assert_eq!(status.local_dir.as_deref(), Some("/l"));
        let older: AgentStatus = parse_json(r#"{"loggedIn":true,"version":"0.1.9"}"#).unwrap();
        assert_eq!(older.autostart, None);
        let out: AgentStatus =
            parse_json(r#"{"loggedIn":false,"version":"0.1.10","dataDir":"/d","localDir":"/d"}"#)
                .unwrap();
        assert_eq!(out.data_dir.as_deref(), Some("/d"));

        let named: AuthStatus = parse_json(
            r#"{"loggedIn":true,"agentId":"a","workspaceId":"w","url":"https://g.example","profiles":["Default"],"credentialsError":null,"workspaceName":"Shop","ownerName":"Lan"}"#,
        )
        .unwrap();
        assert_eq!(named.workspace_name.as_deref(), Some("Shop"));
        let unnamed: AuthStatus = parse_json(
            r#"{"loggedIn":true,"agentId":"a","workspaceId":"w","url":"https://g.example","profiles":[],"credentialsError":null,"workspaceName":null,"ownerName":null}"#,
        )
        .unwrap();
        assert_eq!(unnamed.workspace_name, None);
        let old: AuthStatus = parse_json(
            r#"{"loggedIn":true,"agentId":"a","workspaceId":"w","url":"u","profiles":[],"credentialsError":null}"#,
        )
        .unwrap();
        assert_eq!(old.owner_name, None);
        assert!(
            !parse_json::<AuthStatus>(r#"{"loggedIn":false}"#)
                .unwrap()
                .logged_in
        );

        for (word, outcome) in [
            ("revoked", PreviousOutcome::Revoked),
            ("alreadyGone", PreviousOutcome::AlreadyGone),
            ("kept", PreviousOutcome::Kept),
        ] {
            let line = format!(
                r#"{{"agentId":"b","workspaceId":"w2","profiles":["Default","Sales"],"previous":{{"agentId":"a","outcome":"{word}","reason":null}}}}"#
            );
            let login: LoginResult =
                parse_json(&format!("https://g.example/cli/authorize?port=1\n{line}\n")).unwrap();
            assert_eq!(login.previous.unwrap().outcome, outcome);
            assert_eq!(login.profiles, ["Default", "Sales"]);
        }
        let first: LoginResult = parse_json(
            r#"{"agentId":"b","workspaceId":"w","profiles":["Default"],"previous":null}"#,
        )
        .unwrap();
        assert_eq!(first.previous, None);
        let list: ProfileList = parse_json(r#"{"profiles":["Default","Sales"]}"#).unwrap();
        assert_eq!(list.profiles.len(), 2);
    }

    #[test]
    fn a_switch_replaces_the_login_and_revokes_the_old_one() {
        assert_eq!(login_args(None, None, false, false), ["login"]);
        assert_eq!(
            login_args(Some("https://g.example"), None, true, false),
            ["login", "--url", "https://g.example", "--force"]
        );
        assert_eq!(
            login_args(None, None, true, true),
            ["login", "--force", "--revoke-previous", "--json"]
        );
        // The server's own agent switches workspace on the Gomfeed of this computer.
        assert_eq!(
            login_args(
                Some("http://127.0.0.1:47821"),
                Some("https://g.example"),
                true,
                true
            ),
            [
                "login",
                "--url",
                "http://127.0.0.1:47821",
                "--web-url",
                "https://g.example",
                "--force",
                "--revoke-previous",
                "--json"
            ]
        );
    }

    #[test]
    fn maps_stderr_codes_and_keeps_the_hint() {
        let e = parse_error(
            "NEED_LOGIN: no answer from the browser within 5 minutes\nhint: run `gomfeed login` again\n",
        );
        assert_eq!(e.code, "NEED_LOGIN");
        assert_eq!(e.message, "no answer from the browser within 5 minutes");
        assert_eq!(e.hint.as_deref(), Some("run `gomfeed login` again"));
        let older = parse_error("BAD_INPUT: unknown option '--json'\nusage: gomfeed <command>\n");
        assert_eq!(older.code, "BAD_INPUT");
        assert_eq!(older.hint, None);
        let front = parse_error("gomfeed: no verified version to run\n");
        assert_eq!(front.code, "INTERNAL");
        assert!(front.message.contains("no verified version"));
        assert_eq!(parse_error("").code, "INTERNAL");
    }

    #[test]
    fn finds_the_approval_page_line_only() {
        assert_eq!(
            approval_url("https://gomfeed.example.com/cli/authorize?port=1&state=s"),
            Some("https://gomfeed.example.com/cli/authorize?port=1&state=s")
        );
        assert_eq!(
            approval_url(
                "opening https://gomfeed.example.com to approve this computer; if no browser opens, visit:"
            ),
            None
        );
        assert_eq!(approval_url("http://evil.example/cli/authorize?x"), None);
        assert_eq!(
            approval_url("http://127.0.0.1:3300/cli/authorize?port=1"),
            Some("http://127.0.0.1:3300/cli/authorize?port=1")
        );
    }

    #[test]
    fn loopback_means_this_computer_only() {
        assert!(is_loopback_http("http://localhost:3300/x"));
        assert!(is_loopback_http("http://127.0.0.1"));
        assert!(!is_loopback_http(
            "http://localhost.evil.example/cli/authorize?x"
        ));
        assert!(!is_loopback_http("http://127.0.0.1.evil.example/"));
        assert!(!is_loopback_http("https://localhost/"));
        assert_eq!(
            approval_url("http://localhost.evil.example/cli/authorize?port=1"),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_cli_and_cancels_a_long_call() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("gomfeed-desktop-cli-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("gomfeed");
        std::fs::write(
            &exe,
            "#!/bin/sh\ncase \"$1\" in\n  status) echo '{\"loggedIn\":false,\"version\":\"0.2.0\"}' ;;\n  doctor) echo '{\"checks\":[{\"name\":\"chrome\",\"status\":\"fail\",\"detail\":\"x\"}],\"profiles\":[]}'; exit 1 ;;\n  login) echo 'https://gomfeed.example.com/cli/authorize?port=1'; sleep 30 ;;\n  writes) [ \"$2\" = off ] && echo 'posting is OFF' && exit 0; echo 'BAD_INPUT: expected: writes on|off|status' >&2; exit 2 ;;\n  *) echo 'NEED_SETUP: config not found' >&2; exit 2 ;;\nesac\n",
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let slot = Slot::default();
        let cli = Cli::new(exe, slot.clone());
        assert!(!cli.status().unwrap().logged_in);
        assert!(cli.doctor().unwrap().failed());
        assert_eq!(
            cli.profile_status("Default").unwrap_err().code,
            "NEED_SETUP"
        );
        assert_eq!(cli.writes(false), Ok(()));
        assert_eq!(cli.writes(true).unwrap_err().code, "BAD_INPUT");

        let other = slot;
        let canceller = std::thread::spawn(move || {
            for _ in 0..100 {
                if process::cancel(&other) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            false
        });
        let mut url = None;
        let err = cli
            .login(None, None, false, |u| url = Some(u.to_string()))
            .unwrap_err();
        assert!(canceller.join().unwrap());
        assert_eq!(err.code, "CANCELLED");
        let _ = url;
        std::fs::remove_dir_all(&dir).ok();
    }
}
