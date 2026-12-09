//! Backups of the hub database. `hub backup` writes them into the data folder, whose path is ASCII: on
//! Windows `pg_dump` cannot open an output file whose path has other characters. The app then copies
//! each one into the folder the user chose, if any. A restore feeds the dump to `pg_restore` on its
//! input, so a backup in a folder with accents restores as well.
use super::postgres::Postgres;
use super::secrets::Secrets;
use super::services::{self, Layout};
use super::{Paths, ServerError, base_env, log, run_logged, run_logged_with};
use crate::process::{self, Job};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

/// Days a backup is kept, in the data folder and in the user's folder alike.
pub const KEEP_DAYS: u32 = 14;
/// A backup is due when the last one is older than this.
pub const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// Below this much free space no backup, update or restore starts: Postgres must never run out of room.
pub const MIN_FREE: u64 = 2 << 30;
/// What `hub backup` writes beside the dumps: the time and name of the last good one.
const LAST_SUCCESS: &str = "last-success";
const SETTINGS: &str = "settings.json";

/// The user's choices about backups, kept in the data folder.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// A second folder every backup is copied to (an external drive, a synced folder).
    pub backup_folder: Option<PathBuf>,
}

impl Settings {
    pub fn load(paths: &Paths) -> Self {
        std::fs::read(paths.root.join(SETTINGS))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, paths: &Paths) -> Result<(), ServerError> {
        let json = serde_json::to_vec_pretty(self).expect("settings serialize");
        super::secrets::write_private(&paths.root.join(SETTINGS), &json)
            .map_err(|e| ServerError::io("save the backup settings", e))
    }
}

/// Where a backup is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    /// The data folder.
    Data,
    /// The folder the user chose.
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub name: String,
    /// When it was taken, as an ISO time read from its name.
    pub at: String,
    pub bytes: u64,
    pub place: Place,
}

/// A name `hub backup` gives a dump: `hub-<ISO time with - for : and .>.dump`.
pub fn valid_name(name: &str) -> bool {
    name.strip_prefix("hub-")
        .and_then(|n| n.strip_suffix(".dump"))
        .is_some_and(|t| {
            (10..=40).contains(&t.len())
                && t.chars()
                    .all(|c| c.is_ascii_digit() || c == '-' || c == 'T' || c == 'Z')
        })
}

/// The ISO time in a dump's name: `hub-2026-12-09T10-11-12-345Z.dump` is `2026-12-09T10:11:12.345Z`.
fn time_of(name: &str) -> String {
    let t = &name[4..name.len() - 5];
    let Some((date, time)) = t.split_once('T') else {
        return t.to_string();
    };
    let mut out = String::with_capacity(t.len());
    for (i, part) in time.split('-').enumerate() {
        out.push_str(match i {
            0 => "",
            1 | 2 => ":",
            _ => ".",
        });
        out.push_str(part);
    }
    format!("{date}T{out}")
}

fn dumps_in(dir: &Path, place: Place) -> Vec<Backup> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let meta = e.metadata().ok()?;
            (valid_name(&name) && meta.is_file()).then(|| Backup {
                at: time_of(&name),
                name,
                bytes: meta.len(),
                place,
            })
        })
        .collect()
}

/// Every backup, newest first: those in the data folder, then those only the user's folder holds.
pub fn list(paths: &Paths, folder: Option<&Path>) -> Vec<Backup> {
    let mut out = dumps_in(&paths.backups(), Place::Data);
    if let Some(folder) = folder {
        for b in dumps_in(folder, Place::Folder) {
            if !out.iter().any(|o| o.name == b.name) {
                out.push(b);
            }
        }
    }
    // The names hold the time in a fixed format, so they sort by it.
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out
}

/// The file of the backup `name`, from the data folder or else the user's folder.
pub fn find(paths: &Paths, folder: Option<&Path>, name: &str) -> Option<PathBuf> {
    if !valid_name(name) {
        return None;
    }
    std::iter::once(paths.backups())
        .chain(folder.map(Path::to_path_buf))
        .map(|dir| dir.join(name))
        .find(|f| f.is_file())
}

