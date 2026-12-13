//! The commands the wizard window may call. Each takes nothing or an enum, never a command line or a
//! path: what runs and what opens is decided here. The one URL, the Gomfeed address a member types,
//! is made an https (or this computer's) origin and checked to be a Gomfeed before the agent gets it.
use crate::address;
use crate::app::{self, App, UiError};
use crate::cli::{Check, CliError, DaemonAction, ProfileLogin};
use crate::engine::{self, InstallFailure, Source, Verdict};
use crate::i18n::Lang;
use crate::server::remote;
use crate::state::{self, Action, Facts, Step};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

type AppState<'a> = State<'a, Arc<App>>;

/// Runs blocking work off the main thread.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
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
    /// The Gomfeed the agent is logged in to, or was last.
    pub hub_url: Option<String>,
    /// In the server role, the Gomfeed this computer runs: the agent logs in to it, no address asked.
    pub local_hub: Option<String>,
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
        let local_hub = local_hub(&app);
        let facts = Facts {
            in_applications: app.in_applications,
            chrome_found: app::chrome_found(),
            verdict: snap.verdict,
            status: snap.status.as_ref(),
            first_profile: profile_login.as_ref(),
            networks_skipped,
            local_hub: local_hub.as_deref(),
        };
        let step = state::next_step(&facts);
        WizardState {
            lang: app.lang(),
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
            hub_url: snap.status.as_ref().and_then(|s| s.hub_url.clone()),
            local_hub,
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

/// The Gomfeed this computer runs, in the server role, once it answers.
fn local_hub(app: &App) -> Option<String> {
    if app.is_server() { app.hub_url() } else { None }
}

/// Where the server's own agent logs in: the Gomfeed this computer runs, with the approval page at the
/// public address while it works, whose sign-in cookie the browser keeps; the agent still talks to the
/// hub on this computer. None on a member's computer; an error while the server does not answer.
pub(crate) struct LocalLogin {
    pub url: String,
    pub web_url: Option<String>,
}

pub(crate) fn local_login(app: &App) -> Result<Option<LocalLogin>, UiError> {
    if !app.is_server() {
        return Ok(None);
    }
    let Some(url) = local_hub(app) else {
        return Err(UiError::from(CliError::new(
            "UNREACHABLE",
            "Gomfeed is not running on this computer",
        )));
    };
    let web_url = app.server.as_ref().and_then(|s| s.shared_origin());
    Ok(Some(LocalLogin { url, web_url }))
}

/// `gomfeed login`: the agent opens the approval page; its address is sent as `login-url` and kept for
/// "open the page again". A member's agent logs in to the address typed (none: the one built into the
/// agent); the server's to this computer's Gomfeed, replacing a login to another one.
#[tauri::command]
pub async fn login(
    handle: AppHandle,
    state: AppState<'_>,
    url: Option<String>,
) -> Result<(), UiError> {
    let app = state.inner().clone();
    let _busy = app.begin()?;
    let result = blocking(move || {
        let Some(found) = engine::locate_here() else {
            return Err(UiError::from(CliError::new(
                "NEED_SETUP",
                "gomfeed is not installed",
            )));
        };
        // A login there already is gets replaced: on the server, one to another Gomfeed; on a member's
        // computer, one the hub revoked ("log in again").
        let force = replaces_login(app.last().as_ref());
        let (target, web) = match local_login(&app)? {
            Some(local) => (Some(local.url), local.web_url),
            None => match url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
                Some(typed) => {
                    let origin = address::normalize(typed)?;
                    address::probe(&origin)?;
                    (Some(origin), None)
                }
                None => (None, None),
            },
        };
        app.set_login_url(None);
        let cli = app.cli(&found);
        let res = cli.login(target.as_deref(), web.as_deref(), force, |url| {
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

/// Whether a login must pass `--force`: the agent is logged in already, so the new login replaces it.
fn replaces_login(snap: Option<&app::Snapshot>) -> bool {
    snap.and_then(|s| s.status.as_ref())
        .is_some_and(|s| s.logged_in)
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
    /// The tailnet's computers in Tailscale's admin pages, where a key is renewed.
    TailscaleAdmin,
    /// The page the sharing step needs: Tailscale's sign-in, the approval, the tailnet's computers.
    ShareLink,
    /// How to get the key of a connected service, in the app's documentation.
    Guide(Guide),
}

/// A part of the documentation on the server's connected services and accounts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Guide {
    Youtube,
    Mail,
    Llm,
    Firecrawl,
    Serper,
    Accounts,
    /// What the anonymous install statistics send, and how to turn them off.
    UsageStats,
}

/// Where the guides are published, Vietnamese at `/docs`, English at `/en/docs`.
const GUIDES: &str = "https://gomfeed.com";

impl Guide {
    /// The guide's page and section on gomfeed.com, in the language the app shows.
    pub fn url(self, lang: Lang) -> String {
        let page = match self {
            Self::Youtube => "/service-keys#youtube",
            Self::Mail => "/service-keys#mail",
            Self::Llm => "/service-keys#ai-for-the-whole-server",
            Self::Firecrawl => "/service-keys#reading-websites-firecrawl",
            Self::Serper => "/service-keys#finding-groups-on-google-serper",
            Self::Accounts => "/accounts",
            Self::UsageStats => "#install-statistics",
        };
        let prefix = match lang {
            Lang::Vi => "",
            Lang::En => "/en",
        };
        format!("{GUIDES}{prefix}/docs/desktop{page}")
    }
}

#[tauri::command]
pub fn open_link(state: AppState<'_>, kind: LinkKind) -> bool {
    match kind {
        LinkKind::Hub => state.open_address().map(|u| app::open_url(&u)).is_some(),
        LinkKind::ChromeDownload => {
            app::open_url(app::CHROME_DOWNLOAD);
            true
        }
        LinkKind::Logs => state.logs_dir().map(|d| app::open_folder(&d)).is_some(),
        LinkKind::TailscaleAdmin => {
            app::open_url(remote::MACHINES);
            true
        }
        LinkKind::ShareLink => state
            .server
            .as_ref()
            .and_then(|s| s.share().link)
            .map(|u| app::open_url(&u))
            .is_some(),
        LinkKind::Guide(guide) => {
            app::open_url(&guide.url(state.lang()));
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::AgentStatus;

    #[test]
    fn the_servers_agent_logs_in_only_to_the_gomfeed_on_this_computer() {
        let dir = crate::server::test_dir("local-login");
        let app = App::new("0.2.0".into(), std::path::PathBuf::new(), true).with_settings(
            dir.clone(),
            Err(crate::server::ServerError::new("IO", "none in tests")),
        );
        // A member's agent logs in wherever it is told: nothing is fixed here.
        assert!(local_login(&app).unwrap().is_none());
        // The server's, while its Gomfeed does not answer, is refused rather than sent elsewhere.
        app.set_role(state::Role::Server).unwrap();
        let refused = local_login(&app).err().expect("no Gomfeed runs here");
        assert_eq!(refused.code, "UNREACHABLE");
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn snapshot(status: Option<&str>) -> app::Snapshot {
        app::Snapshot {
            located: None,
            engine_version: None,
            verdict: Verdict::Current,
            status: status.map(|s| crate::cli::parse_json::<AgentStatus>(s).unwrap()),
            error: None,
            tray: state::TrayState::Unknown,
        }
    }

    #[test]
    fn logging_in_again_replaces_a_revoked_login() {
        // The hub revoked the agent, yet it is still logged in here: "log in again" must replace it.
        let revoked = snapshot(Some(r#"{"loggedIn":true,"version":"0.1.10"}"#));
        assert!(replaces_login(Some(&revoked)));
        assert!(!replaces_login(Some(&snapshot(Some(
            r#"{"loggedIn":false,"version":"0.1.10"}"#
        )))));
        assert!(!replaces_login(Some(&snapshot(None))));
        assert!(!replaces_login(None));
    }

    #[test]
    fn the_window_names_a_guide_as_it_does_any_other_link() {
        let kind: LinkKind = serde_json::from_str(r#"{"guide":"llm"}"#).unwrap();
        assert!(matches!(kind, LinkKind::Guide(Guide::Llm)));
        assert!(matches!(
            serde_json::from_str::<LinkKind>(r#""logs""#).unwrap(),
            LinkKind::Logs
        ));
        assert_eq!(
            Guide::Llm.url(Lang::Vi),
            "https://gomfeed.com/docs/desktop/service-keys#ai-for-the-whole-server"
        );
        assert_eq!(
            Guide::Accounts.url(Lang::En),
            "https://gomfeed.com/en/docs/desktop/accounts"
        );
        assert_eq!(
            Guide::UsageStats.url(Lang::Vi),
            "https://gomfeed.com/docs/desktop#install-statistics"
        );
    }
}
