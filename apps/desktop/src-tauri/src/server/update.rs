//! Changes that replace what runs or what the database holds: a server update, a restore, deleting the
//! data. Each takes a dump of the database first and writes a marker naming it; until the new state has
//! started, a failure (or the app ending half way, then the next start) puts the dump back and runs the
//! version that ran before. A restore that brings the configuration of another computer keeps a copy of
//! this one's until it is done, and a roll back puts that back too. The scheduled backup and the update
//! check run from `tick`.
//!
//! The marker goes once the work is done. If removing it fails, `Saved::committed` names its dump, so
//! the next start does not undo finished work.
use super::backup::{self, Config, Kind, Settings};
use super::bundle;
use super::docker_import::{self, DockerEnv};
use super::history::{self, Change};
use super::integrations::Integrations;
use super::payload::Channel;
use super::postgres::Postgres;
use super::secrets::{self, Secrets};
use super::services::Layout;
use super::{
    Paths, Saved, ServerError, Source, Step, Supervisor, log, payload, pick_port, port_free,
    run_captured, services,
};
use serde::{Deserialize, Serialize};
use std::fmt;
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
/// How long `hub system check-secrets` may take after a restore.
const CHECK_SECRETS_TIMEOUT: Duration = Duration::from_secs(5 * 60);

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
    /// Looking for a newer server.
    Check,
    /// Downloading a newer server, without installing it.
    Download,
    Update,
    Restore,
    /// Moving a Docker install's data in.
    Import,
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
    /// The newer server the last check found, until it is installed.
    pub available: Option<Available>,
    /// When the last check for a newer server ran (RFC 3339).
    pub checked_at: Option<String>,
}

/// A newer server a check found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    pub version: String,
    /// The release notes, as plain text: they are not signed.
    pub notes: String,
    /// When it was published (RFC 3339).
    pub published_at: Option<String>,
    /// The download's size, from the release's signed index.
    pub bytes: Option<u64>,
}

/// What the scheduler does about newer servers on its own.
#[derive(Debug, Clone, Copy, Default)]
pub struct Policy {
    /// Looks for one once a day.
    pub auto_check: bool,
    /// Downloads one it found, without installing it.
    pub auto_download: bool,
    /// Installs a downloaded one while nobody uses the server.
    pub auto_install: bool,
    pub channel: Channel,
}

/// What a backup's bundle in the user's folder holds besides the dump. Without a folder chosen there
/// is no bundle, and neither is used.
#[derive(Clone, Default)]
pub struct Bundled {
    /// The server's configuration and encryption keys.
    pub with_config: bool,
    /// Encrypts the bundle. Never kept: asked for each time.
    pub password: Option<String>,
}

impl fmt::Debug for Bundled {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Bundled")
            .field("with_config", &self.with_config)
            .field("password", &self.password.is_some())
            .finish()
    }
}

/// Whether the encryption key reads the secrets stored in the data, checked after a restore.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Keys {
    Readable,
    /// Some secrets do not decrypt: the data came from a server with another key. The backup taken
    /// before the restore puts the old data back.
    Unreadable,
    /// The check could not run.
    Unchecked,
}

