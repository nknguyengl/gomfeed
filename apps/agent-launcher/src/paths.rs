//! Per-user directories, computed exactly like `apps/agent/src/paths.ts`.
//! Paths are handled as strings in the target platform's style (`path.win32` / `path.posix`),
//! so the same vectors can be checked on any host.
use std::collections::BTreeMap;

pub const APP_DIR_NAME: &str = "gomfeed-agent";
pub const UPDATES_DIR_NAME: &str = "updates";
pub const ENV_HOME_OVERRIDE: &str = "GOMFEED_AGENT_HOME";

/// Inputs of the path computation; `platform` is Node's `process.platform`.
pub struct PathEnv<'a> {
    pub platform: &'a str,
    pub home: &'a str,
    pub cwd: &'a str,
    pub env: &'a BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDirs {
    /// Config, credentials, journal, logs (roaming on Windows).
    pub data_dir: String,
    /// Large per-machine state: update directory and the agent's Chrome profiles (never roaming).
    pub local_dir: String,
    /// `U`: downloaded versions and the launcher's pointer and state files.
    pub updates_dir: String,
}

impl PathEnv<'_> {
    fn var(&self, name: &str) -> Option<&str> {
        self.env
            .get(name)
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
    }

    fn win(&self) -> bool {
        self.platform == "win32"
    }

    fn join(&self, parts: &[&str]) -> String {
        let sep = if self.win() { "\\" } else { "/" };
        normalize(&parts.join(sep), self.win())
    }

    /// `path.resolve(p)`: relative paths are taken from `cwd`.
    fn resolve(&self, p: &str) -> String {
        if is_absolute(p, self.win()) {
            normalize(p, self.win())
        } else {
            self.join(&[self.cwd, p])
        }
    }
}

pub fn dirs_for(e: &PathEnv<'_>) -> AgentDirs {
    let (data_dir, local_dir) = if let Some(over) = e.var(ENV_HOME_OVERRIDE) {
        let d = e.resolve(over);
        (d.clone(), d)
    } else if e.platform == "darwin" {
        let d = e.join(&[e.home, "Library", "Application Support", APP_DIR_NAME]);
        (d.clone(), d)
    } else if e.win() {
        let roaming = e
            .var("APPDATA")
            .map(str::to_owned)
            .unwrap_or_else(|| e.join(&[e.home, "AppData", "Roaming"]));
        let local = e
            .var("LOCALAPPDATA")
            .map(str::to_owned)
            .unwrap_or_else(|| e.join(&[e.home, "AppData", "Local"]));
        (
            e.join(&[&roaming, APP_DIR_NAME]),
            e.join(&[&local, APP_DIR_NAME]),
        )
    } else {
        let base = e
            .var("XDG_DATA_HOME")
            .map(str::to_owned)
            .unwrap_or_else(|| e.join(&[e.home, ".local", "share"]));
        let d = e.join(&[&base, APP_DIR_NAME]);
        (d.clone(), d)
    };
    let updates_dir = e.join(&[&local_dir, UPDATES_DIR_NAME]);
    AgentDirs {
        data_dir,
        local_dir,
        updates_dir,
    }
}

/// Directories for the running process, from its real environment.
pub fn current_dirs() -> Result<AgentDirs, String> {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let env: BTreeMap<String, String> = [
        ENV_HOME_OVERRIDE,
        "APPDATA",
        "LOCALAPPDATA",
        "XDG_DATA_HOME",
    ]
    .into_iter()
    .filter_map(|k| std::env::var(k).ok().map(|v| (k.to_owned(), v)))
    .collect();
    // Node's os.homedir(): USERPROFILE on Windows, HOME elsewhere.
    let home_var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let home = std::env::var(home_var)
        .ok()
        .filter(|h| !h.trim().is_empty())
        .ok_or_else(|| format!("{home_var} is not set"))?;
    let cwd =
        std::env::current_dir().map_err(|e| format!("cannot read the working directory: {e}"))?;
    let cwd = cwd
        .to_str()
        .ok_or("working directory is not UTF-8")?
        .to_owned();
    Ok(dirs_for(&PathEnv {
        platform,
        home: &home,
        cwd: &cwd,
        env: &env,
    }))
}

fn is_sep(c: char, win: bool) -> bool {
    c == '/' || (win && c == '\\')
}

fn drive_prefix(p: &str) -> Option<&str> {
    let b = p.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| &p[..2])
}

fn is_absolute(p: &str, win: bool) -> bool {
    if win {
        let rest = drive_prefix(p).map_or(p, |d| &p[d.len()..]);
        // `C:foo` is drive-relative, `\foo` is rooted on the current drive; Node calls the latter absolute.
        rest.starts_with(|c| is_sep(c, true))
    } else {
        p.starts_with('/')
    }
}

