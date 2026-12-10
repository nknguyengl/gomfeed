//! Changes that replace what runs or what the database holds: a server update, a restore, deleting the
//! data. Each takes a dump of the database first and writes a marker naming it; until the new state has
//! started, a failure (or the app ending half way, then the next start) puts the dump back and runs the
//! version that ran before. The daily backup and update check run from `tick`.
//!
//! The marker goes once the work is done. If removing it fails, `Saved::committed` names its dump, so
//! the next start does not undo finished work.
use super::backup::{self, Settings};
use super::postgres::Postgres;
use super::secrets::{self, Secrets};
use super::services::Layout;
use super::{
    Paths, Saved, ServerError, Source, Step, Supervisor, log, payload, pick_port, port_free,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const MARKER: &str = "maintenance.json";
/// Room an update needs besides the dump: the archive and the unpacked payload.
const PAYLOAD_ROOM: u64 = 2 << 30;
/// How often the app looks for a newer server, and how long after it starts it first does.
const CHECK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
pub const FIRST_CHECK: Duration = Duration::from_secs(10 * 60);
/// How long the scheduler waits after a failed daily backup before it tries again.
const BACKUP_RETRY: Duration = Duration::from_secs(60 * 60);
/// The dump taken before an update or a restore prunes nothing: the backup being restored may be old.
const PRE_DUMP_KEEP_DAYS: u32 = 36_500;

/// Work in progress, written before the database is touched and removed once the new state runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    /// The version that ran before.
    pub from: String,
    /// The version being moved to (the same as `from` for a restore).
    pub to: String,
    /// The dump of the database as it was, once taken.
    pub dump: Option<PathBuf>,
}

impl Marker {
    /// The marker an unfinished task left, if any. One that cannot be read stops the start: guessing
    /// could undo finished work or keep a half-made change.
    pub fn load(paths: &Paths) -> Result<Option<Self>, ServerError> {
        let file = paths.root.join(MARKER);
        let bytes = match std::fs::read(&file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(ServerError::io(&format!("read {}", file.display()), e)),
        };
        serde_json::from_slice(&bytes).map(Some).map_err(|e| {
            ServerError::new(
                "MAINTENANCE_PENDING",
                &format!(
                    "{} cannot be read ({e}): an update or restore did not finish",
                    file.display()
                ),
            )
        })
    }

    fn save(&self, paths: &Paths) -> Result<(), ServerError> {
        let json = serde_json::to_vec_pretty(self).expect("marker serializes");
        let tmp = paths.root.join(format!("{MARKER}.tmp"));
        secrets::write_private(&tmp, &json)
            .and_then(|_| std::fs::rename(&tmp, paths.root.join(MARKER)))
            .map_err(|e| ServerError::io("write the maintenance marker", e))
    }

    /// Removes the marker, trying a few times (on Windows another program can hold the file a moment).
    fn clear(paths: &Paths) -> std::io::Result<()> {
        let file = paths.root.join(MARKER);
        let mut tries = 0;
        loop {
            match std::fs::remove_file(&file) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(_) if tries < 4 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(250));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

/// What a maintenance task is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Task {
    Update,
    Restore,
    Backup,
    Delete,
}

/// Maintenance state for the window.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    /// The task running now.
    pub task: Option<Task>,
    /// The version an update in progress moves to.
    pub update_to: Option<String>,
    /// A newer server that needs a newer app than this one.
    pub app_too_old: Option<String>,
    /// The last update or restore that failed and was undone.
    pub failure: Option<ServerError>,
    /// The disk has too little room: backups and updates wait.
    pub low_disk: bool,
    /// The last scheduled backup's failure, until one succeeds.
    pub backup_error: Option<ServerError>,
}

/// Where an update's payload comes from.
pub enum Target {
    /// The published release of a version.
    Version(String),
    /// A release folder on disk, checked against `keys` (tests).
    Release { dir: PathBuf, keys: Vec<[u8; 32]> },
}

/// What a check for updates found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "outcome", content = "version")]
pub enum Checked {
    UpToDate,
    Updated(String),
}

impl Supervisor {
    fn set_work(&self, f: impl FnOnce(&mut Work)) {
        f(&mut self.work.lock().unwrap());
    }

    pub fn work(&self) -> Work {
        self.work.lock().unwrap().clone()
    }

    pub(super) fn note(&self, line: &str) {
        log::shared(self.paths.logs().join("supervisor.log"))
            .lock()
            .unwrap()
            .line(line);
    }

