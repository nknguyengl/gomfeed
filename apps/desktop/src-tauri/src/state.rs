//! Pure decisions: what the tray shows, which screen and wizard step come next, and what to tell the
//! member about an error. Everything is derived from the engine's answers, never from stored wizard state, so
//! closing and reopening the app resumes where the member really is.
use crate::address;
use crate::cli::{AgentStatus, Doctor, ProfileLogin};
use crate::engine::Verdict;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TrayState {
    NotInstalled,
    /// The engine is too old for the app to read it.
    NeedsUpdate,
    NeedGomfeedLogin,
    NeedNetworkLogin,
    Running,
    Paused,
    /// The engine did not answer (for example a broken install); the wizard explains.
    Unknown,
}

/// doctor's check of the agent's secret against the hub; when the hub rejects it the detail tells the
/// member to log in again (an unreachable hub fails the same check without saying so).
const CREDENTIALS_CHECK: &str = "credentials";

fn credentials_rejected(d: &Doctor) -> bool {
    d.check(CREDENTIALS_CHECK).is_some_and(|c| {
        c.status == crate::cli::CheckStatus::Fail && c.detail.contains("gomfeed login")
    })
}

pub fn tray_state(
    verdict: Verdict,
    status: Option<&AgentStatus>,
    doctor: Option<&Doctor>,
) -> TrayState {
    match verdict {
        Verdict::Missing => return TrayState::NotInstalled,
        Verdict::TooOld => return TrayState::NeedsUpdate,
        Verdict::Older | Verdict::Current => {}
    }
    let Some(status) = status else {
        return TrayState::Unknown;
    };
    if !status.logged_in {
        return TrayState::NeedGomfeedLogin;
    }
    if let Some(d) = doctor {
        if credentials_rejected(d) {
            return TrayState::NeedGomfeedLogin;
        }
        if d.profiles
            .iter()
            .any(|p| p.networks.as_ref().is_some_and(Vec::is_empty))
        {
            return TrayState::NeedNetworkLogin;
        }
    }
    if status.profiles.iter().any(|p| !p.chrome_profile) {
        return TrayState::NeedNetworkLogin;
    }
    if status.running {
        TrayState::Running
    } else {
        TrayState::Paused
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    /// macOS: the app runs from the dmg or a translocated copy.
    MoveToApplications,
    Chrome,
    Install,
    Login,
    Networks,
    Finish,
    /// Logged in, a network seen and the daemon running: nothing left to do.
    Done,
}

pub struct Facts<'a> {
    pub in_applications: bool,
    pub chrome_found: bool,
    pub verdict: Verdict,
    pub status: Option<&'a AgentStatus>,
    /// The first profile's login as its open window shows it.
    pub first_profile: Option<&'a ProfileLogin>,
    /// The member chose "skip, do it later" on the networks step in this window.
    pub networks_skipped: bool,
    /// The Gomfeed this computer runs, in the server role: its agent must be logged in to it.
    pub local_hub: Option<&'a str>,
}

/// Whether the agent must log in (again): it is not logged in, or, on the computer that runs Gomfeed,
/// it is logged in to another one.
pub fn needs_login(status: &AgentStatus, local_hub: Option<&str>) -> bool {
    if !status.logged_in {
        return true;
    }
    local_hub.is_some_and(|local| {
        !status
            .hub_url
            .as_deref()
            .is_some_and(|url| address::same_origin(url, local))
    })
}

