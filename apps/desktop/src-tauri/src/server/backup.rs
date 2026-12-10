//! Backups of the hub database. `hub backup` writes them into the data folder, whose path is ASCII: on
//! Windows `pg_dump` cannot open an output file whose path has other characters. Beside each dump a
//! small file says what kind of backup it is and which server made it. When the user chose a folder,
//! the app then writes a `.gfbackup` bundle of each backup there (see `bundle`). A restore feeds the
//! dump to `pg_restore` on its input, so a backup in a folder with accents restores as well.
//!
//! Only automatic backups are deleted by the app, past the number the user keeps; one taken before an
//! update or a restore, or by hand, stays until the user deletes it.
use super::bundle::{self, Manifest};
use super::integrations::Integrations;
use super::postgres::Postgres;
use super::schedule::Schedule;
use super::secrets::Secrets;
use super::services::{self, Layout};
use super::{Paths, ServerError, base_env, log, run_logged, run_logged_with};
use crate::process::{self, Job};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

/// How many automatic backups are kept when the user has not chosen.
pub const KEEP: u32 = 14;
/// The most automatic backups the user may keep.
pub const KEEP_MAX: u32 = 60;
/// `hub backup --keep-days` with this many days deletes nothing: the app prunes by count itself. (Every
/// server takes `--keep-days`; `--no-prune` only the newer ones.)
const NO_PRUNE_DAYS: u32 = 36_500;
/// Below this much free space no backup, update or restore starts: Postgres must never run out of room.
pub const MIN_FREE: u64 = 2 << 30;
/// What `hub backup` writes beside the dumps: the time and name of the last good one.
const LAST_SUCCESS: &str = "last-success";
const SETTINGS: &str = "settings.json";
/// A half-written copy in the user's folder this old was left by a run that ended.
const STALE_PARTIAL: Duration = Duration::from_secs(24 * 60 * 60);
const DUMP_EXT: &str = "dump";
/// Beside a dump taken before a restore replaced the configuration: the configuration it replaced.
const CONFIG_SUFFIX: &str = "config.json";
/// How a `pg_dump` custom-format file starts.
const DUMP_MAGIC: &[u8] = b"PGDMP";

/// What made a backup.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// The schedule. A dump with nothing beside it to say otherwise is one too.
    #[default]
    Auto,
    /// The app, before an update or a restore replaced the database.
    BeforeUpdate,
    /// The user.
    Manual,
}

/// What the file beside a dump in the data folder says about it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meta {
    pub kind: Kind,
    pub server_version: Option<String>,
    pub app_version: Option<String>,
}

/// The server's configuration a bundle can hold: what reads the data on another computer. Never the
/// passwords of the database's roles: a restore keeps the ones of the computer it runs on.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub hub_kek: String,
    pub auth_secret: String,
    pub integrations: Integrations,
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Config([redacted])")
    }
}

impl Config {
    /// The configuration of the server whose data folder is `paths`.
    pub fn of(paths: &Paths, secrets: &Secrets) -> Result<Self, ServerError> {
        Ok(Self {
            hub_kek: secrets.hub_kek.clone(),
            auth_secret: secrets.auth_secret.clone(),
            integrations: Integrations::load(&paths.integrations())?,
        })
    }

    pub fn to_json(&self) -> Vec<u8> {
        serde_json::to_vec_pretty(self).expect("config serializes")
    }

    /// The configuration in a bundle, checked: an encryption key of 32 bytes and a sign-in secret.
    /// Never what it holds in the error, as it holds keys.
    pub fn parse(bytes: &[u8]) -> Result<Self, ServerError> {
        let corrupt = |what: &str| {
            ServerError::new(
                "BACKUP_CORRUPT",
                &format!("this file is not a readable backup: its configuration {what}"),
            )
        };
        let config: Self = serde_json::from_slice(bytes).map_err(|_| corrupt("is not readable"))?;
        let kek = base64::engine::general_purpose::STANDARD
            .decode(&config.hub_kek)
            .map_err(|_| corrupt("holds no valid encryption key"))?;
        if kek.len() != 32 {
            return Err(corrupt("holds no valid encryption key"));
        }
        if config.auth_secret.trim().is_empty() {
            return Err(corrupt("holds no sign-in secret"));
        }
        Ok(config)
    }
}