    /// Runs `f` against a Postgres of `payload` started on its own, without the hub or the web app.
    fn with_database<T>(
        &self,
        payload: &Path,
        f: impl FnOnce(&Postgres, &Layout, &Secrets, u16) -> Result<T, ServerError>,
    ) -> Result<T, ServerError> {
        let secrets = secrets::load_or_create(&self.paths.secrets())?;
        self.check_quitting()?;
        let pg = Postgres::new(payload, &self.paths);
        pg.clear_stale()?;
        let port = match Saved::load(&self.paths).pg_port.filter(|p| port_free(*p)) {
            Some(port) => port,
            None => pick_port()?,
        };
        pg.configure(port)?;
        pg.start(&self.job)?;
        let out = f(&pg, &Layout::new(payload), &secrets, port);
        pg.stop();
        out
    }

    fn dump_with(&self, payload: &Path) -> Result<PathBuf, ServerError> {
        self.with_database(payload, |_, layout, secrets, port| {
            backup::take(
                layout,
                &self.paths,
                secrets,
                port,
                &self.job,
                PRE_DUMP_KEEP_DAYS,
            )
        })
    }

    fn replace_with(&self, payload: &Path, dump: &Path) -> Result<(), ServerError> {
        self.with_database(payload, |pg, layout, secrets, port| {
            backup::replace_database(pg, layout, &self.paths, secrets, port, dump, &self.job)
        })
    }

    /// Puts back the database in `dump` and makes `from` the version in use again; nothing runs.
    fn roll_back(&self, from: &str, dump: &Path) -> Result<(), ServerError> {
        self.note(&format!(
            "putting back the database from {} with server {from}",
            dump.display()
        ));
        payload::set_current(&self.paths, from)?;
        self.edit_saved(|s| s.version = Some(from.into()));
        self.replace_with(&self.paths.payload(from), dump)?;
        self.commit(dump);
        Ok(())
    }

    /// Marks the task whose marker names `dump` as done: removes the marker, or when that fails,
    /// records the dump so the next start leaves the work as it is. True when the marker is gone.
    fn commit(&self, dump: &Path) -> bool {
        match Marker::clear(&self.paths) {
            Ok(()) => true,
            Err(e) => {
                self.note(&format!("the maintenance marker could not be removed: {e}"));
                self.edit_saved(|s| s.committed = Some(dump.to_path_buf()));
                false
            }
        }
    }

    /// Finishes what an earlier run left half done (the app ended during an update or a restore).
    /// Called by every start, before anything runs.
    pub(super) fn recover(&self) -> Result<(), ServerError> {
        let Some(marker) = Marker::load(&self.paths)? else {
            return Ok(());
        };
        if marker.dump.is_some() && marker.dump == Saved::load(&self.paths).committed {
            // The work finished; only removing the marker failed.
            if let Err(e) = Marker::clear(&self.paths) {
                self.note(&format!(
                    "the maintenance marker still cannot be removed: {e}"
                ));
            }
            return Ok(());
        }
        self.note(&format!(
            "an earlier run stopped while moving from {} to {}",
            marker.from, marker.to
        ));
        match &marker.dump {
            Some(dump) => self.roll_back(&marker.from, dump),
            // Nothing was changed before the dump was taken.
            None => {
                payload::set_current(&self.paths, &marker.from)?;
                let _ = Marker::clear(&self.paths);
                Ok(())
            }
        }
    }

    /// Refuses a new update or restore while an earlier one's marker is still there (a start runs
    /// `recover` first, so this is a marker that could not be removed, or one left by a damaged run).
    fn check_no_marker(&self) -> Result<(), ServerError> {
        let Some(marker) = Marker::load(&self.paths)? else {
            return Ok(());
        };
        if marker.dump.is_some()
            && marker.dump == Saved::load(&self.paths).committed
            && Marker::clear(&self.paths).is_ok()
        {
            return Ok(());
        }
        Err(ServerError::new(
            "MAINTENANCE_PENDING",
            &format!(
                "an update or restore from {} to {} has not finished: restart Gomfeed",
                marker.from, marker.to
            ),
        ))
    }