/// When the last backup succeeded, from the marker `hub backup` keeps.
pub fn last_success(paths: &Paths) -> Option<SystemTime> {
    std::fs::metadata(paths.backups().join(LAST_SUCCESS))
        .and_then(|m| m.modified())
        .ok()
}

/// The name of the dump the last `hub backup` wrote, from its marker. Only `hub backup` writes the
/// marker; the dump `hub prestart` takes before migrating leaves it as it is.
pub fn last_dump(paths: &Paths) -> Option<String> {
    #[derive(Deserialize)]
    struct Last {
        file: String,
    }
    let bytes = std::fs::read(paths.backups().join(LAST_SUCCESS)).ok()?;
    serde_json::from_slice::<Last>(&bytes).ok().map(|l| l.file)
}

/// Whether the daily backup is due at `now`.
pub fn due(paths: &Paths, now: SystemTime) -> bool {
    last_success(paths).is_none_or(|at| now.duration_since(at).is_ok_and(|age| age >= EVERY))
}

/// The newest dump's size, as a measure of the room the next one needs.
fn newest_size(paths: &Paths) -> u64 {
    list(paths, None).first().map_or(0, |b| b.bytes)
}

/// Free bytes for a new file in `dir`.
pub fn free_bytes(dir: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `path` is a NUL-terminated string and `st` a writable statvfs.
        if unsafe { libc::statvfs(path.as_ptr(), &mut st) } != 0 {
            return None;
        }
        #[allow(clippy::unnecessary_cast)]
        Some(st.f_bavail as u64 * st.f_frsize as u64)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0u64;
        // SAFETY: `wide` is NUL-terminated; the other outputs may be null.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(free)
    }
}

/// The room a dump of the database needs on top of the reserve: twice the last one.
pub fn room_needed(paths: &Paths, extra: u64) -> u64 {
    MIN_FREE + 2 * newest_size(paths) + extra
}

/// Refuses work that needs `room_needed(paths, extra)` bytes when the disk has less.
pub fn check_space(paths: &Paths, extra: u64) -> Result<(), ServerError> {
    let needed = room_needed(paths, extra);
    match free_bytes(&paths.root) {
        Some(free) if free < needed => Err(ServerError::new(
            "LOW_DISK",
            &format!(
                "{} MB free on the data disk; {} MB are needed",
                free >> 20,
                needed >> 20
            ),
        )),
        _ => Ok(()),
    }
}

/// Runs `hub backup` against the running Postgres on `port`; it then deletes dumps older than
/// `keep_days`. Returns the new dump.
pub fn take(
    layout: &Layout,
    paths: &Paths,
    secrets: &Secrets,
    port: u16,
    job: &Job,
    keep_days: u32,
) -> Result<PathBuf, ServerError> {
    let log = paths.logs().join("backup.log");
    let env = services::backup_env(layout, paths, secrets, port);
    let cmd = services::backup_command(layout, env, keep_days);
    match run_logged(cmd, Some(job), &log, Duration::from_secs(60 * 60)) {
        Ok(Some(0)) => {}
        Ok(_) => {
            return Err(ServerError::new(
                "BACKUP_FAILED",
                &format!("the backup failed:\n{}", log::tail(&log, 10)),
            ));
        }
        Err(e) => return Err(ServerError::io("run hub backup", e)),
    }
    let last = last_dump(paths)
        .ok_or_else(|| ServerError::new("BACKUP_FAILED", "the backup left no last-success file"))?;
    let file = paths.backups().join(&last);
    if !valid_name(&last) || !file.is_file() {
        return Err(ServerError::new(
            "BACKUP_FAILED",
            "the backup's last-success names no dump",
        ));
    }
    Ok(file)
}

