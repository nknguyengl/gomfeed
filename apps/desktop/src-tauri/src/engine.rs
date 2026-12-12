//! The engine is the agent the install scripts put on this computer (launcher, `gomfeed` CLI, daemon).
//! The app finds it by fixed paths, because a GUI app's PATH hides the user's bin folder,
//! and installs or updates it by running the same scripts members run by hand.
use crate::process::{self, Stream};
use crate::version;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The first engine with every command the app runs: `profile add|remove`, `auth logout --revoke`,
/// `login --revoke-previous --json` and the workspace name in `auth status --json` came in 0.1.10.
/// The release workflow refuses to build the app for a lower version.
pub const MIN_ENGINE: &str = "0.1.10";

/// How the engine was installed. The install scripts are the only channel; the window reads it to tell
/// "installed" from "not found".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Script,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Located {
    pub source: Source,
    pub exe: PathBuf,
}

/// Where the engine's CLI may be, in the order the app trusts them. `home` is the user's home folder
/// (macOS) and `local_app_data` is `%LOCALAPPDATA%` (Windows).
pub fn candidates(home: Option<&Path>, local_app_data: Option<&Path>) -> Vec<Located> {
    let mut out = Vec::new();
    if cfg!(target_os = "macos") {
        if let Some(home) = home {
            out.push(Located {
                source: Source::Script,
                exe: home.join("Library/Application Support/gomfeed-agent/app/gomfeed"),
            });
        }
    } else if cfg!(windows)
        && let Some(local) = local_app_data
    {
        out.push(Located {
            source: Source::Script,
            exe: local.join("gomfeed-agent").join("app").join("gomfeed.exe"),
        });
    }
    out
}

/// The first candidate that exists.
pub fn locate(candidates: Vec<Located>, exists: impl Fn(&Path) -> bool) -> Option<Located> {
    candidates.into_iter().find(|c| exists(&c.exe))
}

/// The agent's logs folder when no engine can say (`dataDir/logs`, GOMFEED_AGENT_HOME first).
pub fn default_logs_dir() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("GOMFEED_AGENT_HOME").filter(|h| !h.is_empty()) {
        return Some(PathBuf::from(home).join("logs"));
    }
    let data = if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?).join("gomfeed-agent")
    } else if cfg!(target_os = "macos") {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support/gomfeed-agent")
    } else {
        return None;
    };
    Some(data.join("logs"))
}

pub fn locate_here() -> Option<Located> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    locate(candidates(home.as_deref(), local.as_deref()), |p| {
        p.is_file()
    })
}

/// What the app should do about the engine it found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// Nothing installed: run the install script.
    Missing,
    /// Too old for the app (no `--json`): a script install must update first.
    TooOld,
    /// Works, but older than the app: offer "Update".
    Older,
    Current,
}

pub fn verdict(found: Option<(Source, &str)>, app_version: &str) -> Verdict {
    match found {
        None => Verdict::Missing,
        Some((Source::Script, v)) if version::is_below(v, MIN_ENGINE) => Verdict::TooOld,
        Some((_, v)) if version::is_below(v, app_version) => Verdict::Older,
        Some(_) => Verdict::Current,
    }
}

/// Why an install run failed, for a message the member can act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallFailure {
    /// Something else already sits where the script puts the `gomfeed` command.
    LinkConflict,
    Cancelled,
    /// Windows: a file of the engine is open in another gomfeed window.
    InUse,
    /// The download or its checksum failed.
    Download,
    Other,
}

pub fn classify_failure(log: &str) -> InstallFailure {
    if log.contains("is not the link this script made") {
        InstallFailure::LinkConflict
    } else if log.contains("is in use") || log.contains("a file in it is in use") {
        InstallFailure::InUse
    } else if log.contains("could not download")
        || log.contains("does not match SHA256SUMS")
        || log.contains("has no archive for")
        || log.contains("has no zip for")
    {
        InstallFailure::Download
    } else {
        InstallFailure::Other
    }
}

/// How long the install script may take: a slow connection fetches about 60 MB.
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Runs the bundled install script for `version`, calling `on_line` with each output line.
/// `script_dir` is the app's `install/` resource folder.
/// `slot` holds the script's pid while it runs, for the cancel button.
pub fn install(
    script_dir: &Path,
    version: &str,
    slot: &process::Slot,
    on_line: impl FnMut(Stream, &str),
) -> Result<(), (InstallFailure, String)> {
    let mut cmd = script_command(script_dir, false);
    cmd.env("GOMFEED_VERSION", version);
    process::own_group(&mut cmd);
    let out = process::run(
        cmd,
        INSTALL_TIMEOUT,
        |pid| *slot.lock().unwrap() = Some(pid),
        on_line,
    );
    let cancelled = slot.lock().unwrap().take().is_none();
    let out = out.map_err(|e| (InstallFailure::Other, e.to_string()))?;
    if out.code == Some(0) {
        return Ok(());
    }
    if cancelled && !out.timed_out {
        return Err((InstallFailure::Cancelled, String::new()));
    }
    let log = format!("{}{}", out.stdout, out.stderr);
    let tail = log
        .lines()
        .rev()
        .take(8)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    let failure = if out.timed_out {
        InstallFailure::Download
    } else {
        classify_failure(&log)
    };
    Err((failure, tail))
}