/// The user's choices about backups, kept in the data folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// A second folder every backup is copied to (an external drive, a synced folder).
    pub backup_folder: Option<PathBuf>,
    pub schedule: Schedule,
    /// How many automatic backups are kept.
    pub keep: u32,
    /// Whether an automatic backup's copy holds the server's configuration and encryption keys. Off:
    /// such a copy has no password, so the keys would be readable in it.
    pub with_config: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            backup_folder: None,
            schedule: Schedule::default(),
            keep: KEEP,
            with_config: false,
        }
    }
}

impl Settings {
    pub fn load(paths: &Paths) -> Self {
        std::fs::read(paths.root.join(SETTINGS))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, paths: &Paths) -> Result<(), ServerError> {
        if !self.schedule.valid() || !(1..=KEEP_MAX).contains(&self.keep) {
            return Err(ServerError::new(
                "BACKUP_SETTINGS",
                "the backup time or the number of backups kept is not valid",
            ));
        }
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
    /// The folder the user chose, and only there.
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
    pub kind: Kind,
    /// The server that made it, when known.
    pub server_version: Option<String>,
    /// A bundle that needs its password to be restored.
    pub encrypted: bool,
    /// Whether `kind` was read from the backup rather than guessed: only a backup known to be
    /// automatic is ever deleted by the app.
    #[serde(skip)]
    pub described: bool,
}

/// The part of a backup's name all its files share: `hub-<ISO time with - for : and .>`.
fn stem_of(name: &str) -> Option<&str> {
    let stem = name
        .strip_suffix(".dump")
        .or_else(|| name.strip_suffix(".gfbackup"))?;
    stem.strip_prefix("hub-")
        .is_some_and(|t| {
            (10..=40).contains(&t.len())
                && t.chars()
                    .all(|c| c.is_ascii_digit() || c == '-' || c == 'T' || c == 'Z')
        })
        .then_some(stem)
}

/// A name of a backup: a dump `hub backup` wrote, or a bundle this app wrote of one.
pub fn valid_name(name: &str) -> bool {
    stem_of(name).is_some()
}

/// Whether the names `a` and `b` are of the same backup (its dump and its bundle are).
pub fn same_backup(a: &str, b: &str) -> bool {
    stem_of(a).is_some_and(|stem| Some(stem) == stem_of(b))
}

/// Whether `name` is a bundle rather than a bare dump.
pub fn is_bundle(name: &str) -> bool {
    valid_name(name) && name.ends_with(&format!(".{}", bundle::EXTENSION))
}

/// The ISO time in a backup's name: `hub-2026-12-09T10-11-12-345Z.dump` is `2026-12-09T10:11:12.345Z`.
fn time_of(name: &str) -> String {
    let stem = stem_of(name).unwrap_or(name);
    let t = stem.strip_prefix("hub-").unwrap_or(stem);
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

fn meta_file(paths: &Paths, stem: &str) -> PathBuf {
    paths.backups().join(format!("{stem}.json"))
}

/// What the file beside the dump `stem` says, when there is one that can be read.
fn read_meta(paths: &Paths, stem: &str) -> Option<Meta> {
    let bytes = std::fs::read(meta_file(paths, stem)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_meta(paths: &Paths, dump: &Path, meta: &Meta) -> Result<(), ServerError> {
    let stem = dump
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(stem_of)
        .ok_or_else(|| ServerError::new("BACKUP_FAILED", "not a backup file"))?;
    let json = serde_json::to_vec_pretty(meta).expect("meta serializes");
    super::secrets::write_private(&meta_file(paths, stem), &json)
        .map_err(|e| ServerError::io("write the backup's description", e))
}

/// The backup in the file `name` of `dir`, read for the list.
fn read_backup(paths: &Paths, dir: &Path, name: String, bytes: u64, place: Place) -> Backup {
    let stem = stem_of(&name).unwrap_or_default().to_string();
    let mut b = Backup {
        at: time_of(&name),
        bytes,
        place,
        kind: Kind::Auto,
        server_version: None,
        encrypted: false,
        described: false,
        name,
    };
    if is_bundle(&b.name) {
        let file = dir.join(&b.name);
        b.encrypted = bundle::is_encrypted(&file).unwrap_or(false);
        // Only a backup taken by hand gets a password.
        match bundle::peek(&file) {
            Some(m) => {
                b.kind = m.kind;
                b.server_version = Some(m.server_version);
                b.described = true;
            }
            None if b.encrypted => b.kind = Kind::Manual,
            None => {}
        }
    } else if place == Place::Data
        && let Some(meta) = read_meta(paths, &stem)
    {
        b.kind = meta.kind;
        b.server_version = meta.server_version;
        b.described = true;
    }
    b
}

fn backups_in(paths: &Paths, dir: &Path, place: Place) -> Vec<Backup> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let meta = e.metadata().ok()?;
            let ours = match place {
                // The data folder holds the dumps; a bundle there is not one of its backups.
                Place::Data => valid_name(&name) && !is_bundle(&name),
                Place::Folder => valid_name(&name),
            };
            (ours && meta.is_file()).then(|| read_backup(paths, dir, name, meta.len(), place))
        })
        .collect()
}

/// Every backup, newest first: those in the data folder, then those only the user's folder holds. A
/// backup in both is listed once, as the dump in the data folder.
pub fn list(paths: &Paths, folder: Option<&Path>) -> Vec<Backup> {
    let mut out = backups_in(paths, &paths.backups(), Place::Data);
    if let Some(folder) = folder {
        for b in backups_in(paths, folder, Place::Folder) {
            if !out.iter().any(|o| stem_of(&o.name) == stem_of(&b.name)) {
                out.push(b);
            }
        }
    }
    // The names hold the time in a fixed format, so they sort by it; a bundle before a bare dump.
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out.dedup_by(|a, b| stem_of(&a.name) == stem_of(&b.name));
    out
}

/// The file of the backup `name`, given by its dump's or its bundle's name: the dump in the data
/// folder, else the copy in the user's folder.
pub fn find(paths: &Paths, folder: Option<&Path>, name: &str) -> Option<PathBuf> {
    let stem = stem_of(name)?;
    let mut files = vec![paths.backups().join(format!("{stem}.{DUMP_EXT}"))];
    if let Some(folder) = folder {
        files.push(folder.join(format!("{stem}.{}", bundle::EXTENSION)));
        files.push(folder.join(format!("{stem}.{DUMP_EXT}")));
    }
    files.into_iter().find(|f| f.is_file())
}

/// Deletes the backup `name` everywhere it is: the dump and its description in the data folder, and
/// its copy in the user's folder. `NO_BACKUP` when there was none.
pub fn delete(paths: &Paths, folder: Option<&Path>, name: &str) -> Result<(), ServerError> {
    let none = || ServerError::new("NO_BACKUP", &format!("no backup named {name}"));
    let stem = stem_of(name).ok_or_else(none)?;
    let mut files = vec![
        paths.backups().join(format!("{stem}.{DUMP_EXT}")),
        meta_file(paths, stem),
    ];
    // Not a backup on its own: what was found decides whether there was one.
    let _ = std::fs::remove_file(paths.backups().join(format!("{stem}.{CONFIG_SUFFIX}")));
    if let Some(folder) = folder {
        files.push(folder.join(format!("{stem}.{}", bundle::EXTENSION)));
        files.push(folder.join(format!("{stem}.{DUMP_EXT}")));
    }
    let mut found = false;
    for file in files {
        match std::fs::remove_file(&file) {
            Ok(()) => found = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(ServerError::io(&format!("delete {}", file.display()), e)),
        }
    }
    if found { Ok(()) } else { Err(none()) }
}

/// Deletes the automatic backups past the newest `keep`, in both places. Returns their names. A
/// backup whose kind cannot be read (one from before the app described them, a bundle that does not
/// open) is never deleted.
pub fn prune(paths: &Paths, folder: Option<&Path>, keep: u32) -> Vec<String> {
    list(paths, folder)
        .into_iter()
        .filter(|b| b.described && b.kind == Kind::Auto)
        .skip(keep as usize)
        .filter(|b| delete(paths, folder, &b.name).is_ok())
        .map(|b| b.name)
        .collect()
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

/// When the last automatic backup was taken: the newest dump described as one, or, before any is,
/// the last backup of any kind.
pub fn last_auto(paths: &Paths) -> Option<jiff::Timestamp> {
    let described = list(paths, None).into_iter().find(|b| {
        stem_of(&b.name)
            .and_then(|stem| read_meta(paths, stem))
            .is_some_and(|m| m.kind == Kind::Auto)
    });
    match described {
        Some(b) => b.at.parse().ok(),
        None => last_success(paths).and_then(|at| jiff::Timestamp::try_from(at).ok()),
    }
}

/// Whether the automatic backup is due at `now`.
pub fn due(paths: &Paths, schedule: &Schedule, now: &jiff::Zoned) -> bool {
    schedule.due(last_auto(paths), now)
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

/// Runs `hub backup` against the running Postgres on `port` with `server_version`'s payload, and
/// writes beside the new dump what made it. Deletes nothing. Returns the new dump.
pub fn take(
    layout: &Layout,
    paths: &Paths,
    secrets: &Secrets,
    port: u16,
    job: &Job,
    kind: Kind,
    server_version: &str,
) -> Result<PathBuf, ServerError> {
    let log = paths.logs().join("backup.log");
    let env = services::backup_env(layout, paths, secrets, port);
    let cmd = services::backup_command(layout, env, NO_PRUNE_DAYS);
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
    if !valid_name(&last) || is_bundle(&last) || !file.is_file() {
        return Err(ServerError::new(
            "BACKUP_FAILED",
            "the backup's last-success names no dump",
        ));
    }
    let meta = Meta {
        kind,
        server_version: Some(server_version.into()),
        app_version: Some(env!("CARGO_PKG_VERSION").into()),
    };
    write_meta(paths, &file, &meta)?;
    Ok(file)
}

/// The file beside the dump `dump` of the data folder that holds the configuration a restore replaced.
fn config_beside(paths: &Paths, dump: &Path) -> Option<PathBuf> {
    let name = dump.file_name()?.to_str()?;
    let stem = stem_of(name).filter(|_| !is_bundle(name))?;
    (dump.parent()? == paths.backups())
        .then(|| paths.backups().join(format!("{stem}.{CONFIG_SUFFIX}")))
}

/// Keeps `config` beside the dump `dump` of the data folder: the configuration that goes with its data,
/// put back with it.
pub fn keep_config(paths: &Paths, dump: &Path, config: &Config) -> Result<(), ServerError> {
    let file = config_beside(paths, dump)
        .ok_or_else(|| ServerError::new("BACKUP_FAILED", "not a dump of the data folder"))?;
    super::secrets::write_private(&file, &config.to_json())
        .map_err(|e| ServerError::io("keep the configuration beside the backup", e))
}

/// The configuration kept beside the dump `dump`, when a restore replaced it after that dump.
pub fn kept_config(paths: &Paths, dump: &Path) -> Result<Option<Config>, ServerError> {
    let Some(file) = config_beside(paths, dump) else {
        return Ok(None);
    };
    match std::fs::read(&file) {
        Ok(bytes) => Config::parse(&bytes).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(ServerError::io(&format!("read {}", file.display()), e)),
    }
}

/// What a file chosen for a restore holds, read from its first bytes rather than its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Content {
    Bundle,
    Dump,
}

/// What `file` holds: a bundle (encrypted, or a tar) or a bare `pg_dump` dump. `BACKUP_CORRUPT` for
/// anything else, before anything stops.
pub fn content_of(file: &Path) -> Result<Content, ServerError> {
    let mut start = [0u8; 262];
    let mut f =
        File::open(file).map_err(|e| ServerError::io(&format!("open {}", file.display()), e))?;
    let mut got = 0;
    while got < start.len() {
        match f.read(&mut start[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(ServerError::io(&format!("read {}", file.display()), e)),
        }
    }
    let start = &start[..got];
    if start.starts_with(DUMP_MAGIC) {
        Ok(Content::Dump)
    } else if bundle::starts_like_bundle(start) {
        Ok(Content::Bundle)
    } else {
        Err(ServerError::new(
            "BACKUP_CORRUPT",
            "this file is not a Gomfeed backup",
        ))
    }
}

/// The manifest of a bundle of the dump in the data folder: what its description says.
pub fn manifest_of(paths: &Paths, dump: &Path) -> Manifest {
    let name = dump
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let meta = stem_of(name)
        .and_then(|stem| read_meta(paths, stem))
        .unwrap_or_default();
    Manifest {
        format: bundle::FORMAT,
        kind: meta.kind,
        created_at: time_of(name),
        server_version: meta.server_version.unwrap_or_default(),
        app_version: meta
            .app_version
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").into()),
        with_config: false,
    }
}

/// Writes the dump `dump` of the data folder as a bundle in `folder`, under its own name with the
/// bundle's extension, with `config` and `password` when given. Returns the bundle.
pub fn copy_out(
    paths: &Paths,
    dump: &Path,
    folder: &Path,
    config: Option<&[u8]>,
    password: Option<&str>,
) -> Result<PathBuf, ServerError> {
    let stem = dump
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(stem_of)
        .ok_or_else(|| ServerError::new("BACKUP_FAILED", "not a backup file"))?;
    std::fs::create_dir_all(folder)
        .map_err(|e| ServerError::io(&format!("copy the backup to {}", folder.display()), e))?;
    // Another computer may be writing to a shared folder: only its old leftovers go.
    bundle::sweep_partials(folder, Some(STALE_PARTIAL));
    let out = folder.join(format!("{stem}.{}", bundle::EXTENSION));
    bundle::pack(&out, dump, &manifest_of(paths, dump), config, password)?;
    Ok(out)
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

    const A: &str = "hub-2026-12-01T00-00-00-000Z";
    const B: &str = "hub-2026-12-02T00-00-00-000Z";
    const C: &str = "hub-2026-12-03T00-00-00-000Z";
    const D: &str = "hub-2026-12-04T00-00-00-000Z";

    fn data(name: &str) -> (PathBuf, Paths) {
        let tmp = super::super::test_dir(name);
        let paths = Paths::new(tmp.join("root"));
        paths.prepare().unwrap();
        (tmp, paths)
    }

    /// A dump in the data folder, with a description of `kind` unless none.
    fn dump(paths: &Paths, stem: &str, kind: Option<Kind>) -> PathBuf {
        let file = paths.backups().join(format!("{stem}.dump"));
        std::fs::write(&file, format!("PGDMP {stem}")).unwrap();
        if let Some(kind) = kind {
            let meta = Meta {
                kind,
                server_version: Some("1.4.2".into()),
                app_version: Some("0.9.0".into()),
            };
            write_meta(paths, &file, &meta).unwrap();
        }
        file
    }

    fn names(list: &[Backup]) -> Vec<(&str, Place, Kind)> {
        list.iter()
            .map(|b| (b.name.as_str(), b.place, b.kind))
            .collect()
    }

    #[test]
    fn names_are_checked_and_read_as_times() {
        assert!(valid_name("hub-2026-12-09T10-11-12-345Z.dump"));
        assert!(valid_name("hub-2026-12-09T10-11-12-345Z.gfbackup"));
        assert!(is_bundle("hub-2026-12-09T10-11-12-345Z.gfbackup"));
        assert!(!is_bundle("hub-2026-12-09T10-11-12-345Z.dump"));
        for bad in [
            "hub-.dump",
            "hub-2026-12-09T10-11-12-345Z.dump.partial",
            "hub-2026-12-09T10-11-12-345Z.json",
            "hub-../x.dump",
            "hub-../x.gfbackup",
            "other-2026-12-09T10-11-12-345Z.dump",
            "last-success",
        ] {
            assert!(!valid_name(bad), "{bad}");
        }
        assert_eq!(
            time_of("hub-2026-12-09T10-11-12-345Z.dump"),
            "2026-12-09T10:11:12.345Z"
        );
        assert_eq!(
            time_of("hub-2026-12-09T10-11-12-345Z.gfbackup"),
            "2026-12-09T10:11:12.345Z"
        );
    }

    #[test]
    fn lists_both_folders_newest_first_without_doubles() {
        let (tmp, paths) = data("backups");
        let folder = tmp.join("Sao lưu của tôi");
        std::fs::create_dir_all(&folder).unwrap();
        let a = dump(&paths, A, None);
        let b = dump(&paths, B, Some(Kind::BeforeUpdate));
        std::fs::write(paths.backups().join(LAST_SUCCESS), "{}").unwrap();
        copy_out(&paths, &b, &folder, None, None).unwrap();
        // Only in the folder: an old bare copy, a bundle with a password and one without.
        std::fs::write(folder.join(format!("{C}.dump")), "c").unwrap();
        let d = dump(&paths, D, Some(Kind::Manual));
        copy_out(&paths, &d, &folder, None, Some("pw")).unwrap();
        delete(&paths, None, &format!("{D}.dump")).unwrap();
        std::fs::write(folder.join("notes.txt"), "x").unwrap();

        let all = list(&paths, Some(&folder));
        assert_eq!(
            names(&all),
            [
                (
                    format!("{D}.gfbackup").as_str(),
                    Place::Folder,
                    Kind::Manual
                ),
                (format!("{C}.dump").as_str(), Place::Folder, Kind::Auto),
                (
                    format!("{B}.dump").as_str(),
                    Place::Data,
                    Kind::BeforeUpdate
                ),
                (format!("{A}.dump").as_str(), Place::Data, Kind::Auto),
            ]
        );
        assert!(all[0].encrypted);
        assert_eq!(all[0].server_version, None, "a password hides the version");
        assert_eq!(all[2].server_version.as_deref(), Some("1.4.2"));
        assert_eq!(all[3].bytes, std::fs::metadata(&a).unwrap().len());
        assert_eq!(
            find(&paths, Some(&folder), &format!("{C}.dump")),
            Some(folder.join(format!("{C}.dump")))
        );
        assert_eq!(
            find(&paths, Some(&folder), &format!("{A}.dump")),
            Some(a.clone())
        );
        assert_eq!(find(&paths, Some(&folder), "notes.txt"), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_copy_is_a_bundle_that_restores_the_dump() {
        let (tmp, paths) = data("copy-out");
        let src = dump(&paths, A, Some(Kind::Auto));
        let folder = tmp.join("ổ ngoài");
        let out = copy_out(&paths, &src, &folder, Some(b"{}"), None).unwrap();
        assert_eq!(out, folder.join(format!("{A}.gfbackup")));
        let got = bundle::unpack(&out, None, &paths.root).unwrap();
        assert_eq!(got.manifest.kind, Kind::Auto);
        assert_eq!(got.manifest.server_version, "1.4.2");
        assert_eq!(got.manifest.created_at, "2026-12-01T00:00:00.000Z");
        assert!(got.manifest.with_config);
        assert_eq!(
            std::fs::read(got.dump.path()).unwrap(),
            std::fs::read(&src).unwrap()
        );
        drop(got);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn only_automatic_backups_past_the_number_kept_are_deleted() {
        let (tmp, paths) = data("prune");
        let folder = tmp.join("copies");
        // Oldest first: an undescribed dump shows as automatic but is never deleted.
        let stems = [
            ("hub-2026-11-01T00-00-00-000Z", None),
            ("hub-2026-11-02T00-00-00-000Z", Some(Kind::BeforeUpdate)),
            ("hub-2026-11-03T00-00-00-000Z", Some(Kind::Auto)),
            ("hub-2026-11-04T00-00-00-000Z", Some(Kind::Manual)),
            ("hub-2026-11-05T00-00-00-000Z", Some(Kind::Auto)),
            ("hub-2026-11-06T00-00-00-000Z", Some(Kind::Auto)),
        ];
        for (stem, kind) in stems {
            let file = dump(&paths, stem, kind);
            copy_out(&paths, &file, &folder, None, None).unwrap();
        }
        let gone = prune(&paths, Some(&folder), 2);
        assert_eq!(gone, ["hub-2026-11-03T00-00-00-000Z.dump"]);
        assert!(
            paths
                .backups()
                .join("hub-2026-11-01T00-00-00-000Z.dump")
                .exists()
        );
        let (stem, _) = stems[2];
        assert!(!paths.backups().join(format!("{stem}.dump")).exists());
        assert!(!paths.backups().join(format!("{stem}.json")).exists());
        assert!(!folder.join(format!("{stem}.gfbackup")).exists());
        let left: Vec<_> = list(&paths, Some(&folder))
            .into_iter()
            .map(|b| b.kind)
            .collect();
        assert_eq!(
            left,
            [
                Kind::Auto,
                Kind::Auto,
                Kind::Manual,
                Kind::BeforeUpdate,
                Kind::Auto
            ]
        );
        assert!(prune(&paths, Some(&folder), 2).is_empty());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_restore_reads_what_a_file_holds_not_its_name() {
        let (tmp, paths) = data("content");
        let folder = tmp.join("copies");
        let file = dump(&paths, A, Some(Kind::Manual));
        let plain = copy_out(&paths, &file, &folder, None, None).unwrap();
        let locked = copy_out(&paths, &file, &tmp.join("locked"), None, Some("pw")).unwrap();
        let renamed = tmp.join("my backup.bin");
        std::fs::copy(&plain, &renamed).unwrap();
        assert_eq!(content_of(&file).unwrap(), Content::Dump);
        assert_eq!(content_of(&plain).unwrap(), Content::Bundle);
        assert_eq!(content_of(&locked).unwrap(), Content::Bundle);
        assert_eq!(content_of(&renamed).unwrap(), Content::Bundle);
        let other = tmp.join("notes.txt");
        std::fs::write(&other, "hello").unwrap();
        assert_eq!(content_of(&other).unwrap_err().code, "BACKUP_CORRUPT");
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_bundle_configuration_is_checked_before_use() {
        let kek = base64::engine::general_purpose::STANDARD.encode([1u8; 32]);
        let good = |kek: &str, auth: &str| {
            format!(r#"{{"hubKek":"{kek}","authSecret":"{auth}","integrations":{{}}}}"#)
        };
        assert!(Config::parse(good(&kek, "s").as_bytes()).is_ok());
        for bad in [
            good("not base64!", "s"),
            good(
                &base64::engine::general_purpose::STANDARD.encode([1u8; 16]),
                "s",
            ),
            good(&kek, " "),
            "{}".to_string(),
        ] {
            let e = Config::parse(bad.as_bytes()).unwrap_err();
            assert_eq!(e.code, "BACKUP_CORRUPT");
            assert!(!e.message.contains(&kek));
        }
    }

    #[test]
    fn the_configuration_kept_beside_a_dump_goes_with_it() {
        let (tmp, paths) = data("kept-config");
        let file = dump(&paths, A, Some(Kind::BeforeUpdate));
        assert!(kept_config(&paths, &file).unwrap().is_none());
        let config = Config {
            hub_kek: base64::engine::general_purpose::STANDARD.encode([2u8; 32]),
            auth_secret: "x".repeat(40),
            integrations: Integrations::default(),
        };
        keep_config(&paths, &file, &config).unwrap();
        assert_eq!(kept_config(&paths, &file).unwrap(), Some(config.clone()));
        // Not a backup of its own, and deleted with the backup.
        assert_eq!(list(&paths, None).len(), 1);
        // Only a dump of the data folder keeps one.
        assert!(keep_config(&paths, &tmp.join(format!("{A}.dump")), &config).is_err());
        delete(&paths, None, &format!("{A}.dump")).unwrap();
        assert!(!paths.backups().join(format!("{A}.config.json")).exists());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn deleting_a_backup_removes_every_copy_of_it() {
        let (tmp, paths) = data("delete");
        let folder = tmp.join("copies");
        let file = dump(&paths, A, Some(Kind::Manual));
        copy_out(&paths, &file, &folder, None, None).unwrap();
        delete(&paths, Some(&folder), &format!("{A}.dump")).unwrap();
        assert!(list(&paths, Some(&folder)).is_empty());
        assert!(!meta_file(&paths, A).exists());
        let none = delete(&paths, Some(&folder), &format!("{A}.dump")).unwrap_err();
        assert_eq!(none.code, "NO_BACKUP");
        assert_eq!(
            delete(&paths, None, "../x.dump").unwrap_err().code,
            "NO_BACKUP"
        );
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_schedule_counts_only_automatic_backups() {
        let (tmp, paths) = data("due");
        let schedule = Schedule::default();
        let now: jiff::Zoned = "2026-12-04T09:00:00+07:00[Asia/Ho_Chi_Minh]"
            .parse()
            .unwrap();
        assert!(due(&paths, &schedule, &now), "never backed up");
        // 2026-12-03T20:00Z is 03:00 on the 4th in Ho Chi Minh City, after that day's 02:00.
        dump(&paths, "hub-2026-12-03T20-00-00-000Z", Some(Kind::Manual));
        std::fs::write(paths.backups().join(LAST_SUCCESS), "{}").unwrap();
        dump(&paths, "hub-2026-12-02T20-00-00-000Z", Some(Kind::Auto));
        assert!(
            due(&paths, &schedule, &now),
            "a backup by hand is not the day's"
        );
        dump(&paths, "hub-2026-12-03T19-30-00-000Z", Some(Kind::Auto));
        assert!(!due(&paths, &schedule, &now));
        let off = Schedule {
            enabled: false,
            ..Schedule::default()
        };
        assert!(!due(&paths, &off, &now));
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn before_any_described_backup_the_last_one_counts() {
        let (tmp, paths) = data("due-old");
        dump(&paths, A, None);
        std::fs::write(paths.backups().join(LAST_SUCCESS), "{}").unwrap();
        let last = last_auto(&paths).unwrap();
        assert!(jiff::Timestamp::now().duration_since(last).as_secs() < 60);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_settings_round_trip() {
        let tmp = super::super::test_dir("settings");
        let paths = Paths::new(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert_eq!(Settings::load(&paths), Settings::default());
        assert_eq!(Settings::default().keep, KEEP);
        assert!(!Settings::default().with_config);
        // Settings saved by an earlier app keep their folder and get the defaults for the rest.
        std::fs::write(tmp.join(SETTINGS), r#"{"backupFolder":"/x"}"#).unwrap();
        assert_eq!(
            Settings::load(&paths),
            Settings {
                backup_folder: Some("/x".into()),
                ..Settings::default()
            }
        );
        let s = Settings {
            backup_folder: Some(tmp.join("Tài liệu")),
            keep: 7,
            with_config: true,
            ..Settings::default()
        };
        s.save(&paths).unwrap();
        assert_eq!(Settings::load(&paths), s);
        for bad in [
            Settings {
                keep: 0,
                ..s.clone()
            },
            Settings {
                keep: KEEP_MAX + 1,
                ..s.clone()
            },
            Settings {
                schedule: Schedule {
                    at: "24:00".into(),
                    ..Schedule::default()
                },
                ..s.clone()
            },
        ] {
            assert_eq!(bad.save(&paths).unwrap_err().code, "BACKUP_SETTINGS");
        }
        assert!(free_bytes(&tmp).is_some_and(|b| b > 0));
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
