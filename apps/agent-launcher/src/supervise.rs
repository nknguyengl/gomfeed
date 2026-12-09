//! The service loop: select and verify a version, run `node agent.mjs run`, react to its exit code.
//!
//! | agent exit | launcher |
//! |---|---|
//! | 0  | exit 0 |
//! | 75 | apply `U/next` (strictly newer, not bad, verified), restart |
//! | 78 | exit 78, not counted against the version |
//! | 65 | mark the version bad, roll back now |
//! | other or signal | before the boot window: count a boot failure (persisted); at the limit mark bad and roll back. After the window: reset the count and restart |
use crate::contract::{
    BOOT_FAILURE_LIMIT, BOOT_WINDOW, EXIT_INTEGRITY_FAILURE, EXIT_NOT_READY, EXIT_OK,
    EXIT_RESTART_FOR_UPDATE, LOCK_FILE, NEXT_FILE, PREVIOUS_FILE, UPDATE_RESTART_LIMIT,
};
use crate::install::{Install, Mode, Selection, rollback_record};
use crate::log::log;
use crate::process::{ChildOutput, Exit, agent_command, request_stop, spawn_service_child};
use crate::semver::{is_newer, is_older};
use crate::state::{
    BootFailures, LauncherState, read_pointer, remove_file_if_exists, write_pointer,
};
use std::fs::{self, File, TryLockError};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// Delays of the loop; tests shrink them.
#[derive(Debug, Clone)]
pub struct Timing {
    /// A crash before this uptime is a boot failure.
    pub boot_window: Duration,
    /// Pause before restarting after a crash past the boot window.
    pub crash_restart_delay: Duration,
    /// Pauses between consecutive boot failures that did not lead to a rollback; the last repeats.
    pub backoff: Vec<Duration>,
    /// Pause after `UPDATE_RESTART_LIMIT` unusable `75` exits in a row.
    pub update_stall_pause: Duration,
    /// How often the child and the stop flag are polled.
    pub poll: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        let s = Duration::from_secs;
        Self {
            boot_window: BOOT_WINDOW,
            crash_restart_delay: s(5),
            backoff: vec![s(2), s(10), s(30), s(60), s(120), s(300)],
            update_stall_pause: s(600),
            poll: Duration::from_millis(100),
        }
    }
}

impl Timing {
    fn backoff_for(&self, failures_in_row: u32) -> Duration {
        let i = usize::try_from(failures_in_row.saturating_sub(1)).unwrap_or(usize::MAX);
        self.backoff
            .get(i)
            .or(self.backoff.last())
            .copied()
            .unwrap_or_default()
    }
}

pub struct Supervisor {
    pub install: Install,
    pub timing: Timing,
    pub output: ChildOutput,
    /// Set by a signal handler (or a test) to stop the child and leave the loop with exit 0.
    pub stop: Arc<AtomicBool>,
    #[cfg(windows)]
    job: Option<crate::process::KillOnCloseJob>,
}

enum Ran {
    Exited(Exit, Duration),
    Stopped,
}

impl Supervisor {
    pub fn new(
        install: Install,
        timing: Timing,
        output: ChildOutput,
        stop: Arc<AtomicBool>,
    ) -> Self {
        #[cfg(windows)]
        let job = crate::process::KillOnCloseJob::new()
            .inspect_err(|e| log(&format!("cannot create the kill-on-close job object: {e}")))
            .ok();
        Self {
            install,
            timing,
            output,
            stop,
            #[cfg(windows)]
            job,
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Sleeps up to `d`; returns false when a stop was requested meanwhile.
    fn pause(&self, d: Duration) -> bool {
        let until = Instant::now() + d;
        while !self.stopped() {
            let now = Instant::now();
            if now >= until {
                return true;
            }
            thread::sleep(self.timing.poll.min(until - now));
        }
        false
    }

    fn save(&self, state: &LauncherState) {
        if let Err(e) = state.save(&self.install.updates) {
            log(&format!("cannot save launcher state: {e}"));
        }
    }

    /// Runs until the agent stops for good. Returns the launcher's exit code.
    pub fn run(&self) -> i32 {
        if let Err(e) = fs::create_dir_all(&self.install.updates) {
            log(&format!(
                "cannot create {}: {e}",
                self.install.updates.display()
            ));
            return EXIT_NOT_READY;
        }
        let lock_path = self.install.updates.join(LOCK_FILE);
        let lock = match File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
        {
            Ok(f) => f,
            Err(e) => {
                log(&format!("cannot open {}: {e}", lock_path.display()));
                return EXIT_NOT_READY;
            }
        };
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                log("another launcher is already running for this user; exiting");
                return EXIT_OK;
            }
            Err(TryLockError::Error(e)) => {
                log(&format!("cannot lock {}: {e}", lock_path.display()));
                return EXIT_NOT_READY;
            }
        }
        let code = self.supervise();
        drop(lock);
        code
    }

