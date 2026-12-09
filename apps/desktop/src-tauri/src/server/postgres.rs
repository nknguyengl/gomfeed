//! The bundled Postgres: one cluster in the data folder, listening on loopback TCP only.
//!
//! `pg_ctl start` never gets a pipe for its output: the server it starts inherits those handles and
//! would hold the pipe open, so a reader would wait forever. Its output goes to a file instead.
use super::{Paths, ServerError, base_env, log, run_logged};
use crate::process::{self, Job};
use std::path::{Path, PathBuf};
use std::time::Duration;

const EXE: &str = std::env::consts::EXE_SUFFIX;
/// Settings this app owns, rewritten on each start; `postgresql.conf` includes it.
const SETTINGS_FILE: &str = "gomfeed.conf";
const INCLUDE_LINE: &str = "include_if_exists = 'gomfeed.conf'";

pub struct Postgres {
    pub bin: PathBuf,
    data: PathBuf,
    logs: PathBuf,
    root: PathBuf,
}

impl Postgres {
    pub fn new(payload: &Path, paths: &Paths) -> Self {
        Self {
            bin: payload.join("postgres").join("bin"),
            data: paths.pgdata(),
            logs: paths.logs(),
            root: paths.root.clone(),
        }
    }

    pub fn tool(&self, name: &str) -> PathBuf {
        self.bin.join(format!("{name}{EXE}"))
    }

    fn command(&self, name: &str) -> std::process::Command {
        let mut cmd = process::command(self.tool(name));
        cmd.env_clear().envs(base_env(None));
        cmd
    }

    pub fn initialized(&self) -> bool {
        self.data.join("PG_VERSION").is_file()
    }

    /// Creates the cluster: into a staging folder renamed when complete, so a cluster cut short by a
    /// crash is never taken for a finished one.
    pub fn init(&self, superuser_password: &str) -> Result<(), ServerError> {
        let staging = self.root.join("pgdata.init");
        if staging.exists() {
            std::fs::remove_dir_all(&staging)
                .map_err(|e| ServerError::io("clear an unfinished cluster", e))?;
        }
        let pwfile = self.root.join("initdb.pw");
        super::secrets::write_private(&pwfile, superuser_password.as_bytes())
            .map_err(|e| ServerError::io("write the initdb password file", e))?;
        let mut cmd = self.command("initdb");
        cmd.arg("-D")
            .arg(&staging)
            .args([
                "-U",
                "postgres",
                "-E",
                "UTF8",
                "--locale-provider=builtin",
                "--builtin-locale=C.UTF-8",
                "--lc-messages=C",
                "--auth=scram-sha-256",
            ])
            .arg(format!("--pwfile={}", pwfile.display()));
        let result = run_logged(
            cmd,
            None,
            &self.logs.join("initdb.log"),
            Duration::from_secs(300),
        );
        let _ = std::fs::remove_file(&pwfile);
        match result {
            Ok(Some(0)) => {}
            Ok(_) => {
                return Err(ServerError::new(
                    "POSTGRES_INIT",
                    &format!(
                        "initdb failed:\n{}",
                        log::tail(&self.logs.join("initdb.log"), 15)
                    ),
                ));
            }
            Err(e) => return Err(ServerError::io("run initdb", e)),
        }
        let conf = staging.join("postgresql.conf");
        let mut text = std::fs::read_to_string(&conf)
            .map_err(|e| ServerError::io("read postgresql.conf", e))?;
        text.push_str(&format!("\n{INCLUDE_LINE}\n"));
        std::fs::write(&conf, text).map_err(|e| ServerError::io("write postgresql.conf", e))?;
        std::fs::rename(&staging, &self.data).map_err(|e| ServerError::io("move the cluster", e))
    }

    /// Writes this app's settings: the port, loopback only, no Unix socket (a path in the data folder
    /// could pass the socket length limit), and the server's own rotating log beside the app's logs.
    pub fn configure(&self, port: u16) -> Result<(), ServerError> {
        std::fs::write(self.data.join(SETTINGS_FILE), settings(port))
            .map_err(|e| ServerError::io("write the Postgres settings", e))
    }

    /// The pid `postmaster.pid` names, if the file is there.
    pub fn postmaster_pid(&self) -> Option<u32> {
        let text = std::fs::read_to_string(self.data.join("postmaster.pid")).ok()?;
        text.lines().next()?.trim().parse().ok()
    }