/// What a restore did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub keys: Keys,
    /// The backup of the data the restore replaced.
    pub before: String,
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

    /// The dump of the database before an update or a restore changes it. Never deleted by the app.
    fn dump_with(&self, payload: &Path) -> Result<PathBuf, ServerError> {
        let version = payload
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        self.with_database(payload, |_, layout, secrets, port| {
            backup::take(
                layout,
                &self.paths,
                secrets,
                port,
                &self.job,
                Kind::BeforeUpdate,
                &version,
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
        // A restore that replaced the configuration kept this computer's beside the dump.
        if let Some(config) = backup::kept_config(&self.paths, dump)? {
            self.put_config(&config)?;
        }
        self.replace_with(&self.paths.payload(from), dump)?;
        self.commit(dump);
        Ok(())
    }

    /// Writes the encryption keys and integrations of `config`, keeping this computer's database
    /// passwords.
    fn put_config(&self, config: &Config) -> Result<(), ServerError> {
        let mut secrets = secrets::load_or_create(&self.paths.secrets())?;
        secrets.hub_kek = config.hub_kek.clone();
        secrets.auth_secret = config.auth_secret.clone();
        secrets::write_private(
            &self.paths.secrets(),
            &serde_json::to_vec_pretty(&secrets).expect("secrets serialize"),
        )
        .map_err(|e| ServerError::io("write the restored keys", e))?;
        config.integrations.save(&self.paths.integrations())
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
        // A bundle being opened when the app ended left its dump half written.
        bundle::sweep_partials(&self.paths.root, None);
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
        // A download the person chose to install when the app quit goes in now.
        if let Some(want) = Saved::load(&self.paths).install_on_quit {
            self.edit_saved(|s| s.install_on_quit = None);
            if self.downloaded_update().as_deref() == Some(want.as_str()) {
                let result = self.apply(want, progress);
                self.set_work(|w| w.failure = result.as_ref().err().cloned());
                if result.is_err() || !self.wants_update() {
                    return result;
                }
            }
        }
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
        if let Err(e) = history::keep_first(&self.paths) {
            self.note(&format!("the version history was not written: {e}"));
        }
        let result = self.switch(&from, &to, progress);
        let recorded = match &result {
            Ok(()) => history::record(&self.paths, &to, Change::Update, Some(&from)),
            Err(e) if e.code == "UPDATE_FAILED" => {
                history::record(&self.paths, &from, Change::Rollback, Some(&to))
            }
            Err(_) => Ok(()),
        };
        if let Err(e) = recorded {
            self.note(&format!("the version history was not written: {e}"));
        }
        self.set_work(|w| {
            w.task = None;
            w.update_to = None;
            w.failure = result.as_ref().err().cloned();
            if result.is_ok() {
                w.app_too_old = None;
                w.available = None;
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

    /// The newest server this app can run on `channel`, if it is newer than the one in use: the newest
    /// published release, or when that needs a newer app (noted in the window), the release this app was
    /// built for. Never an older one: leaving the test channel waits for a newer finished release.
    fn find_update(&self, channel: Channel) -> Result<Option<Available>, ServerError> {
        let Some(current) = payload::current_version(&self.paths) else {
            return Ok(None);
        };
        let published = payload::latest(channel)?;
        let own = payload::SERVER_VERSION;
        let mut too_old = None;
        let mut found = None;
        if let Some(p) = published
            .as_ref()
            .filter(|p| payload::newer(&p.version, &current))
        {
            match payload::release_size(&p.version) {
                Err(e) if e.code == "APP_TOO_OLD" => too_old = Some(p.version.clone()),
                size => {
                    found = Some(Available {
                        version: p.version.clone(),
                        notes: p.notes.clone(),
                        published_at: p.published_at.clone(),
                        bytes: size.ok(),
                    })
                }
            }
        }
        if found.is_none() && payload::newer(own, &current) {
            let same = published.filter(|p| p.version == own);
            found = Some(Available {
                version: own.into(),
                notes: same.as_ref().map(|p| p.notes.clone()).unwrap_or_default(),
                published_at: same.and_then(|p| p.published_at),
                bytes: payload::release_size(own).ok(),
            });
        }
        self.set_work(|w| w.app_too_old = too_old);
        Ok(found)
    }

    /// Looks for a newer server on `channel` (the window's button, or the daily check). Installs nothing.
    pub fn check_for_update(&self, channel: Channel) -> Result<Option<Available>, ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.check_locked(channel)
    }

    fn check_locked(&self, channel: Channel) -> Result<Option<Available>, ServerError> {
        *self.next_check.lock().unwrap() = SystemTime::now() + CHECK_EVERY;
        self.set_work(|w| w.task = Some(Task::Check));
        let found = self.find_update(channel);
        self.set_work(|w| {
            w.task = None;
            w.checked_at = Some(jiff::Timestamp::now().to_string());
            match &found {
                Ok(available) => w.available = available.clone(),
                Err(e) => w.failure = Some(e.clone()),
            }
        });
        found
    }

    /// The newest server downloaded beside the one in use and not installed yet.
    pub fn downloaded_update(&self) -> Option<String> {
        let current = payload::current_version(&self.paths)?;
        payload::installed_versions(&self.paths)
            .into_iter()
            .filter(|v| payload::newer(v, &current))
            .reduce(|a, b| if payload::newer(&b, &a) { b } else { a })
    }

    /// Downloads the newer server the last check found and unpacks it beside the one in use, checked
    /// against its signature; the server keeps running. Returns its version.
    pub fn download_update(&self, progress: &dyn Fn(Step)) -> Result<String, ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.download_locked(progress)
    }

    fn download_locked(&self, progress: &dyn Fn(Step)) -> Result<String, ServerError> {
        let want = self
            .work()
            .available
            .map(|a| a.version)
            .ok_or_else(|| ServerError::new("NO_UPDATE", "no newer server was found"))?;
        backup::check_space(&self.paths, PAYLOAD_ROOM)?;
        self.set_work(|w| w.task = Some(Task::Download));
        let result = payload::fetch(&self.paths, &want, &|got, total| {
            progress(Step::Download { got, total })
        });
        self.set_work(|w| {
            w.task = None;
            w.failure = result.as_ref().err().cloned();
        });
        result.map(|_| want)
    }

    /// Moves to the downloaded server now, or the one the last check found (downloading it first). The
    /// database is dumped first: a failure puts it and the version before back.
    pub fn install_update(
        self: &Arc<Self>,
        progress: &dyn Fn(Step),
    ) -> Result<Checked, ServerError> {
        let _guard = self.maint.lock().unwrap();
        let want = self
            .downloaded_update()
            .or_else(|| self.work().available.map(|a| a.version))
            .ok_or_else(|| ServerError::new("NO_UPDATE", "no newer server was found"))?;
        self.edit_saved(|s| s.install_on_quit = None);
        let result = self.apply(want, progress);
        self.set_work(|w| w.failure = result.as_ref().err().cloned());
        result
    }

    /// Installs the downloaded server at the next start, after the app quits; off forgets it.
    pub fn install_on_quit(&self, on: bool) -> Result<(), ServerError> {
        let want =
            if on {
                Some(self.downloaded_update().ok_or_else(|| {
                    ServerError::new("NO_UPDATE", "no newer server is downloaded")
                })?)
            } else {
                None
            };
        self.edit_saved(|s| s.install_on_quit = want);
        Ok(())
    }

    /// The downloaded server the next start installs, if the person chose so.
    pub fn pending_on_quit(&self) -> Option<String> {
        Saved::load(&self.paths).install_on_quit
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

    /// Takes a backup now and copies it to the user's folder, as a bundle holding what `bundled` says.
    pub fn back_up(&self, kind: Kind, bundled: &Bundled) -> Result<PathBuf, ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.back_up_locked(kind, bundled)
    }

    fn back_up_locked(&self, kind: Kind, bundled: &Bundled) -> Result<PathBuf, ServerError> {
        let (layout, port) = {
            let guard = self.running.lock().unwrap();
            let run = guard
                .as_ref()
                .ok_or_else(|| ServerError::new("NOT_RUNNING", "the server is not running"))?;
            (run.layout.clone(), run.pg_port)
        };
        let settings = Settings::load(&self.paths);
        // A password or the configuration only go in the folder's bundle.
        if settings.backup_folder.is_none() && (bundled.with_config || bundled.password.is_some()) {
            return Err(ServerError::new(
                "NO_BACKUP_FOLDER",
                "choose a folder for the backup's copy first",
            ));
        }
        backup::check_space(&self.paths, 0)?;
        self.set_work(|w| w.task = Some(Task::Backup));
        let version = payload::current_version(&self.paths).unwrap_or_default();
        let taken = secrets::load_or_create(&self.paths.secrets()).and_then(|s| {
            backup::take(&layout, &self.paths, &s, port, &self.job, kind, &version)
                .map(|dump| (s, dump))
        });
        let result = taken.as_ref().map_err(Clone::clone).and_then(|(s, dump)| {
            if let Some(folder) = &settings.backup_folder {
                let config = if bundled.with_config {
                    Some(Config::of(&self.paths, s)?.to_json())
                } else {
                    None
                };
                backup::copy_out(
                    &self.paths,
                    dump,
                    folder,
                    config.as_deref(),
                    bundled.password.as_deref(),
                )?;
            }
            Ok(dump.clone())
        });
        // A new automatic backup in the data folder counts even when its copy failed.
        if kind == Kind::Auto && taken.is_ok() {
            for gone in backup::prune(
                &self.paths,
                settings.backup_folder.as_deref(),
                settings.keep,
            ) {
                self.note(&format!(
                    "backup {gone} deleted: more than {} kept",
                    settings.keep
                ));
            }
        }
        self.set_work(|w| {
            w.task = None;
            w.backup_error = result.as_ref().err().cloned();
        });
        result
    }

    /// Deletes the backup `name` in the data folder and the user's folder.
    pub fn delete_backup(&self, name: &str) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        // The dump an unfinished update or restore would put back stays.
        let pending = Marker::load(&self.paths)?
            .and_then(|m| m.dump)
            .and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned()));
        if pending.is_some_and(|dump| backup::same_backup(&dump, name)) {
            return Err(ServerError::new(
                "BACKUP_IN_USE",
                "this backup holds the data an unfinished update or restore puts back",
            ));
        }
        let folder = Settings::load(&self.paths).backup_folder;
        backup::delete(&self.paths, folder.as_deref(), name)?;
        self.note(&format!("backup {name} deleted"));
        Ok(())
    }

    /// Writes the backup `name` as a bundle into `folder`, holding what `bundled` says.
    pub fn export_backup(
        &self,
        name: &str,
        folder: &Path,
        bundled: &Bundled,
    ) -> Result<PathBuf, ServerError> {
        let _guard = self.maint.lock().unwrap();
        let dump = backup::find(&self.paths, None, name)
            .filter(|f| !backup::is_bundle(&f.to_string_lossy()))
            .ok_or_else(|| ServerError::new("NO_BACKUP", &format!("no backup named {name}")))?;
        let config = if bundled.with_config {
            let s = secrets::load_or_create(&self.paths.secrets())?;
            Some(Config::of(&self.paths, &s)?.to_json())
        } else {
            None
        };
        backup::copy_out(
            &self.paths,
            &dump,
            folder,
            config.as_deref(),
            bundled.password.as_deref(),
        )
    }

    /// Replaces the database with the backup `name`, after a dump of it as it is now. A bundle with a
    /// password needs it. A failure puts that dump back and returns `RESTORE_FAILED`.
    pub fn restore(
        self: &Arc<Self>,
        name: &str,
        password: Option<&str>,
        progress: &dyn Fn(Step),
    ) -> Result<Restored, ServerError> {
        let folder = Settings::load(&self.paths).backup_folder;
        let file = backup::find(&self.paths, folder.as_deref(), name)
            .ok_or_else(|| ServerError::new("NO_BACKUP", &format!("no backup named {name}")))?;
        self.restore_file(&file, password, progress)
    }

    /// Replaces the database with the backup in `file`: a dump, or a bundle (from this computer or
    /// another) whose configuration replaces this one's keys too. The data as it is now is dumped first
    /// and stays: a failure puts it back and returns `RESTORE_FAILED`. A restore whose keys do not read
    /// the restored data is kept, and says so: the dump taken before it is there to go back.
    pub fn restore_file(
        self: &Arc<Self>,
        file: &Path,
        password: Option<&str>,
        progress: &dyn Fn(Step),
    ) -> Result<Restored, ServerError> {
        let _guard = self.maint.lock().unwrap();
        let current = payload::current_version(&self.paths)
            .ok_or_else(|| ServerError::new("NO_PAYLOAD", "no server is installed"))?;
        self.check_no_marker()?;
        // Read before anything stops: a wrong file, a wrong password or a newer server changes nothing.
        let content = backup::content_of(file)?;
        let unpacked = if content == backup::Content::Bundle {
            backup::check_space(&self.paths, file_len(file))?;
            let unpacked = bundle::unpack(file, password, &self.paths.root)?;
            if payload::newer(&unpacked.manifest.server_version, &current) {
                return Err(ServerError::new(
                    "BACKUP_NEWER",
                    &format!(
                        "this backup is from server {}, newer than {current}: update first",
                        unpacked.manifest.server_version
                    ),
                ));
            }
            Some(unpacked)
        } else {
            backup::check_space(&self.paths, 0)?;
            None
        };
        let config = match &unpacked {
            Some(u) => u.config.as_deref().map(Config::parse).transpose()?,
            // A dump taken before a restore replaced the configuration goes back with it.
            None => backup::kept_config(&self.paths, file)?,
        };
        let dump = unpacked
            .as_ref()
            .map_or_else(|| file.to_path_buf(), |u| u.dump.path().to_path_buf());
        self.set_work(|w| w.task = Some(Task::Restore));
        let result = self.restore_from(&current, &dump, config.as_ref(), Change::Restore, progress);
        drop(unpacked);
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
        config: Option<&Config>,
        change: Change,
        progress: &dyn Fn(Step),
    ) -> Result<Restored, ServerError> {
        self.note(&format!("restoring {}", file.display()));
        self.stop();
        let before = self
            .begin(current, current, progress)
            .map_err(|e| self.resume(e, progress))?;
        progress(Step::Restore);
        let restored = self
            .keep_own_config(&before, config.is_some())
            .and_then(|_| self.replace_with(&self.paths.payload(current), file))
            .and_then(|_| config.map_or(Ok(()), |c| self.put_config(c)))
            .and_then(|_| self.start_locked(Source::Download, progress));
        match restored {
            Ok(()) => {
                self.commit(&before);
                if let Err(e) = history::record(&self.paths, current, change, None) {
                    self.note(&format!("the version history was not written: {e}"));
                }
                let keys = self.check_keys();
                if keys != Keys::Readable {
                    self.note(&format!(
                        "after the restore the keys were {keys:?}; {} holds the data before it",
                        before.display()
                    ));
                }
                Ok(Restored {
                    keys,
                    before: file_name_of(&before),
                })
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

    /// Replaces the database with a Docker install's `dump` and the configuration with its keys and
    /// settings, after a backup of the data as it is now. A dump this server cannot take changes
    /// nothing.
    pub fn import_docker(
        self: &Arc<Self>,
        dump: &Path,
        env: &DockerEnv,
        progress: &dyn Fn(Step),
    ) -> Result<Restored, ServerError> {
        let _guard = self.maint.lock().unwrap();
        let current = payload::current_version(&self.paths)
            .ok_or_else(|| ServerError::new("NO_PAYLOAD", "no server is installed"))?;
        self.check_no_marker()?;
        if backup::content_of(dump)? != backup::Content::Dump {
            return Err(ServerError::new(
                "BACKUP_CORRUPT",
                "this file is not a database dump",
            ));
        }
        backup::check_space(&self.paths, file_len(dump))?;
        let payload = self.paths.payload(&current);
        let pg_restore = Postgres::new(&payload, &self.paths).tool("pg_restore");
        docker_import::check_dump(&pg_restore, dump, &payload, &self.job)?;
        let config = env.config(&Integrations::load(&self.paths.integrations())?);
        self.set_work(|w| w.task = Some(Task::Import));
        let result = self.restore_from(
            &current,
            dump,
            Some(&config),
            Change::DockerImport,
            progress,
        );
        self.set_work(|w| {
            w.task = None;
            w.failure = result.as_ref().err().cloned();
        });
        result
    }

    /// Before a restore replaces the configuration: keeps this computer's beside `before`, the dump of its
    /// data, so going back to that dump (a roll back, or a restore of it later) brings its keys too.
    fn keep_own_config(&self, before: &Path, replaced: bool) -> Result<(), ServerError> {
        if !replaced {
            return Ok(());
        }
        let secrets = secrets::load_or_create(&self.paths.secrets())?;
        backup::keep_config(&self.paths, before, &Config::of(&self.paths, &secrets)?)
    }

    /// Whether the running server's encryption key reads every secret stored in its data.
    fn check_keys(&self) -> Keys {
        let cmd = {
            let guard = self.running.lock().unwrap();
            let Some(run) = guard.as_ref() else {
                return Keys::Unchecked;
            };
            let mut env = services::system_env(&run.layout, &run.secrets, run.pg_port);
            env.push(("HUB_KEK".into(), run.secrets.hub_kek.clone().into()));
            services::hub_cli_command(&run.layout, env, &["system", "check-secrets"])
        };
        match run_captured(cmd, &self.job, CHECK_SECRETS_TIMEOUT) {
            Ok(Some(out)) => keys_from(out.code, &out.stdout).unwrap_or_else(|| {
                self.note(&format!(
                    "checking the keys after the restore failed: exit {:?}",
                    out.code
                ));
                Keys::Unchecked
            }),
            Ok(None) => {
                self.note("checking the keys after the restore took too long");
                Keys::Unchecked
            }
            Err(e) => {
                self.note(&format!("checking the keys after the restore failed: {e}"));
                Keys::Unchecked
            }
        }
    }

    /// Stops the server and deletes its data folder: the database, backups kept there, payloads, logs
    /// and secrets. Backups copied to the user's folder stay.
    pub fn delete_data(&self) -> Result<(), ServerError> {
        let _guard = self.maint.lock().unwrap();
        self.set_work(|w| w.task = Some(Task::Delete));
        self.stop();
        // The tunnel's sign-in goes with the folder: its computer leaves the tailnet's list first.
        if self.tunnel_signed_in() {
            self.log_out_tunnel();
        }
        let result = self.stop_postgres().and_then(|()| self.paths.delete());
        *self.work.lock().unwrap() = Work::default();
        result
    }

    /// The scheduler's pass, once a minute while the app runs: notes a low disk, takes the scheduled
    /// backup when it is due, and does what `policy` allows about newer servers: a daily look, a
    /// download, an install while nobody uses the server. Does nothing while the server is not running
    /// or other work holds it.
    pub fn tick(self: &Arc<Self>, policy: Policy, progress: &dyn Fn(Step)) {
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
        let settings = Settings::load(&self.paths);
        let due = backup::due(&self.paths, &settings.schedule, &jiff::Zoned::now());
        if !low && now >= retry_at && due {
            // Never a password: nothing keeps one for the scheduled backups.
            // The configuration only goes in the folder's copy: without a folder, the backup is taken.
            let bundled = Bundled {
                with_config: settings.with_config && settings.backup_folder.is_some(),
                password: None,
            };
            match self.back_up_locked(Kind::Auto, &bundled) {
                Ok(dump) => self.note(&format!("backup {} taken", dump.display())),
                Err(e) => {
                    *self.next_backup.lock().unwrap() = now + BACKUP_RETRY;
                    self.note(&format!("the backup failed: {e}"));
                }
            }
        }
        if policy.auto_check
            && now >= *self.next_check.lock().unwrap()
            && let Err(e) = self.check_locked(policy.channel)
        {
            self.note(&format!("looking for a server update failed: {e}"));
        }
        let Some(available) = self.work().available else {
            return;
        };
        let failed_before =
            Saved::load(&self.paths).failed_update.as_deref() == Some(available.version.as_str());
        if failed_before || low {
            return;
        }
        let downloaded = self.downloaded_update().as_deref() == Some(available.version.as_str());
        if policy.auto_download && !downloaded {
            if let Err(e) = self.download_locked(progress) {
                self.note(&format!("downloading the server update failed: {e}"));
            }
            return;
        }
        if policy.auto_install
            && downloaded
            && !self.status().awake
            && let Err(e) = self.apply(available.version, progress)
        {
            self.note(&format!("the server update failed: {e}"));
        }
    }
}

/// What `hub system check-secrets` found, from its exit code and its line `secrets: N readable, M
/// failed`. None when it did not get to count: it also exits 1 on a configuration or database error.
fn keys_from(code: Option<i32>, stdout: &str) -> Option<Keys> {
    let line = stdout
        .lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("secrets: "))?;
    let (readable, failed) = line.split_once(", ")?;
    readable.strip_suffix(" readable")?.parse::<u64>().ok()?;
    let failed: u64 = failed.strip_suffix(" failed")?.parse().ok()?;
    match (code, failed) {
        (Some(0), 0) => Some(Keys::Readable),
        (Some(1), 1..) => Some(Keys::Unreadable),
        _ => None,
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

/// The name of a file, for the window.
fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The size of a file; 0 when it cannot be read, which opening it then reports.
fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |m| m.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::integrations::Integrations;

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

    fn other_config() -> Config {
        Config {
            hub_kek: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 32]),
            auth_secret: "b".repeat(44),
            integrations: Integrations {
                admins: vec!["7f9c2b1e-4d3a-4f5b-9c8d-1a2b3c4d5e6f".into()],
                ..Integrations::default()
            },
        }
    }

    #[test]
    fn a_restored_configuration_keeps_the_database_passwords_and_can_be_undone() {
        let tmp = super::super::test_dir("restore-config");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        let sup = Supervisor::new(paths.clone(), false).unwrap();
        let mine = secrets::load_or_create(&paths.secrets()).unwrap();
        let before = paths.backups().join("hub-2026-12-01T00-00-00-000Z.dump");
        std::fs::write(&before, "PGDMP").unwrap();
        let config = other_config();

        sup.keep_own_config(&before, true).unwrap();
        sup.put_config(&config).unwrap();
        let now = secrets::load_or_create(&paths.secrets()).unwrap();
        assert_eq!(now.hub_kek, config.hub_kek);
        assert_eq!(now.auth_secret, config.auth_secret);
        assert_eq!(
            now.hub_system, mine.hub_system,
            "the database keeps its passwords"
        );
        assert_eq!(now.postgres, mine.postgres);
        assert_eq!(
            Integrations::load(&paths.integrations()).unwrap(),
            config.integrations
        );

        // The dump taken before keeps this computer's configuration, for a roll back or a later
        // restore of it; a commit does not drop it.
        assert!(sup.commit(&before));
        let kept = backup::kept_config(&paths, &before).unwrap().unwrap();
        assert_eq!(kept.hub_kek, mine.hub_kek);
        assert_eq!(kept.auth_secret, mine.auth_secret);
        assert_eq!(kept.integrations, Integrations::default());
        sup.put_config(&kept).unwrap();
        let back = secrets::load_or_create(&paths.secrets()).unwrap();
        assert_eq!(back.hub_kek, mine.hub_kek);
        assert_eq!(back.postgres, mine.postgres);

        // Nothing is kept when the restore leaves the configuration as it is.
        let plain = paths.backups().join("hub-2026-12-02T00-00-00-000Z.dump");
        std::fs::write(&plain, "PGDMP").unwrap();
        sup.keep_own_config(&plain, false).unwrap();
        assert!(backup::kept_config(&paths, &plain).unwrap().is_none());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_dump_an_unfinished_task_puts_back_is_not_deleted() {
        let tmp = super::super::test_dir("delete-pending");
        let paths = Paths::new(&tmp);
        paths.prepare().unwrap();
        let sup = Supervisor::new(paths.clone(), false).unwrap();
        let dump = paths.backups().join("hub-2026-12-01T00-00-00-000Z.dump");
        std::fs::write(&dump, "PGDMP").unwrap();
        Marker {
            from: "1.0.0".into(),
            to: "1.0.0".into(),
            dump: Some(dump.clone()),
        }
        .save(&paths)
        .unwrap();
        let refused = sup
            .delete_backup("hub-2026-12-01T00-00-00-000Z.gfbackup")
            .unwrap_err();
        assert_eq!(refused.code, "BACKUP_IN_USE");
        assert!(dump.exists());
        Marker::clear(&paths).unwrap();
        sup.delete_backup("hub-2026-12-01T00-00-00-000Z.dump")
            .unwrap();
        assert!(!dump.exists());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_key_check_counts_only_what_it_read() {
        let done = "secrets: 12 readable, 0 failed\n";
        let failed = "failed: workspace 1: bad tag\nsecrets: 3 readable, 2 failed\n";
        assert_eq!(keys_from(Some(0), done), Some(Keys::Readable));
        assert_eq!(keys_from(Some(1), failed), Some(Keys::Unreadable));
        // Exit 1 without the count is a configuration or database error.
        assert_eq!(keys_from(Some(1), "Invalid environment\n"), None);
        assert_eq!(keys_from(Some(1), done), None);
        assert_eq!(keys_from(None, done), None);
        assert_eq!(
            keys_from(
                Some(0),
                "secrets: 0 readable, 0 failed\nno secrets stored\n"
            ),
            Some(Keys::Readable)
        );
    }
}