    fn supervise(&self) -> i32 {
        let mut state = LauncherState::load(&self.install.updates);
        self.apply_staged_at_start(&mut state);
        let mut failures_in_row: u32 = 0;
        let mut update_restarts: u32 = 0;
        loop {
            if self.stopped() {
                return EXIT_OK;
            }
            let selection = match self.install.select(&mut state, Mode::Write) {
                Ok(s) => s,
                Err(e) => {
                    log(&e);
                    return EXIT_NOT_READY;
                }
            };
            if selection.fell_back.is_some() {
                self.save(&state);
                failures_in_row = 0;
            }
            let v = selection.verified.version.clone();
            let (exit, uptime) = match self.run_once(&selection) {
                Ran::Stopped => return EXIT_OK,
                Ran::Exited(exit, uptime) => (exit, uptime),
            };
            log(&format!(
                "agent {v} ended with {exit} after {} ms",
                uptime.as_millis()
            ));
            match exit.code() {
                Some(EXIT_OK) => return EXIT_OK,
                Some(EXIT_NOT_READY) => return EXIT_NOT_READY,
                Some(EXIT_RESTART_FOR_UPDATE) => {
                    if self.apply_next(&v, &selection.floor, &mut state) {
                        update_restarts = 0;
                        failures_in_row = 0;
                    } else {
                        update_restarts += 1;
                        if update_restarts >= UPDATE_RESTART_LIMIT {
                            log(&format!(
                                "{update_restarts} update restarts in a row without a usable version; pausing"
                            ));
                            update_restarts = 0;
                            if !self.pause(self.timing.update_stall_pause) {
                                return EXIT_OK;
                            }
                        }
                    }
                }
                Some(EXIT_INTEGRITY_FAILURE) => {
                    state.mark_bad(&v);
                    state.boot_failures = None;
                    let rolled = self.roll_back(
                        &v,
                        &selection.floor,
                        "failed its integrity self-check (exit 65)",
                        &mut state,
                    );
                    self.save(&state);
                    if rolled {
                        failures_in_row = 0;
                    } else {
                        failures_in_row += 1;
                        if !self.pause(self.timing.backoff_for(failures_in_row)) {
                            return EXIT_OK;
                        }
                    }
                }
                _ if uptime < self.timing.boot_window => {
                    let count = match &state.boot_failures {
                        Some(b) if b.version == v => b.count + 1,
                        _ => 1,
                    };
                    state.boot_failures = Some(BootFailures {
                        version: v.clone(),
                        count,
                    });
                    log(&format!(
                        "boot failure {count}/{BOOT_FAILURE_LIMIT} for {v}"
                    ));
                    if count >= BOOT_FAILURE_LIMIT {
                        state.mark_bad(&v);
                        state.boot_failures = None;
                        let reason = format!("crashed {count} times at startup (last {exit})");
                        if self.roll_back(&v, &selection.floor, &reason, &mut state) {
                            self.save(&state);
                            failures_in_row = 0;
                            continue;
                        }
                    }
                    self.save(&state);
                    failures_in_row += 1;
                    if !self.pause(self.timing.backoff_for(failures_in_row)) {
                        return EXIT_OK;
                    }
                }
                _ => {
                    if state.boot_failures.take().is_some() {
                        self.save(&state);
                    }
                    failures_in_row = 0;
                    if !self.pause(self.timing.crash_restart_delay) {
                        return EXIT_OK;
                    }
                }
            }
        }
    }