    /// Writes the marker and takes the dump of the database as it is (with `from`'s Postgres), the
    /// first steps of an update or a restore. Nothing runs. On failure the marker is removed again:
    /// nothing was changed.
    fn begin(&self, from: &str, to: &str, progress: &dyn Fn(Step)) -> Result<PathBuf, ServerError> {
        let mut marker = Marker {
            from: from.into(),
            to: to.into(),
            dump: None,
        };
        marker.save(&self.paths)?;
        progress(Step::Backup);
        let taken = self.dump_with(&self.paths.payload(from)).and_then(|dump| {
            marker.dump = Some(dump.clone());
            marker.save(&self.paths).map(|_| dump)
        });
        if taken.is_err() {
            // A marker left here without a dump only makes the next start keep `from`.
            let _ = Marker::clear(&self.paths);
        }
        taken
    }

    /// Starts the server again after `e` stopped a task before anything changed. Returns `e`, with the
    /// reason the start failed too when it did.
    fn resume(self: &Arc<Self>, e: ServerError, progress: &dyn Fn(Step)) -> ServerError {
        match self.start_locked(Source::Download, progress) {
            Ok(()) => e,
            Err(start) => ServerError::new(
                &e.code,
                &format!(
                    "{}; the server did not start again: {}",
                    e.message, start.message
                ),
            ),
        }
    }

    /// After `e` failed a change: puts the database in `dump` and the version `from` back, starts it,
    /// and returns `code` with `what` failed. `ROLLBACK_FAILED` when the data could not be put back.
    fn undo(
        self: &Arc<Self>,
        from: &str,
        dump: &Path,
        e: ServerError,
        code: &str,
        what: &str,
        progress: &dyn Fn(Step),
    ) -> ServerError {
        self.stop();
        progress(Step::Restore);
        if let Err(back) = self.roll_back(from, dump) {
            return ServerError::new(
                "ROLLBACK_FAILED",
                &format!(
                    "{what} ({}), and putting the data of {} back failed: {}",
                    e.message,
                    dump.display(),
                    back.message
                ),
            );
        }
        let message = match self.start_locked(Source::Download, progress) {
            Ok(()) => format!(
                "{what}, so {from} and its data were put back: {}",
                e.message
            ),
            Err(start) => format!(
                "{what}, so {from} and its data were put back, but the server did not start again: {} ({})",
                start.message, e.message
            ),
        };
        ServerError::new(code, &message)
    }

    /// After a start: moves to the release this app was built for when the one in use is older and
    /// moving to it has not failed before.
    pub fn catch_up(self: &Arc<Self>, progress: &dyn Fn(Step)) -> Result<Checked, ServerError> {
        let _guard = self.maint.lock().unwrap();
        if !self.wants_update() {
            return Ok(Checked::UpToDate);
        }
        let result = self.apply(payload::SERVER_VERSION.into(), progress);
        self.set_work(|w| w.failure = result.as_ref().err().cloned());
        result
    }

    /// Whether the version in use is older than the one this app was built for, and moving to that one
    /// has not already failed.
    fn wants_update(&self) -> bool {
        let Some(current) = payload::current_version(&self.paths) else {
            return false;
        };
        payload::newer(payload::SERVER_VERSION, &current)
            && Saved::load(&self.paths).failed_update.as_deref() != Some(payload::SERVER_VERSION)
    }

    /// Moves the server to `target`: installs it beside the one in use, stops everything, dumps the
    /// database, switches and starts. A failure puts the dump and the version before back, starts that
    /// one, and returns `UPDATE_FAILED`.
    pub fn update(
        self: &Arc<Self>,
        target: Target,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.update_locked(target, progress)
    }

    fn update_locked(
        self: &Arc<Self>,
        target: Target,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        let from = payload::current_version(&self.paths)
            .ok_or_else(|| ServerError::new("NO_PAYLOAD", "no server is installed to update"))?;
        self.check_no_marker()?;
        backup::check_space(&self.paths, PAYLOAD_ROOM)?;
        let (to, dir) = match target {
            Target::Version(v) => {
                let dir = payload::fetch(&self.paths, &v, &|got, total| {
                    progress(Step::Download { got, total })
                })?;
                (v, dir)
            }
            Target::Release { dir, keys } => {
                progress(Step::Unpack);
                payload::install_release_dir(&self.paths, &dir, &keys)?
            }
        };
        if to == from {
            return Ok(());
        }
        let cluster =
            std::fs::read_to_string(self.paths.pgdata().join("PG_VERSION")).unwrap_or_default();
        let bundled = postgres_major(&dir);
        if bundled.as_deref() != Some(cluster.trim()) {
            return Err(ServerError::new(
                "PG_MAJOR",
                &format!(
                    "server {to} brings Postgres {}, the data is Postgres {}: a major upgrade is not supported",
                    bundled.unwrap_or_default(),
                    cluster.trim()
                ),
            ));
        }
        self.set_work(|w| {
            w.task = Some(Task::Update);
            w.update_to = Some(to.clone());
        });
        let result = self.switch(&from, &to, progress);
        self.set_work(|w| {
            w.task = None;
            w.update_to = None;
            w.failure = result.as_ref().err().cloned();
            if result.is_ok() {
                w.app_too_old = None;
            }
        });
        // A failure because the app is quitting says nothing about the version.
        if !self.quitting() {
            self.edit_saved(|s| s.failed_update = result.is_err().then(|| to.clone()));
        }
        result
    }

