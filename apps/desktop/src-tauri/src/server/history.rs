//! The server versions this computer has run, kept as `history.json` in the data folder: one entry
//! each time the version in use changes, or its data is replaced. Before the first entry, the version
//! in use counts as installed when its payload folder was made.
use super::{Paths, ServerError, payload, secrets};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const FILE: &str = "history.json";
/// The most entries kept: the oldest go first.
const KEEP: usize = 100;

/// What changed the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    FirstInstall,
    Update,
    /// An update failed and the version before it was put back.
    Rollback,
    /// The data came from a Docker install.
    DockerImport,
    /// The data was replaced with a backup.
    Restore,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub version: String,
    /// When (RFC 3339).
    pub at: String,
    pub change: Change,
    /// The version before, for an update or a roll back.
    #[serde(default)]
    pub from: Option<String>,
}

fn file(paths: &Paths) -> PathBuf {
    paths.root.join(FILE)
}

/// The entries, newest first. Without a file: the version in use, installed when its folder was made.
pub fn list(paths: &Paths) -> Vec<Entry> {
    let current = payload::current_version(paths);
    let mut entries = read(paths).unwrap_or_else(|| first(paths, current).into_iter().collect());
    entries.reverse();
    entries
}

/// Adds `change` to `version` now, after the entries so far. When none was kept, the version before
/// (`from`, else the one in use) comes first, as the first install.
pub fn record(
    paths: &Paths,
    version: &str,
    change: Change,
    from: Option<&str>,
) -> Result<(), ServerError> {
    let before = from
        .map(str::to_string)
        .or_else(|| payload::current_version(paths));
    let mut entries = read(paths).unwrap_or_else(|| first(paths, before).into_iter().collect());
    entries.push(Entry {
        version: version.into(),
        at: jiff::Timestamp::now().to_string(),
        change,
        from: from.map(str::to_string),
    });
    if entries.len() > KEEP {
        entries.drain(..entries.len() - KEEP);
    }
    write(paths, &entries)
}

/// Writes down the version in use as the first install, while its payload folder still dates it: an
/// update deletes that folder. Nothing changes once entries are kept.
pub fn keep_first(paths: &Paths) -> Result<(), ServerError> {
    if read(paths).is_some() {
        return Ok(());
    }
    let entries: Vec<Entry> = first(paths, payload::current_version(paths))
        .into_iter()
        .collect();
    write(paths, &entries)
}

fn write(paths: &Paths, entries: &[Entry]) -> Result<(), ServerError> {
    let json = serde_json::to_vec_pretty(entries).expect("history serializes");
    secrets::write_private(&file(paths), &json)
        .map_err(|e| ServerError::io("write the version history", e))
}

/// The kept entries, oldest first; None without a readable file.
fn read(paths: &Paths) -> Option<Vec<Entry>> {
    let bytes = std::fs::read(file(paths)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// `version` as the first install, dated by its payload folder; None once that folder is gone.
fn first(paths: &Paths, version: Option<String>) -> Option<Entry> {
    let version = version?;
    let made = std::fs::metadata(paths.payload(&version))
        .and_then(|m| m.created().or_else(|_| m.modified()))
        .ok()?;
    let at = jiff::Timestamp::try_from(made).ok()?.to_string();
    Some(Entry {
        version,
        at,
        change: Change::FirstInstall,
        from: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(paths: &Paths, version: &str) {
        let dir = paths.payload(version);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("VERSION"), version).unwrap();
        payload::set_current(paths, version).unwrap();
    }

    #[test]
    fn starts_with_the_version_in_use_and_keeps_each_change_newest_first() {
        let tmp = super::super::test_dir("history");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        assert!(list(&paths).is_empty());
        installed(&paths, "1.4.0");
        let first = list(&paths);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].version, "1.4.0");
        assert_eq!(first[0].change, Change::FirstInstall);

        keep_first(&paths).unwrap();
        installed(&paths, "1.5.0");
        // An update deletes the folder that dated the first install.
        std::fs::remove_dir_all(paths.payload("1.4.0")).unwrap();
        record(&paths, "1.5.0", Change::Update, Some("1.4.0")).unwrap();
        record(&paths, "1.4.0", Change::Rollback, Some("1.5.0")).unwrap();
        let all = list(&paths);
        let seen: Vec<_> = all
            .iter()
            .map(|e| (e.version.as_str(), e.change, e.from.as_deref()))
            .collect();
        assert_eq!(
            seen,
            [
                ("1.4.0", Change::Rollback, Some("1.5.0")),
                ("1.5.0", Change::Update, Some("1.4.0")),
                ("1.4.0", Change::FirstInstall, None),
            ]
        );
        assert!(all[0].at.parse::<jiff::Timestamp>().is_ok());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn keeps_the_newest_entries_only() {
        let tmp = super::super::test_dir("history-keep");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        for i in 0..KEEP + 5 {
            record(&paths, &format!("1.0.{i}"), Change::Update, None).unwrap();
        }
        let all = list(&paths);
        assert_eq!(all.len(), KEEP);
        assert_eq!(all[0].version, format!("1.0.{}", KEEP + 4));
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