/// Copies `dump` into `folder` (a temporary name, then a rename), with its time kept, then deletes
/// the dumps there older than `KEEP_DAYS`. Only `hub-*.dump` files are ever deleted.
pub fn copy_out(dump: &Path, folder: &Path, now: SystemTime) -> Result<(), ServerError> {
    let name = dump
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| valid_name(n))
        .ok_or_else(|| ServerError::new("BACKUP_FAILED", "not a backup file"))?;
    let fail = |e| ServerError::io(&format!("copy the backup to {}", folder.display()), e);
    std::fs::create_dir_all(folder).map_err(fail)?;
    let partial = folder.join(format!(".{name}.partial"));
    std::fs::copy(dump, &partial).map_err(fail)?;
    let modified = std::fs::metadata(dump).and_then(|m| m.modified()).ok();
    // On disk before the rename: a copy on an external drive pulled out must not be a short file
    // under a backup's name.
    File::options()
        .write(true)
        .open(&partial)
        .and_then(|f| {
            if let Some(at) = modified {
                f.set_modified(at)?;
            }
            f.sync_all()
        })
        .map_err(fail)?;
    std::fs::rename(&partial, folder.join(name)).map_err(fail)?;
    prune(folder, now);
    Ok(())
}

/// Deletes the dumps in `dir` older than `KEEP_DAYS` at `now`.
fn prune(dir: &Path, now: SystemTime) {
    let keep = Duration::from_secs(u64::from(KEEP_DAYS) * 24 * 60 * 60);
    for b in dumps_in(dir, Place::Folder) {
        let file = dir.join(&b.name);
        let old = std::fs::metadata(&file)
            .and_then(|m| m.modified())
            .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > keep));
        if old {
            let _ = std::fs::remove_file(file);
        }
    }
}

pub(super) fn psql(pg: &Postgres, secrets: &Secrets, port: u16, db: &str) -> std::process::Command {
    let mut cmd = process::command(pg.tool("psql"));
    cmd.env_clear()
        .envs(base_env(None))
        .env("PGPASSWORD", &secrets.postgres)
        .args(["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1"])
        .args(["-p", &port.to_string(), "-U", "postgres", "-d", db]);
    cmd
}