    fn run_once(&self, selection: &Selection) -> Ran {
        let verified = &selection.verified;
        let cmd = agent_command(
            &self.install.root,
            &verified.dir,
            &verified.version,
            &["run".into()],
        );
        let started = Instant::now();
        let mut child = match spawn_service_child(cmd, &self.install.root, &self.output) {
            Ok(c) => c,
            Err(e) => {
                log(&format!("cannot start node for {}: {e}", verified.version));
                return Ran::Exited(Exit::SpawnFailed, started.elapsed());
            }
        };
        #[cfg(windows)]
        if let Some(job) = &self.job
            && let Err(e) = job.assign(&child)
        {
            log(&format!("cannot attach the agent to the job object: {e}"));
        }
        log(&format!(
            "started agent {} ({}) pid {}",
            verified.version,
            verified.origin,
            child.id()
        ));
        let mut stop_sent = false;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return if stop_sent {
                        Ran::Stopped
                    } else {
                        Ran::Exited(Exit::from_status(status), started.elapsed())
                    };
                }
                Ok(None) => {}
                Err(e) => {
                    log(&format!("cannot poll the agent: {e}; waiting for it"));
                    return match child.wait() {
                        Ok(status) if !stop_sent => {
                            Ran::Exited(Exit::from_status(status), started.elapsed())
                        }
                        _ => Ran::Stopped,
                    };
                }
            }
            if self.stopped() && !stop_sent {
                log("stop requested; forwarding to the agent and waiting for it to exit");
                if let Err(e) = request_stop(&mut child) {
                    log(&format!("cannot signal the agent: {e}"));
                }
                stop_sent = true;
            }
            thread::sleep(self.timing.poll);
        }
    }

    /// A version staged while no agent ran (`gomfeed update` with the daemon stopped, or stopped before
    /// it could exit 75) is applied before the first selection, with the same checks as an update.
    fn apply_staged_at_start(&self, state: &mut LauncherState) {
        if !self.install.updates.join(NEXT_FILE).exists() || self.install.keys.is_empty() {
            return;
        }
        let Ok(floor) = self.install.floor() else {
            return;
        };
        let running = self.install.primary(&floor, state);
        self.apply_next(&running, &floor, state);
    }

    /// Consumes `U/next`. Switches only to a strictly newer, not-bad version that verifies.
    fn apply_next(&self, running: &str, floor: &str, state: &mut LauncherState) -> bool {
        let u = &self.install.updates;
        let next = read_pointer(u, NEXT_FILE);
        if let Err(e) = remove_file_if_exists(&u.join(NEXT_FILE)) {
            log(&format!(
                "cannot remove {}: {e}",
                u.join(NEXT_FILE).display()
            ));
        }
        let next = match next {
            Ok(Some(n)) => n,
            Ok(None) => {
                log(&format!(
                    "agent asked for an update but staged nothing; keeping {running}"
                ));
                return false;
            }
            Err(e) => {
                log(&format!("rejecting update: {e}; keeping {running}"));
                return false;
            }
        };
        let reject = |why: &str| {
            log(&format!(
                "rejecting update to {next}: {why}; keeping {running}"
            ));
            false
        };
        if !is_newer(&next, running) {
            return reject("not newer than the running version");
        }
        if is_older(&next, floor) {
            return reject("below the installer's version");
        }
        if state.is_bad(&next) {
            return reject("marked bad");
        }
        if self.install.verify_logged(&next).is_err() {
            return reject("verification failed");
        }
        let old_previous = self.install.previous();
        if let Err(e) = write_pointer(u, PREVIOUS_FILE, running) {
            return reject(&format!("cannot write previous: {e}"));
        }
        if let Err(e) = self.install.set_current(&next) {
            let restored = match &old_previous {
                Some(p) => write_pointer(u, PREVIOUS_FILE, p),
                None => remove_file_if_exists(&u.join(PREVIOUS_FILE)),
            };
            if let Err(re) = restored {
                log(&format!("cannot restore previous: {re}"));
            }
            return reject(&format!("cannot write current: {e}"));
        }
        state.boot_failures = None;
        self.save(state);
        log(&format!("switched {running} -> {next}"));
        true
    }

    /// Rolls back from `from` to `U/previous` (not bad, not below the floor, verified), else to the
    /// installer's version. Records `lastRollback` for the agent to report. False when there is
    /// nothing to roll back to; the caller then keeps running `from` with backoff.
    fn roll_back(&self, from: &str, floor: &str, reason: &str, state: &mut LauncherState) -> bool {
        let previous = self
            .install
            .previous()
            .filter(|p| p != from && !is_older(p, floor) && !state.is_bad(p));
        let target = previous
            .into_iter()
            .chain((floor != from).then(|| floor.to_owned()))
            .find(|t| self.install.verify_logged(t).is_ok());
        let Some(to) = target else {
            log(&format!(
                "{from}: {reason}; no other version to roll back to"
            ));
            return false;
        };
        log(&format!("rolling back {from} -> {to}: {reason}"));
        // `from` is marked bad, so even an unwritten pointer leads selection away from it.
        if let Err(e) = self.install.set_current(&to) {
            log(&format!("cannot point current at {to}: {e}"));
        }
        state.last_rollback = Some(rollback_record(from, &to, reason));
        true
    }
}
