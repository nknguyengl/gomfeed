//! `U/launcher-state.json` and the one-line pointer files. Only the launcher writes these;
//! every write goes to a temporary file first and is renamed into place.
use crate::contract::STATE_FILE;
use crate::semver::is_agent_version;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

pub const STATE_SCHEMA: u64 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootFailures {
    pub version: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rollback {
    pub from: String,
    pub to: String,
    pub reason: String,
    /// ISO 8601 UTC; the agent acknowledges a report by writing this value to `U/rollback-ack`.
    pub at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LauncherState {
    pub bad: Vec<String>,
    pub boot_failures: Option<BootFailures>,
    pub last_rollback: Option<Rollback>,
}

impl LauncherState {
    pub fn is_bad(&self, v: &str) -> bool {
        self.bad.iter().any(|b| b == v)
    }

    pub fn mark_bad(&mut self, v: &str) {
        if !self.is_bad(v) {
            self.bad.push(v.to_owned());
        }
    }

    pub fn from_json(doc: &Value) -> Self {
        let str_of = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        let bad = doc
            .get("bad")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|v| is_agent_version(v))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let boot_failures = doc.get("bootFailures").and_then(|b| {
            let version = str_of(b, "version").filter(|v| is_agent_version(v))?;
            let count = u32::try_from(b.get("count")?.as_u64()?).ok()?;
            Some(BootFailures { version, count })
        });
        let last_rollback = doc.get("lastRollback").and_then(|r| {
            Some(Rollback {
                from: str_of(r, "from")?,
                to: str_of(r, "to")?,
                reason: str_of(r, "reason")?,
                at: str_of(r, "at")?,
            })
        });
        Self {
            bad,
            boot_failures,
            last_rollback,
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "schema": STATE_SCHEMA,
            "bad": self.bad,
            "bootFailures": self.boot_failures.as_ref().map(|b| json!({ "version": b.version, "count": b.count })),
            "lastRollback": self.last_rollback.as_ref().map(|r| json!({ "from": r.from, "to": r.to, "reason": r.reason, "at": r.at })),
        })
    }

    /// A missing or unreadable state is treated as empty: it only ever narrows choices, so losing it
    /// can at worst retry a bad version, never run an unverified one.
    pub fn load(dir: &Path) -> Self {
        match fs::read(dir.join(STATE_FILE)) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
                .map(|d| Self::from_json(&d))
                .unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self, dir: &Path) -> io::Result<()> {
        let mut bytes = serde_json::to_vec_pretty(&self.to_json()).map_err(io::Error::other)?;
        bytes.push(b'\n');
        write_atomic(dir, STATE_FILE, &bytes)
    }
}

/// Reads a pointer file. `Ok(None)` when absent; an error when present but not a valid version name.
pub fn read_pointer(dir: &Path, name: &str) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join(name)) {
        Ok(s) => {
            let v = s.trim();
            if is_agent_version(v) {
                Ok(Some(v.to_owned()))
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("{name} holds an invalid version {v:?}"),
                ))
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn write_pointer(dir: &Path, name: &str, version: &str) -> io::Result<()> {
    write_atomic(dir, name, format!("{version}\n").as_bytes())
}

pub fn remove_file_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Write-then-rename so a crash never leaves a half-written file.
fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".{name}.tmp-{}", std::process::id()));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, dir.join(name)).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("launcher-state-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn round_trips_and_tolerates_garbage() {
        let d = tmp("roundtrip");
        assert_eq!(LauncherState::load(&d), LauncherState::default());
        let mut s = LauncherState {
            boot_failures: Some(BootFailures {
                version: "1.0.0".into(),
                count: 2,
            }),
            ..Default::default()
        };
        s.mark_bad("1.1.0");
        s.mark_bad("1.1.0");
        s.last_rollback = Some(Rollback {
            from: "1.1.0".into(),
            to: "1.0.0".into(),
            reason: "r".into(),
            at: "2026-01-01T00:00:00Z".into(),
        });
        s.save(&d).unwrap();
        assert_eq!(LauncherState::load(&d), s);
        let doc: Value = serde_json::from_slice(&fs::read(d.join(STATE_FILE)).unwrap()).unwrap();
        assert_eq!(doc["schema"], 1);
        assert_eq!(doc["bad"], json!(["1.1.0"]));
        fs::write(d.join(STATE_FILE), b"{not json").unwrap();
        assert_eq!(LauncherState::load(&d), LauncherState::default());
        fs::write(
            d.join(STATE_FILE),
            br#"{"bad":["../x","1.0.0",3],"bootFailures":{"version":"1.0.0","count":-1}}"#,
        )
        .unwrap();
        assert_eq!(
            LauncherState::load(&d),
            LauncherState {
                bad: vec!["1.0.0".into()],
                ..Default::default()
            }
        );
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn pointers_reject_invalid_names() {
        let d = tmp("pointers");
        assert_eq!(read_pointer(&d, "current").unwrap(), None);
        write_pointer(&d, "current", "1.2.3").unwrap();
        assert_eq!(
            read_pointer(&d, "current").unwrap().as_deref(),
            Some("1.2.3")
        );
        fs::write(d.join("current"), "../../etc\n").unwrap();
        assert!(read_pointer(&d, "current").is_err());
        fs::remove_dir_all(&d).unwrap();
    }
}