/// Replaces the hub database with the one in `dump`, on the Postgres running on `port`: drops it,
/// creates it empty, gives the hub's roles their grants on it again, and restores the dump into it.
/// The next start's `hub prestart` then brings the schema up to the payload's version.
pub fn replace_database(
    pg: &Postgres,
    layout: &Layout,
    paths: &Paths,
    secrets: &Secrets,
    port: u16,
    dump: &Path,
    job: &Job,
) -> Result<(), ServerError> {
    let log = paths.logs().join("restore.log");
    let run = |cmd: std::process::Command, input: Stdio, what: &str| match run_logged_with(
        cmd,
        input,
        Some(job),
        &log,
        Duration::from_secs(60 * 60),
    ) {
        Ok(Some(0)) => Ok(()),
        Ok(_) => Err(ServerError::new(
            "RESTORE_FAILED",
            &format!("{what} failed:\n{}", log::tail(&log, 10)),
        )),
        Err(e) => Err(ServerError::io(what, e)),
    };
    let input =
        || File::open(dump).map_err(|e| ServerError::io(&format!("open {}", dump.display()), e));
    // Fail before the database is dropped when the dump cannot be read.
    drop(input()?);
    let mut drop_db = psql(pg, secrets, port, "postgres");
    drop_db.args(["-c", "DROP DATABASE IF EXISTS hub WITH (FORCE)"]);
    run(drop_db, Stdio::null(), "dropping the database")?;
    let mut create = psql(pg, secrets, port, "postgres");
    create.args([
        "-c",
        "CREATE DATABASE hub TEMPLATE template0 ENCODING 'UTF8'",
    ]);
    run(create, Stdio::null(), "creating the database")?;
    let mut roles = psql(pg, secrets, port, "hub");
    roles.arg("-f").arg(services::roles_sql(layout));
    run(roles, Stdio::null(), "granting the roles")?;
    let mut restore = process::command(pg.tool("pg_restore"));
    restore
        .env_clear()
        .envs(base_env(None))
        .env("PGPASSWORD", &secrets.postgres)
        .args(["-h", "127.0.0.1", "-p", &port.to_string(), "-U", "postgres"])
        .args([
            "-d",
            "hub",
            "--clean",
            "--if-exists",
            "--exit-on-error",
            "--no-password",
        ]);
    run(restore, input()?.into(), "restoring the backup")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_checked_and_read_as_times() {
        assert!(valid_name("hub-2026-12-09T10-11-12-345Z.dump"));
        for bad in [
            "hub-.dump",
            "hub-2026-12-09T10-11-12-345Z.dump.partial",
            "hub-../x.dump",
            "other-2026-12-09T10-11-12-345Z.dump",
            "last-success",
        ] {
            assert!(!valid_name(bad), "{bad}");
        }
        assert_eq!(
            time_of("hub-2026-12-09T10-11-12-345Z.dump"),
            "2026-12-09T10:11:12.345Z"
        );
    }

    #[test]
    fn lists_both_folders_newest_first_without_doubles() {
        let tmp = super::super::test_dir("backups");
        let paths = Paths::new(tmp.join("root"));
        paths.prepare().unwrap();
        let folder = tmp.join("Sao lưu của tôi");
        std::fs::create_dir_all(&folder).unwrap();
        let a = "hub-2026-12-01T00-00-00-000Z.dump";
        let b = "hub-2026-12-02T00-00-00-000Z.dump";
        let c = "hub-2026-11-30T00-00-00-000Z.dump";
        std::fs::write(paths.backups().join(a), "a").unwrap();
        std::fs::write(paths.backups().join(b), "bb").unwrap();
        std::fs::write(paths.backups().join(LAST_SUCCESS), "{}").unwrap();
        std::fs::write(folder.join(b), "bb").unwrap();
        std::fs::write(folder.join(c), "c").unwrap();
        std::fs::write(folder.join("notes.txt"), "x").unwrap();
        let all = list(&paths, Some(&folder));
        let names: Vec<_> = all.iter().map(|b| (b.name.as_str(), b.place)).collect();
        assert_eq!(
            names,
            [(b, Place::Data), (a, Place::Data), (c, Place::Folder)]
        );
        assert_eq!(all[0].bytes, 2);
        assert_eq!(find(&paths, Some(&folder), c), Some(folder.join(c)));
        assert_eq!(
            find(&paths, Some(&folder), a),
            Some(paths.backups().join(a))
        );
        assert_eq!(find(&paths, Some(&folder), "notes.txt"), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_copy_keeps_its_time_and_old_copies_are_pruned() {
        let tmp = super::super::test_dir("copy-out");
        let src = tmp.join("hub-2026-12-09T00-00-00-000Z.dump");
        std::fs::write(&src, "dump").unwrap();
        let folder = tmp.join("ổ ngoài");
        let old = "hub-2026-11-01T00-00-00-000Z.dump";
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(old), "old").unwrap();
        std::fs::write(folder.join("keep.txt"), "mine").unwrap();
        // Twenty days on, the dump written today is past the rotation; the new one, taken then, is not.
        let now = SystemTime::now() + Duration::from_secs(20 * 24 * 60 * 60);
        File::options()
            .write(true)
            .open(&src)
            .unwrap()
            .set_modified(now)
            .unwrap();
        copy_out(&src, &folder, now).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join(src.file_name().unwrap())).unwrap(),
            "dump"
        );
        assert!(!folder.join(old).exists());
        assert!(folder.join("keep.txt").exists());
        let copied = std::fs::metadata(folder.join(src.file_name().unwrap()))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(copied, now);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_backup_is_due_after_a_day() {
        let tmp = super::super::test_dir("due");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        let now = SystemTime::now();
        assert!(due(&paths, now));
        std::fs::write(paths.backups().join(LAST_SUCCESS), "{}").unwrap();
        assert!(!due(&paths, now));
        assert!(due(&paths, now + EVERY + Duration::from_secs(60)));
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_settings_round_trip() {
        let tmp = super::super::test_dir("settings");
        let paths = Paths::new(&tmp);
        assert_eq!(Settings::load(&paths), Settings::default());
        let s = Settings {
            backup_folder: Some(tmp.join("Tài liệu")),
        };
        s.save(&paths).unwrap();
        assert_eq!(Settings::load(&paths), s);
        assert!(free_bytes(&tmp).is_some_and(|b| b > 0));
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
