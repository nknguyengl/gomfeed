//! Anonymous install statistics: `app_installed` once per install and `app_uninstalled` once per
//! removal, sent to PostHog Cloud EU. Only a build that carries `GOMFEED_POSTHOG_KEY` sends anything,
//! and only while the person leaves `usage_stats` on. What goes out: a random id kept in `usage.json`,
//! the app version, the system and processor, the role, and how it was removed. Never an account,
//! address, host name or path.
use crate::prefs::Prefs;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// The windowless mode the Windows uninstaller runs: `--report-uninstall <via>`.
pub const ARG: &str = "--report-uninstall";
/// The only `via` the windowless mode sends; anything else is ignored.
pub const VIA_WINDOWS_UNINSTALLER: &str = "windows_uninstaller";
/// The in-app remove button.
pub const VIA_IN_APP: &str = "in_app";

const ENDPOINT: &str = "https://eu.i.posthog.com/i/v0/e/";
const FILE: &str = "usage.json";
/// The settings folder Tauri gives the app (`app_config_dir`), the same name on every system.
const APP_ID: &str = "com.gomfeed.desktop";
const TIMEOUT: Duration = Duration::from_secs(5);

/// One read-change-write of `usage.json` at a time inside this process.
static LOCK: Mutex<()> = Mutex::new(());

/// What this computer remembers between starts.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct State {
    /// Random, made when the first event is about to go out.
    id: Option<String>,
    /// `app_installed` got through and no removal was counted since.
    installed: bool,
}

/// The project key the release build was given; empty or missing sends nothing.
fn build_key() -> Option<&'static str> {
    option_env!("GOMFEED_POSTHOG_KEY").filter(|k| !k.trim().is_empty())
}

/// Counts this install, once: a failed send is tried again at the next start. Never blocks the caller
/// for longer than the send cap, and never fails it. `version` is the running app's (Tauri's package
/// info): a release build sets it at build time, so the one `package.json` names may be older.
pub fn report_installed(dir: &Path, version: &str, role: &str) {
    installed_with(dir, build_key(), version, role, &post);
}

/// Counts this removal, once even when the in-app button and the Windows uninstaller both run.
pub fn report_uninstalled(dir: &Path, version: &str, role: &str, via: &str) {
    uninstalled_with(dir, build_key(), version, role, via, &post);
}

/// The windowless mode: reads the settings folder the app uses, sends `app_uninstalled` and always
/// ends with 0, so an uninstaller never waits on it longer than the send cap or fails because of it.
pub fn run(args: &[String], version: &str) -> i32 {
    let via = args.first().map(String::as_str);
    if via == Some(VIA_WINDOWS_UNINSTALLER)
        && let Some(dir) = settings_dir()
    {
        let role = crate::app::saved_role(&dir);
        report_uninstalled(&dir, version, role_name(role), VIA_WINDOWS_UNINSTALLER);
    }
    0
}

/// The role as the events name it: not chosen yet is `none`.
pub fn role_name(role: Option<crate::state::Role>) -> &'static str {
    match role {
        Some(crate::state::Role::Server) => "server",
        Some(crate::state::Role::Member) => "member",
        None => "none",
    }
}