/// How long removing the engine may take: its background service finishes the current job first.
pub const UNINSTALL_TIMEOUT: Duration = Duration::from_secs(6 * 60);

/// Removes the engine with the bundled script (`--uninstall`): the program, its background service and
/// its PATH entry. The script never touches the agent's data. Returns the last lines on failure.
pub fn uninstall(script_dir: &Path, on_line: impl FnMut(Stream, &str)) -> Result<(), String> {
    let out = process::run(
        script_command(script_dir, true),
        UNINSTALL_TIMEOUT,
        |_| {},
        on_line,
    )
    .map_err(|e| e.to_string())?;
    if out.code == Some(0) {
        return Ok(());
    }
    if out.timed_out {
        return Err(format!(
            "the uninstall took longer than {} s",
            UNINSTALL_TIMEOUT.as_secs()
        ));
    }
    let log = format!("{}{}", out.stdout, out.stderr);
    let mut tail: Vec<&str> = log.lines().rev().take(8).collect();
    tail.reverse();
    Err(tail.join("\n"))
}

#[cfg(unix)]
fn script_command(script_dir: &Path, uninstall: bool) -> std::process::Command {
    let mut cmd = process::command("/bin/sh");
    cmd.arg(script_dir.join("install.sh"));
    if uninstall {
        cmd.arg("--uninstall");
    }
    cmd
}

#[cfg(windows)]
fn script_command(script_dir: &Path, uninstall: bool) -> std::process::Command {
    let system = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| "C:\\Windows".into());
    let mut cmd = process::command(
        system
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe"),
    );
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ]);
    cmd.arg(script_dir.join("install.ps1"));
    if uninstall {
        cmd.arg("-Uninstall");
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_script_install() {
        let home = Path::new("/Users/me");
        let list = candidates(Some(home), None);
        if cfg!(target_os = "macos") {
            let found = locate(list.clone(), |_| true).unwrap();
            assert_eq!(found.source, Source::Script);
            assert_eq!(
                found.exe,
                home.join("Library/Application Support/gomfeed-agent/app/gomfeed")
            );
        }
        assert_eq!(locate(list, |_| false), None);
    }

    #[test]
    fn decides_install_update_or_nothing() {
        assert_eq!(verdict(None, "0.2.0"), Verdict::Missing);
        assert_eq!(
            verdict(Some((Source::Script, "0.1.1")), "0.2.0"),
            Verdict::TooOld
        );
        assert_eq!(
            verdict(Some((Source::Script, "0.2.0")), "0.2.1"),
            Verdict::Older
        );
        assert_eq!(
            verdict(Some((Source::Script, "0.2.1")), "0.2.1"),
            Verdict::Current
        );
        assert_eq!(
            verdict(Some((Source::Script, "0.3.0")), "0.2.1"),
            Verdict::Current
        );
        assert_eq!(
            verdict(Some((Source::Script, "")), "0.2.1"),
            Verdict::TooOld
        );
    }

    #[test]
    fn the_uninstall_runs_the_bundled_script_with_its_flag() {
        let dir = Path::new("/app/install");
        let args = |uninstall| {
            script_command(dir, uninstall)
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        let (script, flag) = if cfg!(windows) {
            ("install.ps1", "-Uninstall")
        } else {
            ("install.sh", "--uninstall")
        };
        let removing = args(true);
        assert!(removing.iter().any(|a| a.ends_with(script)));
        assert_eq!(removing.last().map(String::as_str), Some(flag));
        assert!(!args(false).iter().any(|a| a == flag));
    }

    #[test]
    fn names_the_failures_a_member_can_fix() {
        assert_eq!(
            classify_failure(
                "install.sh: /usr/local/bin/gomfeed exists and is not the link this script made; move it away"
            ),
            InstallFailure::LinkConflict
        );
        assert_eq!(
            classify_failure("install.sh: could not download https://x/SHA256SUMS.txt"),
            InstallFailure::Download
        );
        assert_eq!(
            classify_failure("a.zip does not match SHA256SUMS.txt (got 1); nothing was installed"),
            InstallFailure::Download
        );
        assert_eq!(
            classify_failure(
                "C:\\a\\app is in use: close every gomfeed window and run the install again"
            ),
            InstallFailure::InUse
        );
        assert_eq!(classify_failure("something odd"), InstallFailure::Other);
    }
}