/// `path.normalize` for the given style: collapses separators, `.` and `..`, drops a trailing separator.
fn normalize(p: &str, win: bool) -> String {
    let sep = if win { '\\' } else { '/' };
    let mut prefix = String::new();
    let mut rest = p;
    if win {
        if let Some(d) = drive_prefix(p) {
            prefix.push_str(d);
            rest = &p[2..];
        } else if p.len() > 2 && p.chars().take(2).all(|c| is_sep(c, true)) {
            // UNC: keep the leading `\\`.
            prefix.push('\\');
            rest = &p[1..];
        }
    }
    let rooted = rest.starts_with(|c| is_sep(c, win));
    let mut segs: Vec<&str> = Vec::new();
    for seg in rest.split(|c| is_sep(c, win)) {
        match seg {
            "" | "." => {}
            ".." => {
                if segs.last().is_some_and(|s| *s != "..") {
                    segs.pop();
                } else if !rooted {
                    segs.push("..");
                }
            }
            s => segs.push(s),
        }
    }
    let body = segs.join(&sep.to_string());
    match (rooted, body.is_empty()) {
        (true, _) => format!("{prefix}{sep}{body}"),
        (false, true) => {
            if prefix.is_empty() {
                ".".into()
            } else {
                prefix
            }
        }
        (false, false) => format!("{prefix}{body}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs(platform: &str, home: &str, vars: &[(&str, &str)]) -> AgentDirs {
        let env = vars
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        let cwd = if platform == "win32" {
            "C:\\work"
        } else {
            "/work"
        };
        dirs_for(&PathEnv {
            platform,
            home,
            cwd,
            env: &env,
        })
    }

    #[test]
    fn darwin_keeps_local_and_data_together() {
        let d = dirs("darwin", "/Users/a", &[]);
        assert_eq!(
            d.data_dir,
            "/Users/a/Library/Application Support/gomfeed-agent"
        );
        assert_eq!(d.local_dir, d.data_dir);
        assert_eq!(
            d.updates_dir,
            "/Users/a/Library/Application Support/gomfeed-agent/updates"
        );
    }

    #[test]
    fn windows_splits_roaming_and_local() {
        let d = dirs(
            "win32",
            "C:\\Users\\a",
            &[
                ("APPDATA", "C:\\Users\\a\\AppData\\Roaming"),
                ("LOCALAPPDATA", "C:\\Users\\a\\AppData\\Local"),
            ],
        );
        assert_eq!(d.data_dir, "C:\\Users\\a\\AppData\\Roaming\\gomfeed-agent");
        assert_eq!(d.local_dir, "C:\\Users\\a\\AppData\\Local\\gomfeed-agent");
        assert_eq!(
            d.updates_dir,
            "C:\\Users\\a\\AppData\\Local\\gomfeed-agent\\updates"
        );
        let fallback = dirs("win32", "C:\\Users\\a", &[("APPDATA", "  ")]);
        assert_eq!(
            fallback.data_dir,
            "C:\\Users\\a\\AppData\\Roaming\\gomfeed-agent"
        );
        assert_eq!(
            fallback.local_dir,
            "C:\\Users\\a\\AppData\\Local\\gomfeed-agent"
        );
    }

    #[test]
    fn override_sets_both_dirs_and_resolves() {
        let d = dirs(
            "darwin",
            "/Users/a",
            &[(ENV_HOME_OVERRIDE, "/tmp/x/../agent/")],
        );
        assert_eq!(
            (d.data_dir.as_str(), d.local_dir.as_str()),
            ("/tmp/agent", "/tmp/agent")
        );
        assert_eq!(d.updates_dir, "/tmp/agent/updates");
        assert_eq!(
            dirs("darwin", "/Users/a", &[(ENV_HOME_OVERRIDE, "rel")]).data_dir,
            "/work/rel"
        );
        assert_eq!(
            dirs("win32", "C:\\Users\\a", &[(ENV_HOME_OVERRIDE, "D:/agent")]).updates_dir,
            "D:\\agent\\updates"
        );
    }

    #[test]
    fn linux_uses_xdg() {
        assert_eq!(
            dirs("linux", "/home/a", &[]).data_dir,
            "/home/a/.local/share/gomfeed-agent"
        );
        assert_eq!(
            dirs("linux", "/home/a", &[("XDG_DATA_HOME", "/xdg")]).updates_dir,
            "/xdg/gomfeed-agent/updates"
        );
    }
}
