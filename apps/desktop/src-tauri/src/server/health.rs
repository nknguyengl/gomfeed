//! Health checks, restart pacing, wake-from-sleep detection, and keeping the computer awake while the
//! hub has a job running.
use crate::process;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

/// Whether `url` answers 200 within `timeout`.
pub fn ok(url: &str, timeout: Duration) -> bool {
    ureq::AgentBuilder::new()
        .timeout(timeout)
        .redirects(0)
        .build()
        .get(url)
        .call()
        .is_ok_and(|r| r.status() == 200)
}

/// Polls `url` until it answers, `alive` says the program behind it ended, `stop` is set or `timeout`
/// passes.
pub fn wait_for(
    url: &str,
    timeout: Duration,
    stop: &AtomicBool,
    mut alive: impl FnMut() -> bool,
) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline && !stop.load(Ordering::SeqCst) {
        if ok(url, Duration::from_secs(3)) {
            return true;
        }
        if !alive() {
            return false;
        }
        thread::sleep(Duration::from_millis(500));
    }
    false
}

/// Pacing of restarts of one service: 2 s, then doubling up to a minute; back to 2 s once the service
/// has stayed healthy for two minutes.
#[derive(Debug, Clone)]
pub struct Backoff {
    delay: Duration,
    not_before: Option<Instant>,
    healthy_since: Option<Instant>,
}

const FIRST_DELAY: Duration = Duration::from_secs(2);
const MAX_DELAY: Duration = Duration::from_secs(60);
const SETTLED: Duration = Duration::from_secs(120);

impl Default for Backoff {
    fn default() -> Self {
        Self {
            delay: FIRST_DELAY,
            not_before: None,
            healthy_since: None,
        }
    }
}

impl Backoff {
    /// Whether a restart may happen at `now`; when it may, the next one is pushed further out.
    pub fn try_restart(&mut self, now: Instant) -> bool {
        if self.not_before.is_some_and(|t| now < t) {
            return false;
        }
        self.not_before = Some(now + self.delay);
        self.delay = (self.delay * 2).min(MAX_DELAY);
        self.healthy_since = None;
        true
    }

    pub fn healthy(&mut self, now: Instant) {
        let since = *self.healthy_since.get_or_insert(now);
        if now.duration_since(since) >= SETTLED {
            self.delay = FIRST_DELAY;
            self.not_before = None;
        }
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Whether the wall clock moved much further than the loop's own pace since the last pass: the
/// computer slept in between (the monotonic clock stops during sleep on macOS, the wall clock does not).
pub fn woke(last: SystemTime, now: SystemTime, tick: Duration) -> bool {
    now.duration_since(last)
        .is_ok_and(|gap| gap > tick * 3 + Duration::from_secs(10))
}

/// Jobs the hub is running now, read from pg-boss's table as the superuser.
pub fn active_jobs(psql: &Path, port: u16, password: &str) -> Option<u64> {
    let mut cmd = process::command(psql);
    cmd.env_clear()
        .envs(super::base_env(None))
        .env("PGPASSWORD", password)
        .env("PGCONNECT_TIMEOUT", "5")
        .args(["-X", "-A", "-t", "-h", "127.0.0.1", "-p", &port.to_string()])
        .args(["-U", "postgres", "-d", "hub", "-c"])
        .arg("select count(*) from pgboss.job where state = 'active'");
    let out = process::run(cmd, Duration::from_secs(15), |_| {}, |_, _| {}).ok()?;
    (out.code == Some(0))
        .then(|| out.stdout.trim().parse().ok())
        .flatten()
}

/// Keeps the computer from idle sleep while held. macOS: a `caffeinate` tied to this process. Windows:
/// the thread's execution state, so it must be set and cleared from the same thread.
#[derive(Default)]
pub struct Awake {
    #[cfg(target_os = "macos")]
    child: Option<std::process::Child>,
    #[cfg(windows)]
    held: bool,
}

impl Awake {
    pub fn held(&self) -> bool {
        #[cfg(target_os = "macos")]
        return self.child.is_some();
        #[cfg(windows)]
        return self.held;
        #[cfg(not(any(target_os = "macos", windows)))]
        false
    }

    pub fn set(&mut self, on: bool) {
        if on == self.held() {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            if on {
                self.child = process::command("/usr/bin/caffeinate")
                    .args(["-i", "-w", &std::process::id().to_string()])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .ok();
            } else if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Power::{
                ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
            };
            let flags = if on {
                ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            } else {
                ES_CONTINUOUS
            };
            unsafe { SetThreadExecutionState(flags) };
            self.held = on;
        }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        self.set(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarts_back_off_then_settle() {
        let mut b = Backoff::default();
        let t0 = Instant::now();
        assert!(b.try_restart(t0));
        assert!(!b.try_restart(t0 + Duration::from_secs(1)));
        assert!(b.try_restart(t0 + Duration::from_secs(2)));
        // The next wait is 4 s.
        assert!(!b.try_restart(t0 + Duration::from_secs(5)));
        assert!(b.try_restart(t0 + Duration::from_secs(6)));
        // Each restart as soon as allowed: the wait doubles until it reaches the cap.
        for i in 1..=10 {
            assert!(b.try_restart(t0 + Duration::from_secs(1_000 * i)));
        }
        assert_eq!(b.delay, MAX_DELAY);
        let t1 = t0 + Duration::from_secs(20_000);
        b.healthy(t1);
        b.healthy(t1 + SETTLED);
        assert_eq!(b.delay, FIRST_DELAY);
        assert!(b.try_restart(t1 + SETTLED));
    }

    #[test]
    fn a_long_gap_in_the_wall_clock_is_a_wake() {
        let tick = Duration::from_secs(5);
        let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        assert!(!woke(t, t + Duration::from_secs(6), tick));
        assert!(woke(t, t + Duration::from_secs(600), tick));
        // A clock set back is not a wake.
        assert!(!woke(t, t - Duration::from_secs(600), tick));
    }

    #[test]
    fn a_closed_port_is_not_healthy() {
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        assert!(!ok(
            &format!("http://127.0.0.1:{port}/healthz"),
            Duration::from_secs(1)
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn holds_and_releases_the_wake_lock() {
        let mut awake = Awake::default();
        awake.set(true);
        assert!(awake.held());
        awake.set(false);
        assert!(!awake.held());
    }
}
