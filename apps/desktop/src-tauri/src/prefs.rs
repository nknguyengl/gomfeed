//! The app's own choices, kept as `prefs.json` in its settings folder. A missing or unreadable file
//! gives the defaults, and a field this version does not know is ignored, so an older or newer
//! app reads the same file.
use crate::i18n::LangPref;
use crate::server::payload::Channel;
use crate::server::update::Policy;
use serde::{Deserialize, Serialize};
use std::path::Path;

const FILE: &str = "prefs.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Prefs {
    /// The app starts when the person logs in to the computer.
    pub open_at_login: bool,
    /// Closing the window leaves the app, and the server, running in the tray. Off: closing quits.
    pub keep_running: bool,
    /// The web app listens on the local network too, not only on this computer.
    pub lan_access: bool,
    /// Sharing that was on when the app quit turns on again when it starts. Off: each start begins
    /// with sharing off, still signed in to Tailscale.
    pub share_on_start: bool,
    /// Looks for a newer server once a day while the app runs.
    pub auto_check: bool,
    /// Downloads a newer server it found, without installing it.
    pub auto_download: bool,
    /// Installs a downloaded server while nobody uses it. Off: only the person installs one.
    pub auto_install: bool,
    /// Finished server releases only, or test releases too.
    pub channel: Channel,
    /// The language the app shows: the system's unless the person picked one.
    pub language: LangPref,
    /// Sends anonymous install statistics (`usage.rs`): on unless the person turns it off.
    pub usage_stats: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            open_at_login: true,
            keep_running: true,
            lan_access: false,
            share_on_start: true,
            auto_check: true,
            auto_download: false,
            auto_install: false,
            channel: Channel::Stable,
            language: LangPref::System,
            usage_stats: true,
        }
    }
}

impl Prefs {
    /// What the scheduler does about newer servers.
    pub fn update_policy(&self) -> Policy {
        Policy {
            auto_check: self.auto_check,
            auto_download: self.auto_download,
            auto_install: self.auto_install,
            channel: self.channel,
        }
    }

    /// The saved choices in `dir`, or the defaults.
    pub fn load(dir: &Path) -> Self {
        std::fs::read(dir.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Writes the choices to `dir`, whole or not at all: a crash mid-write leaves the old file.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let json = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        let tmp = dir.join(format!("{FILE}.tmp"));
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, dir.join(FILE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_opening_at_login_and_running_in_the_background_without_lan() {
        let dir = crate::server::test_dir("prefs-default");
        let prefs = Prefs::load(&dir);
        assert!(prefs.open_at_login && prefs.keep_running && !prefs.lan_access);
        assert!(prefs.share_on_start);
        assert!(prefs.auto_check && !prefs.auto_download && !prefs.auto_install);
        assert_eq!(prefs.channel, Channel::Stable);
        assert_eq!(prefs.language, LangPref::System);
        assert!(prefs.usage_stats);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(FILE), b"not json").unwrap();
        assert_eq!(Prefs::load(&dir), Prefs::default());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_saved_choices_and_ignores_unknown_fields() {
        let dir = crate::server::test_dir("prefs-save");
        let prefs = Prefs {
            open_at_login: false,
            keep_running: false,
            lan_access: true,
            share_on_start: false,
            auto_check: false,
            auto_download: true,
            auto_install: true,
            channel: Channel::Beta,
            language: LangPref::En,
            usage_stats: false,
        };
        prefs.save(&dir).unwrap();
        assert_eq!(Prefs::load(&dir), prefs);
        assert!(!dir.join("prefs.json.tmp").exists());
        std::fs::write(
            dir.join(FILE),
            br#"{"keepRunning":false,"someLaterChoice":true}"#,
        )
        .unwrap();
        let read = Prefs::load(&dir);
        assert!(read.open_at_login && !read.keep_running && !read.lan_access);
        assert!(
            read.share_on_start,
            "a file from before the choice keeps sharing on"
        );
        assert!(
            read.auto_check && !read.auto_install,
            "a file from before the choices checks and installs nothing on its own"
        );
        assert_eq!(
            read.language,
            LangPref::System,
            "a file from before the choice follows the system's language"
        );
        assert!(
            read.usage_stats,
            "a file from before the choice sends install statistics"
        );
        std::fs::write(dir.join(FILE), br#"{"lanAccess":true,"language":"vi-VN"}"#).unwrap();
        let read = Prefs::load(&dir);
        assert_eq!(read.language, LangPref::System);
        assert!(
            read.lan_access,
            "a language this version does not know keeps the other choices"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