/// The first unfinished step, in `gomfeed setup`'s order: Chrome, engine, login, networks, checks.
pub fn next_step(f: &Facts) -> Step {
    if !f.in_applications {
        return Step::MoveToApplications;
    }
    if !f.chrome_found {
        return Step::Chrome;
    }
    match f.verdict {
        Verdict::Missing | Verdict::TooOld => return Step::Install,
        Verdict::Older | Verdict::Current => {}
    }
    let Some(status) = f.status else {
        return Step::Install;
    };
    if needs_login(status, f.local_hub) {
        return Step::Login;
    }
    let profile_ready = status.profiles.first().is_some_and(|p| p.chrome_profile);
    let network_seen = f
        .first_profile
        .and_then(|p| p.networks.as_ref())
        .is_some_and(|n| !n.is_empty());
    if !network_seen && !f.networks_skipped && !(profile_ready && status.running) {
        return Step::Networks;
    }
    if status.running && profile_ready {
        Step::Done
    } else {
        Step::Finish
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Retry,
    LoginAgain,
    InstallChrome,
    Reinstall,
    /// Nothing the member can do: the panel copies what went wrong, for whoever helps them.
    CopyDetails,
}

/// The message key (in `ui/i18n/*.json` under `errors.`) and the one action for an error.
pub fn explain(code: &str, message: &str) -> (&'static str, Action) {
    match code {
        // Chrome missing or not starting is NEED_SETUP too.
        "NEED_SETUP" if message.contains("Chrome") => ("needChrome", Action::InstallChrome),
        "NEED_LOGIN" => ("needLogin", Action::LoginAgain),
        // The Gomfeed server answered, but predates what was asked of it.
        "NEED_SETUP" if message.contains("too old") => ("hubTooOld", Action::CopyDetails),
        "NEED_SETUP" => ("needSetup", Action::Reinstall),
        "UPSTREAM_BROKEN" => ("upstreamBroken", Action::Retry),
        "TIMEOUT" => ("timeout", Action::Retry),
        "CANCELLED" => ("cancelled", Action::Retry),
        "SPAWN_FAILED" => ("spawnFailed", Action::Reinstall),
        // A login without an address, from an agent built without one.
        "BAD_INPUT" if message.contains("no Gomfeed address") => ("needAddress", Action::Retry),
        // An engine without `--json` answers BAD_INPUT to the app's calls.
        "BAD_INPUT" | "BAD_OUTPUT" => ("engineMismatch", Action::Reinstall),
        "NOT_FOUND" => ("notFound", Action::Retry),
        "BROWSER_OFFLINE" => ("browserOffline", Action::Retry),
        "VERSION_TOO_OLD" => ("versionTooOld", Action::Reinstall),
        // The address the member typed, checked by the app before the login.
        "BAD_ADDRESS" => ("badAddress", Action::Retry),
        "UNREACHABLE" => ("serverUnreachable", Action::Retry),
        // Asked of the server's computer something only a member's may do, such as removing Gomfeed.
        "NOT_FOR_SERVER" => ("notForServer", Action::CopyDetails),
        // Asked of a member's computer what only the server's has, such as the agent's own window.
        "SERVER_ONLY" => ("serverOnly", Action::CopyDetails),
        _ => ("internal", Action::CopyDetails),
    }
}

/// What this computer is for: a member's agent that connects to a Gomfeed run elsewhere, or the whole
/// Gomfeed server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Member,
    Server,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Screen {
    ChooseRole,
    /// The member wizard; it also asks to be moved to Applications first.
    Member,
    Server,
    /// The server's computer's own agent, in a window of its own: the member window's tabs.
    Agent,
}

/// The screen a window opens on. A computer that already has the agent is asked too: the server's own
/// computer can read social networks for it as well, in the agent's window.
pub fn screen(role: Option<Role>, in_applications: bool, agent_window: bool) -> Screen {
    if agent_window {
        return Screen::Agent;
    }
    if !in_applications {
        return Screen::Member;
    }
    match role {
        Some(Role::Server) => Screen::Server,
        Some(Role::Member) => Screen::Member,
        None => Screen::ChooseRole,
    }
}

/// The message key and the one action for an error of the server on this computer.
pub fn explain_server(code: &str) -> (&'static str, Action) {
    match code {
        "DOWNLOAD" => ("serverDownload", Action::Retry),
        "BAD_ARCHIVE" | "BAD_INDEX" | "BAD_SIGNATURE" => ("serverBadPayload", Action::Retry),
        "NO_PAYLOAD" => ("serverNoPayload", Action::CopyDetails),
        "PORT_IN_USE" => ("serverPortInUse", Action::Retry),
        "POSTGRES_INIT" | "POSTGRES_START" => ("serverDatabase", Action::Retry),
        "PRESTART" => ("serverPrepare", Action::Retry),
        "HUB_START" | "WEB_START" => ("serverStart", Action::Retry),
        "PATH_NOT_ASCII" => ("serverPath", Action::CopyDetails),
        "TRANSLOCATED" => ("serverTranslocated", Action::CopyDetails),
        "DATA_DIR" | "SECRETS" | "IO" => ("serverFiles", Action::CopyDetails),
        "DIAGNOSTICS" => ("diagnosticsSave", Action::Retry),
        "BUSY" => ("busy", Action::Retry),
        "APP_TOO_OLD" => ("serverAppTooOld", Action::CopyDetails),
        "NO_UPDATE" => ("serverNoUpdate", Action::Retry),
        "UPDATE_FAILED" => ("serverUpdateFailed", Action::CopyDetails),
        "ROLLBACK_FAILED" => ("serverRollbackFailed", Action::CopyDetails),
        "RESTORE_FAILED" => ("serverRestoreFailed", Action::CopyDetails),
        "PG_MAJOR" => ("serverPgMajor", Action::CopyDetails),
        "LOW_DISK" => ("serverLowDisk", Action::CopyDetails),
        "MAINTENANCE_PENDING" => ("serverMaintenancePending", Action::CopyDetails),
        "NO_BACKUP" => ("serverNoBackup", Action::CopyDetails),
        "BACKUP_FAILED" => ("serverBackupFailed", Action::CopyDetails),
        "BACKUP_FOLDER" => ("serverBackupFolder", Action::CopyDetails),
        "BACKUP_PASSWORD" => ("serverBackupPassword", Action::Retry),
        "BACKUP_PASSWORD_NEEDED" => ("serverBackupPasswordNeeded", Action::Retry),
        "BACKUP_CORRUPT" => ("serverBackupCorrupt", Action::CopyDetails),
        "BACKUP_FORMAT" => ("serverBackupCorrupt", Action::CopyDetails),
        "BACKUP_NEWER" => ("serverBackupNewer", Action::CopyDetails),
        "BACKUP_IN_USE" => ("serverBackupInUse", Action::CopyDetails),
        "BACKUP_SETTINGS" => ("serverBackupSettings", Action::Retry),
        "NO_BACKUP_FOLDER" => ("serverNoBackupFolder", Action::Retry),
        "DOCKER_KEYS" => ("serverDockerKeys", Action::Retry),
        "DOCKER_PICK" => ("serverDockerPick", Action::Retry),
        "AUTOSTART" => ("serverAutostart", Action::Retry),
        "DOCKER_KEK_FILE" => ("serverDockerKeyFile", Action::Retry),
        "NOT_RUNNING" => ("serverNotRunning", Action::Retry),
        "CONFIRM" => ("serverConfirm", Action::Retry),
        "TAILSCALE" => ("serverTailscale", Action::CopyDetails),
        "SHARE_TIMEOUT" => ("serverShareTimeout", Action::Retry),
        "SHARE_LOST" => ("serverShareLost", Action::Retry),
        "SHARE_BROKEN" => ("serverShareBroken", Action::CopyDetails),
        "SHARE_NOT_ALLOWED" => ("serverShareNotAllowed", Action::Retry),
        "INTEGRATIONS" => ("serverIntegrationsFile", Action::CopyDetails),
        "CONFIG_CHECK" => ("serverConfigCheck", Action::CopyDetails),
        "INTEGRATIONS_UNDONE" => ("serverIntegrationsUndone", Action::CopyDetails),
        "INTEGRATIONS_UNDO_FAILED" => ("serverIntegrationsUndoFailed", Action::CopyDetails),
        "ACCOUNT_NOT_FOUND" => ("serverAccountNotFound", Action::Retry),
        "HUB_COMMAND" => ("serverHubCommand", Action::CopyDetails),
        "ENV_FILE" => ("serverEnvFile", Action::Retry),
        _ => ("internal", Action::CopyDetails),
    }
}

/// Every code the server's start and upkeep can fail with, for the test that each one has its words.
#[cfg(test)]
pub const SERVER_CODES: &[&str] = &[
    "DIAGNOSTICS",
    "NO_UPDATE",
    "DOWNLOAD",
    "BAD_ARCHIVE",
    "BAD_INDEX",
    "BAD_SIGNATURE",
    "NO_PAYLOAD",
    "PORT_IN_USE",
    "POSTGRES_INIT",
    "POSTGRES_START",
    "PRESTART",
    "HUB_START",
    "WEB_START",
    "PATH_NOT_ASCII",
    "TRANSLOCATED",
    "DATA_DIR",
    "SECRETS",
    "IO",
    "APP_TOO_OLD",
    "UPDATE_FAILED",
    "ROLLBACK_FAILED",
    "RESTORE_FAILED",
    "PG_MAJOR",
    "LOW_DISK",
    "MAINTENANCE_PENDING",
    "NO_BACKUP",
    "BACKUP_FAILED",
    "BACKUP_FOLDER",
    "BACKUP_PASSWORD",
    "BACKUP_PASSWORD_NEEDED",
    "BACKUP_CORRUPT",
    "BACKUP_FORMAT",
    "BACKUP_NEWER",
    "BACKUP_IN_USE",
    "BACKUP_SETTINGS",
    "NO_BACKUP_FOLDER",
    "DOCKER_KEYS",
    "DOCKER_PICK",
    "AUTOSTART",
    "DOCKER_KEK_FILE",
    "NOT_RUNNING",
    "CONFIRM",
    "TAILSCALE",
    "SHARE_TIMEOUT",
    "SHARE_LOST",
    "SHARE_BROKEN",
    "SHARE_NOT_ALLOWED",
    "INTEGRATIONS",
    "CONFIG_CHECK",
    "INTEGRATIONS_UNDONE",
    "INTEGRATIONS_UNDO_FAILED",
    "ACCOUNT_NOT_FOUND",
    "HUB_COMMAND",
    "ENV_FILE",
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::{Check, CheckStatus, ProfileState};

    fn status(logged_in: bool, running: bool, chrome_profile: bool) -> AgentStatus {
        AgentStatus {
            logged_in,
            version: "0.2.0".into(),
            agent_id: None,
            workspace_id: None,
            hub_url: Some("https://gomfeed.example.com".into()),
            running,
            pid: None,
            writes: false,
            data_dir: None,
            local_dir: None,
            logs_dir: None,
            profiles: if logged_in {
                vec![ProfileState {
                    name: "Default".into(),
                    chrome_profile,
                }]
            } else {
                vec![]
            },
            pending: None,
            autostart: None,
        }
    }

    fn login(networks: Option<&[&str]>) -> ProfileLogin {
        ProfileLogin {
            name: "Default".into(),
            window_open: networks.is_some(),
            networks: networks.map(|n| n.iter().map(|s| s.to_string()).collect()),
        }
    }

    fn doctor(checks: &[(&str, CheckStatus, &str)], profiles: Vec<ProfileLogin>) -> Doctor {
        Doctor {
            checks: checks
                .iter()
                .map(|(n, s, d)| Check {
                    name: n.to_string(),
                    status: *s,
                    detail: d.to_string(),
                })
                .collect(),
            profiles,
        }
    }

    #[test]
    fn tray_follows_install_login_networks_then_running() {
        assert_eq!(
            tray_state(Verdict::Missing, None, None),
            TrayState::NotInstalled
        );
        assert_eq!(
            tray_state(Verdict::TooOld, None, None),
            TrayState::NeedsUpdate
        );
        assert_eq!(tray_state(Verdict::Current, None, None), TrayState::Unknown);
        assert_eq!(
            tray_state(Verdict::Current, Some(&status(false, false, false)), None),
            TrayState::NeedGomfeedLogin
        );
        assert_eq!(
            tray_state(Verdict::Current, Some(&status(true, true, false)), None),
            TrayState::NeedNetworkLogin
        );
        assert_eq!(
            tray_state(Verdict::Older, Some(&status(true, true, true)), None),
            TrayState::Running
        );
        assert_eq!(
            tray_state(Verdict::Current, Some(&status(true, false, true)), None),
            TrayState::Paused
        );
    }

    #[test]
    fn tray_reads_the_last_doctor() {
        let s = status(true, true, true);
        let revoked = doctor(
            &[(
                "credentials",
                CheckStatus::Fail,
                "rejected: the agent was revoked; run `gomfeed login --force`",
            )],
            vec![],
        );
        assert_eq!(
            tray_state(Verdict::Current, Some(&s), Some(&revoked)),
            TrayState::NeedGomfeedLogin
        );
        let offline = doctor(
            &[("credentials", CheckStatus::Fail, "fetch failed")],
            vec![],
        );
        assert_eq!(
            tray_state(Verdict::Current, Some(&s), Some(&offline)),
            TrayState::Running
        );
        let logged_out_window = doctor(&[("hub", CheckStatus::Ok, "")], vec![login(Some(&[]))]);
        assert_eq!(
            tray_state(Verdict::Current, Some(&s), Some(&logged_out_window)),
            TrayState::NeedNetworkLogin
        );
        // A closed window says nothing about the networks.
        let closed = doctor(&[("hub", CheckStatus::Ok, "")], vec![login(None)]);
        assert_eq!(
            tray_state(Verdict::Current, Some(&s), Some(&closed)),
            TrayState::Running
        );
        // Another failing check is shown by the wizard, not the tray line.
        let chrome = doctor(&[("chrome", CheckStatus::Fail, "")], vec![]);
        assert_eq!(
            tray_state(Verdict::Current, Some(&s), Some(&chrome)),
            TrayState::Running
        );
    }

    fn facts<'a>(
        verdict: Verdict,
        status: Option<&'a AgentStatus>,
        first: Option<&'a ProfileLogin>,
    ) -> Facts<'a> {
        Facts {
            in_applications: true,
            chrome_found: true,
            verdict,
            status,
            first_profile: first,
            networks_skipped: false,
            local_hub: None,
        }
    }

    #[test]
    fn the_server_s_agent_logs_in_to_this_computer_s_gomfeed() {
        let elsewhere = status(true, true, true);
        let seen = login(Some(&["Facebook"]));
        let mut f = facts(Verdict::Current, Some(&elsewhere), Some(&seen));
        assert_eq!(next_step(&f), Step::Done);
        f.local_hub = Some("http://127.0.0.1:51234");
        assert_eq!(next_step(&f), Step::Login);
        let mut here = status(true, true, true);
        here.hub_url = Some("http://127.0.0.1:51234/".into());
        f.status = Some(&here);
        assert_eq!(next_step(&f), Step::Done);
        // The web app moved to another port: the agent logs in again.
        f.local_hub = Some("http://127.0.0.1:51300");
        assert_eq!(next_step(&f), Step::Login);
    }

    #[test]
    fn address_errors_say_what_to_fix() {
        assert_eq!(
            explain("BAD_INPUT", "no Gomfeed address is built into this agent"),
            ("needAddress", Action::Retry)
        );
        assert_eq!(
            explain("BAD_INPUT", "unknown option --json"),
            ("engineMismatch", Action::Reinstall)
        );
        assert_eq!(explain("BAD_ADDRESS", "x"), ("badAddress", Action::Retry));
        assert_eq!(
            explain("UNREACHABLE", "x"),
            ("serverUnreachable", Action::Retry)
        );
    }

    #[test]
    fn fresh_computer_walks_every_step() {
        let mut f = facts(Verdict::Missing, None, None);
        f.in_applications = false;
        assert_eq!(next_step(&f), Step::MoveToApplications);
        f.in_applications = true;
        f.chrome_found = false;
        assert_eq!(next_step(&f), Step::Chrome);
        f.chrome_found = true;
        assert_eq!(next_step(&f), Step::Install);
        let out = status(false, false, false);
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&out), None)),
            Step::Login
        );
        let fresh = status(true, false, false);
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&fresh), None)),
            Step::Networks
        );
        let seen = login(Some(&["Facebook"]));
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&fresh), Some(&seen))),
            Step::Finish
        );
        let running = status(true, true, true);
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&running), Some(&seen))),
            Step::Done
        );
    }

    #[test]
    fn old_engines_update_first() {
        assert_eq!(
            next_step(&facts(Verdict::TooOld, None, None)),
            Step::Install
        );
        // An engine that answers no status (broken) is reinstalled.
        assert_eq!(
            next_step(&facts(Verdict::Current, None, None)),
            Step::Install
        );
    }

    #[test]
    fn a_cli_installed_agent_lands_on_done() {
        // Set up earlier with `gomfeed setup`: running, profile made, window closed (networks unknown).
        let running = status(true, true, true);
        let closed = login(None);
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&running), Some(&closed))),
            Step::Done
        );
        assert_eq!(
            next_step(&facts(Verdict::Older, Some(&running), None)),
            Step::Done
        );
    }

    #[test]
    fn logged_in_without_networks_waits_unless_skipped() {
        let s = status(true, false, true);
        let empty = login(Some(&[]));
        let mut f = facts(Verdict::Current, Some(&s), Some(&empty));
        assert_eq!(next_step(&f), Step::Networks);
        f.networks_skipped = true;
        assert_eq!(next_step(&f), Step::Finish);
        // Paused after setup: the checks step starts it again.
        let seen = login(Some(&["X"]));
        assert_eq!(
            next_step(&facts(Verdict::Current, Some(&s), Some(&seen))),
            Step::Finish
        );
    }

    #[test]
    fn every_error_has_one_action() {
        assert_eq!(explain("NEED_LOGIN", ""), ("needLogin", Action::LoginAgain));
        assert_eq!(
            explain("NEED_SETUP", "config not found"),
            ("needSetup", Action::Reinstall)
        );
        assert_eq!(
            explain("NEED_SETUP", "Google Chrome is not installed"),
            ("needChrome", Action::InstallChrome)
        );
        assert_eq!(
            explain("NEED_SETUP", "the Gomfeed server is too old for this"),
            ("hubTooOld", Action::CopyDetails)
        );
        assert_eq!(
            explain("UPSTREAM_BROKEN", ""),
            ("upstreamBroken", Action::Retry)
        );
        assert_eq!(
            explain("BAD_INPUT", "unknown option '--json'").0,
            "engineMismatch"
        );
        assert_eq!(explain("WHATEVER", ""), ("internal", Action::CopyDetails));
    }

    /// The UI looks each key up in both language files.
    #[test]
    fn every_error_key_has_copy_in_both_languages() {
        let codes = [
            "NEED_LOGIN",
            "NEED_SETUP",
            "UPSTREAM_BROKEN",
            "TIMEOUT",
            "CANCELLED",
            "SPAWN_FAILED",
            "BAD_INPUT",
            "NOT_FOUND",
            "BROWSER_OFFLINE",
            "VERSION_TOO_OLD",
            "BAD_OUTPUT",
            "BAD_ADDRESS",
            "UNREACHABLE",
            "NOT_FOR_SERVER",
            "SERVER_ONLY",
        ];
        let cases = codes.iter().map(|c| (*c, "")).chain([
            ("NEED_SETUP", "Chrome"),
            ("BAD_INPUT", "no Gomfeed address"),
            ("NEED_SETUP", "the Gomfeed server is too old for this"),
        ]);
        for lang in [
            include_str!("../../ui/i18n/vi.json"),
            include_str!("../../ui/i18n/en.json"),
        ] {
            let v: serde_json::Value = serde_json::from_str(lang).unwrap();
            for (code, message) in cases.clone() {
                let key = explain(code, message).0;
                // Only a code the app does not know yet falls back to the general words.
                assert_ne!(key, "internal", "{code}");
                assert!(v["errors"][key].is_string(), "errors.{key} missing");
            }
            assert!(v["errors"]["internal"].is_string());
        }
        assert_eq!(explain("X", ""), ("internal", Action::CopyDetails));
    }

    #[test]
    fn a_computer_is_asked_its_role_once() {
        assert_eq!(screen(None, true, false), Screen::ChooseRole);
        assert_eq!(screen(Some(Role::Server), true, false), Screen::Server);
        assert_eq!(screen(Some(Role::Member), true, false), Screen::Member);
        // The disk image only asks to be moved, whatever was chosen.
        assert_eq!(screen(Some(Role::Server), false, false), Screen::Member);
        assert_eq!(screen(None, false, false), Screen::Member);
        // The server's window for its own agent shows the agent, whatever the role question says.
        assert_eq!(screen(Some(Role::Server), true, true), Screen::Agent);
    }

    #[test]
    fn every_server_error_has_its_own_words_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        for lang in Lang::ALL {
            let s = Strings::of(lang);
            for code in SERVER_CODES {
                let (key, _) = explain_server(code);
                assert_ne!(key, "internal", "{code}");
                let path = format!("errors.{key}");
                assert_ne!(s.get(&path), path, "{code} in {lang:?}");
            }
        }
        assert_eq!(
            explain_server("SOMETHING_NEW"),
            ("internal", Action::CopyDetails)
        );
    }
}