    fn switch(
        self: &Arc<Self>,
        from: &str,
        to: &str,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        self.note(&format!("updating the server from {from} to {to}"));
        self.stop();
        let dump = self
            .begin(from, to, progress)
            .map_err(|e| self.resume(e, progress))?;
        if let Err(e) = payload::set_current(&self.paths, to) {
            // Nothing changed: the dump is the data as it is.
            self.commit(&dump);
            return Err(self.resume(e, progress));
        }
        match self.start_locked(Source::Download, progress) {
            Ok(()) => {
                // The version before stays while the marker does: the next start would go back to it.
                if self.commit(&dump) {
                    self.remove_other_payloads(to);
                }
                self.note(&format!("the server runs {to}"));
                Ok(())
            }
            Err(e) => {
                self.note(&format!("server {to} did not start: {e}"));
                let what = format!("server {to} did not start");
                let err = self.undo(from, &dump, e, "UPDATE_FAILED", &what, progress);
                if err.code == "UPDATE_FAILED" {
                    // The failed version goes: a retry installs it again.
                    self.remove_other_payloads(from);
                }
                Err(err)
            }
        }
    }

    /// Deletes the payloads other than `keep`, and whatever an unpack or a download left.
    fn remove_other_payloads(&self, keep: &str) {
        if let Ok(entries) = std::fs::read_dir(self.paths.payloads()) {
            for e in entries.flatten() {
                if e.path().is_dir() && e.file_name() != keep {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
        }
        if let Ok(entries) = std::fs::read_dir(self.paths.downloads()) {
            for e in entries.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    /// The newest server this app should run, if it is newer than the one in use: the release this app
    /// was built for, or a newer published one.
    fn find_update(&self) -> Result<Option<String>, ServerError> {
        let Some(current) = payload::current_version(&self.paths) else {
            return Ok(None);
        };
        let mut want = payload::SERVER_VERSION.to_string();
        if let Some(latest) = payload::latest()?
            && payload::newer(&latest, &want)
        {
            want = latest;
        }
        Ok(payload::newer(&want, &current).then_some(want))
    }

    /// Looks for a newer server and moves to it (the window's button: an update that failed before is
    /// tried again).
    pub fn check_update(self: &Arc<Self>, progress: &dyn Fn(Step)) -> Result<Checked, ServerError> {
        let _guard = self.maint.lock().unwrap();
        *self.next_check.lock().unwrap() = SystemTime::now() + CHECK_EVERY;
        let result = match self.find_update() {
            Ok(Some(want)) => self.apply(want, progress),
            Ok(None) => Ok(Checked::UpToDate),
            Err(e) => Err(e),
        };
        self.set_work(|w| w.failure = result.as_ref().err().cloned());
        result
    }

    fn apply(
        self: &Arc<Self>,
        want: String,
        progress: &dyn Fn(Step),
    ) -> Result<Checked, ServerError> {
        match self.update_locked(Target::Version(want.clone()), progress) {
            Ok(()) => Ok(Checked::Updated(want)),
            Err(e) if e.code == "APP_TOO_OLD" => {
                self.set_work(|w| w.app_too_old = Some(want.clone()));
                // The newest release needs a newer app; the one this app was built for may still be
                // newer than the one in use.
                let own = payload::SERVER_VERSION;
                let behind = payload::current_version(&self.paths)
                    .is_some_and(|current| payload::newer(own, &current));
                if want != own && behind {
                    return self
                        .update_locked(Target::Version(own.into()), progress)
                        .map(|()| Checked::Updated(own.into()));
                }
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    /// Takes a backup now and copies it to the user's folder.
    pub fn back_up(&self) -> Result<PathBuf, ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.back_up_locked()
    }

    fn back_up_locked(&self) -> Result<PathBuf, ServerError> {
        let (layout, port) = {
            let guard = self.running.lock().unwrap();
            let run = guard
                .as_ref()
                .ok_or_else(|| ServerError::new("NOT_RUNNING", "the server is not running"))?;
            (run.layout.clone(), run.pg_port)
        };
        backup::check_space(&self.paths, 0)?;
        self.set_work(|w| w.task = Some(Task::Backup));
        let secrets = secrets::load_or_create(&self.paths.secrets());
        let result = secrets.and_then(|s| {
            backup::take(&layout, &self.paths, &s, port, &self.job, backup::KEEP_DAYS)
        });
        let result = result.and_then(|dump| {
            if let Some(folder) = Settings::load(&self.paths).backup_folder {
                backup::copy_out(&dump, &folder, SystemTime::now())?;
            }
            Ok(dump)
        });
        self.set_work(|w| {
            w.task = None;
            w.backup_error = result.as_ref().err().cloned();
        });
        result
    }

    /// Replaces the database with the backup `name`, after a dump of it as it is now. A failure puts
    /// that dump back and returns `RESTORE_FAILED`.
    pub fn restore(
        self: &Arc<Self>,
        name: &str,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        let folder = Settings::load(&self.paths).backup_folder;
        let file = backup::find(&self.paths, folder.as_deref(), name)
            .ok_or_else(|| ServerError::new("NO_BACKUP", &format!("no backup named {name}")))?;
        let current = payload::current_version(&self.paths)
            .ok_or_else(|| ServerError::new("NO_PAYLOAD", "no server is installed"))?;
        self.check_no_marker()?;
        backup::check_space(&self.paths, 0)?;
        self.set_work(|w| w.task = Some(Task::Restore));
        let result = self.restore_from(&current, &file, progress);
        self.set_work(|w| {
            w.task = None;
            w.failure = result.as_ref().err().cloned();
        });
        result
    }

    fn restore_from(
        self: &Arc<Self>,
        current: &str,
        file: &Path,
        progress: &dyn Fn(Step),
    ) -> Result<(), ServerError> {
        self.note(&format!("restoring {}", file.display()));
        self.stop();
        let before = self
            .begin(current, current, progress)
            .map_err(|e| self.resume(e, progress))?;
        progress(Step::Restore);
        let restored = self
            .replace_with(&self.paths.payload(current), file)
            .and_then(|_| self.start_locked(Source::Download, progress));
        match restored {
            Ok(()) => {
                self.commit(&before);
                Ok(())
            }
            Err(e) => Err(self.undo(
                current,
                &before,
                e,
                "RESTORE_FAILED",
                "the restore failed",
                progress,
            )),
        }
    }

    /// Stops the server and deletes its data folder: the database, backups kept there, payloads, logs
    /// and secrets. Backups copied to the user's folder stay.
    pub fn delete_data(&self) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.set_work(|w| w.task = Some(Task::Delete));
        self.stop();
        // The tunnel's sign-in goes with the folder: its computer leaves the tailnet's list first.
        if self.paths.tunnel().join(super::remote::STATE_FILE).exists() {
            self.log_out_tunnel();
        }
        let result = self.stop_postgres().and_then(|()| self.paths.delete());
        *self.work.lock().unwrap() = Work::default();
        result
    }

    /// The scheduler's pass, once a minute while the app runs: notes a low disk, takes the daily backup
    /// when it is due, and looks for a newer server once a day, moving to it while no job runs. Does
    /// nothing while the server is not running or other work holds it.
    pub fn tick(self: &Arc<Self>, progress: &dyn Fn(Step)) {
        if self.status().phase != super::Phase::Running {
            return;
        }
        self.keep_share();
        let Ok(_guard) = self.maint.try_lock() else {
            return;
        };
        let low = backup::free_bytes(&self.paths.root)
            .is_some_and(|free| free < backup::room_needed(&self.paths, 0));
        self.set_work(|w| w.low_disk = low);
        let now = SystemTime::now();
        let retry_at = *self.next_backup.lock().unwrap();
        if !low && now >= retry_at && backup::due(&self.paths, now) {
            match self.back_up_locked() {
                Ok(dump) => self.note(&format!("backup {} taken", dump.display())),
                Err(e) => {
                    *self.next_backup.lock().unwrap() = now + BACKUP_RETRY;
                    self.note(&format!("the backup failed: {e}"));
                }
            }
        }
        if now < *self.next_check.lock().unwrap() {
            return;
        }
        *self.next_check.lock().unwrap() = now + CHECK_EVERY;
        let want = match self.find_update() {
            Ok(Some(want)) => want,
            Ok(None) => return,
            Err(e) => {
                self.note(&format!("looking for a server update failed: {e}"));
                return;
            }
        };
        let failed_before = Saved::load(&self.paths).failed_update.as_deref() == Some(&want);
        if failed_before || low || self.status().awake {
            return;
        }
        if let Err(e) = self.apply(want, progress) {
            self.note(&format!("the server update failed: {e}"));
        }
    }
}

/// The major version of the Postgres in a payload, from `postgres --version`.
fn postgres_major(payload: &Path) -> Option<String> {
    let exe = format!("postgres{}", std::env::consts::EXE_SUFFIX);
    let mut cmd = crate::process::command(payload.join("postgres").join("bin").join(exe));
    cmd.arg("--version").env_clear().envs(super::base_env(None));
    let out = crate::process::run(cmd, Duration::from_secs(30), |_| {}, |_, _| {}).ok()?;
    major_of(&out.stdout)
}

/// `postgres (PostgreSQL) 18.1` is major 18.
fn major_of(text: &str) -> Option<String> {
    let version = text.split_whitespace().last()?;
    let major = version.split(['.', 'b', 'r']).next()?;
    (!major.is_empty() && major.chars().all(|c| c.is_ascii_digit())).then(|| major.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_postgres_major_version() {
        assert_eq!(
            major_of("postgres (PostgreSQL) 18.1\n").as_deref(),
            Some("18")
        );
        assert_eq!(
            major_of("postgres (PostgreSQL) 19beta1").as_deref(),
            Some("19")
        );
        assert_eq!(major_of(""), None);
        assert_eq!(major_of("postgres (PostgreSQL) x"), None);
    }

    #[test]
    fn the_marker_round_trips() {
        let tmp = super::super::test_dir("marker");
        let paths = Paths::new(&tmp);
        assert_eq!(Marker::load(&paths).unwrap(), None);
        let m = Marker {
            from: "0.1.0".into(),
            to: "0.2.0".into(),
            dump: Some(tmp.join("backups").join("hub-x.dump")),
        };
        m.save(&paths).unwrap();
        assert_eq!(Marker::load(&paths).unwrap(), Some(m));
        Marker::clear(&paths).unwrap();
        assert_eq!(Marker::load(&paths).unwrap(), None);
        std::fs::write(tmp.join(MARKER), b"{").unwrap();
        assert_eq!(
            Marker::load(&paths).unwrap_err().code,
            "MAINTENANCE_PENDING"
        );
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_start_after_a_cut_before_the_dump_keeps_the_old_version() {
        let tmp = super::super::test_dir("recover");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        for v in ["0.1.0", "0.2.0"] {
            std::fs::create_dir_all(paths.payload(v)).unwrap();
            std::fs::write(paths.payload(v).join("VERSION"), v).unwrap();
        }
        payload::set_current(&paths, "0.1.0").unwrap();
        Marker {
            from: "0.1.0".into(),
            to: "0.2.0".into(),
            dump: None,
        }
        .save(&paths)
        .unwrap();
        let sup = Supervisor::new(paths.clone(), false).unwrap();
        sup.recover().unwrap();
        assert_eq!(payload::current_version(&paths).as_deref(), Some("0.1.0"));
        assert_eq!(Marker::load(&paths).unwrap(), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn finished_work_whose_marker_stayed_is_not_undone() {
        let tmp = super::super::test_dir("committed");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        for v in ["0.1.0", "0.2.0"] {
            std::fs::create_dir_all(paths.payload(v)).unwrap();
            std::fs::write(paths.payload(v).join("VERSION"), v).unwrap();
        }
        payload::set_current(&paths, "0.2.0").unwrap();
        let dump = paths.backups().join("hub-2026-12-09T10-00-00-000Z.dump");
        Marker {
            from: "0.1.0".into(),
            to: "0.2.0".into(),
            dump: Some(dump.clone()),
        }
        .save(&paths)
        .unwrap();
        let sup = Supervisor::new(paths.clone(), false).unwrap();
        assert_eq!(
            sup.check_no_marker().unwrap_err().code,
            "MAINTENANCE_PENDING"
        );
        let mut saved = Saved::load(&paths);
        saved.committed = Some(dump);
        saved.save(&paths);
        sup.recover().unwrap();
        assert_eq!(payload::current_version(&paths).as_deref(), Some("0.2.0"));
        assert_eq!(Marker::load(&paths).unwrap(), None);
        sup.check_no_marker().unwrap();
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