/// Where Tauri keeps the app's settings (`app_config_dir`), found without Tauri.
fn settings_dir() -> Option<PathBuf> {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    let base = if cfg!(windows) {
        PathBuf::from(var("APPDATA")?)
    } else if cfg!(target_os = "macos") {
        PathBuf::from(var("HOME")?).join("Library/Application Support")
    } else {
        var("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| var("HOME").map(|h| PathBuf::from(h).join(".config")))?
    };
    Some(base.join(APP_ID))
}

type SendFn<'a> = &'a dyn Fn(&Value) -> Result<(), String>;

fn installed_with(dir: &Path, key: Option<&str>, version: &str, role: &str, send: SendFn) -> bool {
    let Some(key) = key else { return false };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !Prefs::load(dir).usage_stats {
        return false;
    }
    let mut state = load(dir);
    if state.installed {
        return false;
    }
    // An id that cannot be kept would count this computer again at every start.
    let Some(id) = ensure_id(dir, &mut state) else {
        return false;
    };
    if send(&payload(key, "app_installed", &id, version, role, None)).is_err() {
        return false;
    }
    state.installed = true;
    let _ = save(dir, &state);
    true
}

fn uninstalled_with(
    dir: &Path,
    key: Option<&str>,
    version: &str,
    role: &str,
    via: &str,
    send: SendFn,
) -> bool {
    let Some(key) = key else { return false };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !Prefs::load(dir).usage_stats {
        return false;
    }
    let mut state = load(dir);
    let (true, Some(id)) = (state.installed, state.id.clone()) else {
        return false;
    };
    if send(&payload(
        key,
        "app_uninstalled",
        &id,
        version,
        role,
        Some(via),
    ))
    .is_err()
    {
        return false;
    }
    state.installed = false;
    let _ = save(dir, &state);
    true
}

/// The id kept in `usage.json`, made and saved the first time; `None` when it cannot be saved.
fn ensure_id(dir: &Path, state: &mut State) -> Option<String> {
    if let Some(id) = &state.id {
        return Some(id.clone());
    }
    let id = new_id();
    state.id = Some(id.clone());
    save(dir, state).ok()?;
    Some(id)
}

fn payload(
    key: &str,
    event: &str,
    id: &str,
    version: &str,
    role: &str,
    via: Option<&str>,
) -> Value {
    let mut properties = json!({
        "version": version,
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "role": role,
        "$process_person_profile": false,
        "$geoip_disable": true,
    });
    if let Some(via) = via {
        properties["via"] = json!(via);
    }
    json!({
        "api_key": key,
        "event": event,
        "distinct_id": id,
        "timestamp": jiff::Timestamp::now().to_string(),
        "properties": properties,
    })
}

/// Sends on its own thread and waits at most `TIMEOUT`: ureq's own timeout leaves out the name lookup,
/// which can hang on a broken network. A send still running then is left to finish or die with the
/// process.
fn post(body: &Value) -> Result<(), String> {
    let body = body.to_string();
    let (done, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let sent = ureq::AgentBuilder::new()
            .timeout(TIMEOUT)
            .build()
            .post(ENDPOINT)
            .set("Content-Type", "application/json")
            .send_string(&body)
            .map(|_| ())
            .map_err(|e| e.to_string());
        let _ = done.send(sent);
    });
    result
        .recv_timeout(TIMEOUT)
        .unwrap_or_else(|_| Err("timed out".into()))
}

/// A random UUID (version 4); a system without randomness falls back to the clock and process.
fn new_id() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        b = (nanos ^ ((std::process::id() as u128) << 64)).to_le_bytes();
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