    /// Deals with a server left by an earlier run: one still running is stopped (the data folder is
    /// this app's, so it is too); a lock file whose pid now belongs to another program is removed.
    pub fn clear_stale(&self) -> Result<(), ServerError> {
        let Some(pid) = self.postmaster_pid() else {
            return Ok(());
        };
        if self.ours(pid) {
            self.stop();
            if self.postmaster_pid().is_some() && self.ours(pid) {
                return Err(ServerError::new(
                    "POSTGRES_START",
                    "a Postgres from an earlier run is still running and does not stop",
                ));
            }
        } else {
            let _ = std::fs::remove_file(self.data.join("postmaster.pid"));
        }
        Ok(())
    }

    /// Whether `pid` runs a Postgres of this data folder: after a restart of the computer, the pid of a
    /// stale lock file can belong to an unrelated program.
    fn ours(&self, pid: u32) -> bool {
        process::runs_under(pid, &self.root)
    }

    pub fn start(&self, job: &Job) -> Result<(), ServerError> {
        let pg_ctl_log = self.logs.join("pg_ctl.log");
        // pg_ctl writes a few lines a start; keep the file from growing without end.
        if std::fs::metadata(&pg_ctl_log).is_ok_and(|m| m.len() > log::MAX_BYTES) {
            let _ = std::fs::remove_file(&pg_ctl_log);
        }
        let mut cmd = self.command("pg_ctl");
        cmd.arg("-D")
            .arg(&self.data)
            .arg("-l")
            .arg(self.logs.join("postgres-start.log"))
            .args(["-w", "-t", "60", "start"]);
        match run_logged(cmd, Some(job), &pg_ctl_log, Duration::from_secs(90)) {
            Ok(Some(0)) => Ok(()),
            Ok(_) => Err(ServerError::new(
                "POSTGRES_START",
                &format!(
                    "Postgres did not start:\n{}\n{}",
                    log::tail(&pg_ctl_log, 5),
                    log::tail(&self.logs.join("postgres-start.log"), 10)
                ),
            )),
            Err(e) => Err(ServerError::io("run pg_ctl", e)),
        }
    }

    /// Stops the server: a fast shutdown, then an immediate one if that does not finish.
    pub fn stop(&self) {
        for mode in ["fast", "immediate"] {
            let mut cmd = self.command("pg_ctl");
            cmd.arg("-D")
                .arg(&self.data)
                .args(["-m", mode, "-w", "-t", "30", "stop"]);
            let log = self.logs.join("pg_ctl.log");
            if matches!(
                run_logged(cmd, None, &log, Duration::from_secs(45)),
                Ok(Some(0))
            ) {
                return;
            }
            if !self.running() {
                return;
            }
        }
    }

    pub fn running(&self) -> bool {
        let mut cmd = self.command("pg_ctl");
        cmd.arg("-D").arg(&self.data).arg("status");
        cmd.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        cmd.status().is_ok_and(|s| s.success())
    }
}

fn settings(port: u16) -> String {
    format!(
        "# Written by the Gomfeed app on each start; changes here are replaced.\n\
         port = {port}\n\
         listen_addresses = '127.0.0.1'\n\
         unix_socket_directories = ''\n\
         lc_messages = 'C'\n\
         logging_collector = on\n\
         log_directory = '../logs'\n\
         log_filename = 'postgres-%a.log'\n\
         log_truncate_on_rotation = on\n\
         log_rotation_age = '1d'\n\
         log_rotation_size = '10MB'\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_keep_postgres_on_loopback_tcp() {
        let text = settings(55432);
        assert!(text.contains("port = 55432\n"));
        assert!(text.contains("listen_addresses = '127.0.0.1'"));
        assert!(text.contains("unix_socket_directories = ''"));
        // Relative to the data folder, so no Windows path needs escaping.
        assert!(text.contains("log_directory = '../logs'"));
    }

    #[test]
    fn reads_the_pid_of_postmaster_pid() {
        let tmp = super::super::test_dir("pg-pid");
        let paths = Paths::new(&tmp);
        std::fs::create_dir_all(paths.pgdata()).unwrap();
        let pg = Postgres::new(&tmp.join("payload"), &paths);
        assert_eq!(pg.postmaster_pid(), None);
        std::fs::write(paths.pgdata().join("postmaster.pid"), "4242\n/data\n").unwrap();
        assert_eq!(pg.postmaster_pid(), Some(4242));
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_stale_lock_held_by_another_program_is_removed() {
        let tmp = super::super::test_dir("pg-stale");
        let paths = Paths::new(&tmp);
        std::fs::create_dir_all(paths.pgdata()).unwrap();
        let pg = Postgres::new(&tmp.join("payload"), &paths);
        // This test's own pid: alive, and not a postgres.
        let pid = std::process::id();
        std::fs::write(paths.pgdata().join("postmaster.pid"), format!("{pid}\n")).unwrap();
        assert!(!pg.ours(pid));
        pg.clear_stale().unwrap();
        assert_eq!(pg.postmaster_pid(), None);
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