fn load(dir: &Path) -> State {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Whole or not at all, like `Prefs::save`.
fn save(dir: &Path, state: &State) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let json = serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Sent(RefCell<Vec<Value>>);

    impl Sent {
        fn new() -> Self {
            Self(RefCell::new(Vec::new()))
        }
        fn ok(&self) -> impl Fn(&Value) -> Result<(), String> + '_ {
            |body| {
                self.0.borrow_mut().push(body.clone());
                Ok(())
            }
        }
        fn events(&self) -> Vec<String> {
            self.0
                .borrow()
                .iter()
                .map(|b| b["event"].as_str().unwrap().to_string())
                .collect()
        }
    }

    fn fail(_: &Value) -> Result<(), String> {
        Err("offline".into())
    }

    #[test]
    fn a_build_without_a_key_sends_nothing_and_writes_nothing() {
        let dir = crate::server::test_dir("usage-nokey");
        let sent = Sent::new();
        assert!(!installed_with(&dir, None, "1.2.3", "none", &sent.ok()));
        assert!(!uninstalled_with(
            &dir,
            None,
            "1.2.3",
            "member",
            VIA_IN_APP,
            &sent.ok()
        ));
        assert!(sent.events().is_empty());
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_switch_off_sends_nothing_and_makes_no_id() {
        let dir = crate::server::test_dir("usage-off");
        Prefs {
            usage_stats: false,
            ..Prefs::default()
        }
        .save(&dir)
        .unwrap();
        let sent = Sent::new();
        assert!(!installed_with(
            &dir,
            Some("k"),
            "1.2.3",
            "none",
            &sent.ok()
        ));
        assert!(sent.events().is_empty());
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_install_is_counted_once() {
        let dir = crate::server::test_dir("usage-once");
        let sent = Sent::new();
        assert!(installed_with(&dir, Some("k"), "1.2.3", "none", &sent.ok()));
        assert!(!installed_with(
            &dir,
            Some("k"),
            "1.2.3",
            "member",
            &sent.ok()
        ));
        assert_eq!(sent.events(), ["app_installed"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_send_is_tried_again_at_the_next_start_with_the_same_id() {
        let dir = crate::server::test_dir("usage-retry");
        assert!(!installed_with(&dir, Some("k"), "1.2.3", "none", &fail));
        let first = load(&dir);
        assert!(!first.installed && first.id.is_some());
        let sent = Sent::new();
        assert!(installed_with(&dir, Some("k"), "1.2.3", "none", &sent.ok()));
        assert_eq!(
            sent.0.borrow()[0]["distinct_id"].as_str(),
            first.id.as_deref()
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_id_that_cannot_be_kept_sends_nothing() {
        let base = crate::server::test_dir("usage-unwritable");
        // A file where the settings folder should be: nothing can be saved under it.
        let dir = base.join("blocked");
        std::fs::write(&dir, b"").unwrap();
        let sent = Sent::new();
        assert!(!installed_with(
            &dir,
            Some("k"),
            "1.2.3",
            "none",
            &sent.ok()
        ));
        assert!(sent.events().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_removal_without_a_counted_install_sends_nothing() {
        let dir = crate::server::test_dir("usage-noinstall");
        let sent = Sent::new();
        assert!(!uninstalled_with(
            &dir,
            Some("k"),
            "1.2.3",
            "member",
            VIA_IN_APP,
            &sent.ok()
        ));
        assert!(sent.events().is_empty());
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn install_remove_twice_and_install_again_keeps_one_id() {
        let dir = crate::server::test_dir("usage-cycle");
        let sent = Sent::new();
        installed_with(&dir, Some("k"), "1.2.3", "none", &sent.ok());
        uninstalled_with(&dir, Some("k"), "1.2.3", "member", VIA_IN_APP, &sent.ok());
        // The Windows uninstaller after the in-app button: already counted.
        uninstalled_with(
            &dir,
            Some("k"),
            "1.2.3",
            "member",
            VIA_WINDOWS_UNINSTALLER,
            &sent.ok(),
        );
        installed_with(&dir, Some("k"), "1.2.3", "member", &sent.ok());
        assert_eq!(
            sent.events(),
            ["app_installed", "app_uninstalled", "app_installed"]
        );
        let bodies = sent.0.borrow();
        let ids: Vec<&str> = bodies
            .iter()
            .map(|b| b["distinct_id"].as_str().unwrap())
            .collect();
        assert!(ids.iter().all(|id| *id == ids[0]));
        assert_eq!(bodies[1]["properties"]["via"], VIA_IN_APP);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_payload_says_nothing_about_the_person_or_the_computer() {
        let body = payload(
            "key",
            "app_uninstalled",
            "id-1",
            "1.2.3",
            "server",
            Some(VIA_IN_APP),
        );
        assert_eq!(body["api_key"], "key");
        assert_eq!(body["distinct_id"], "id-1");
        let props = body["properties"].as_object().unwrap();
        let mut keys: Vec<&str> = props.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "$geoip_disable",
                "$process_person_profile",
                "arch",
                "os",
                "role",
                "version",
                "via"
            ]
        );
        assert_eq!(props["$process_person_profile"], false);
        assert_eq!(props["$geoip_disable"], true);
        assert_eq!(props["version"], "1.2.3");
        let mut top: Vec<&str> = body
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        top.sort_unstable();
        assert_eq!(
            top,
            ["api_key", "distinct_id", "event", "properties", "timestamp"]
        );
    }

    #[test]
    fn ids_are_random_version_4_uuids() {
        let (a, b) = (new_id(), new_id());
        assert_ne!(a, b);
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "4");
        assert!(matches!(&a[19..20], "8" | "9" | "a" | "b"));
    }

    #[test]
    fn the_windowless_mode_ignores_an_unknown_via_and_always_ends_with_zero() {
        assert_eq!(run(&[], "1.2.3"), 0);
        assert_eq!(run(&["anything".into()], "1.2.3"), 0);
    }
}
