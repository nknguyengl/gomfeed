//! Supervisor behaviour against real child processes: `fake-node` stands in for `node` inside signed
//! version trees and follows a per-version script (see `src/bin/fake-node.rs`).
use agent_launcher::contract::{EXIT_NOT_READY, LOCK_FILE};
use agent_launcher::install::{Install, NO_PINNED_KEY};
use agent_launcher::manifest::{MANIFEST_FILE, SIGNATURE_FILE, current_platform};
use agent_launcher::process::ChildOutput;
use agent_launcher::state::{LauncherState, read_pointer, write_pointer};
use agent_launcher::supervise::{Supervisor, Timing};
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

#[cfg(windows)]
const NODE: &str = "node.exe";
#[cfg(not(windows))]
const NODE: &str = "node";

static SEQ: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Copy)]
enum Store {
    Install,
    Updates,
}

/// `<base>/install` is `S`, `<base>/updates` is `U`; fake-node reads `<base>/fake-plan.txt`.
struct Env {
    base: PathBuf,
    s: PathBuf,
    u: PathBuf,
    key: SigningKey,
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn timing() -> Timing {
    let ms = Duration::from_millis;
    Timing {
        // Generous: under a parallel test run the first exec of a freshly copied binary can be slow.
        boot_window: ms(3_000),
        crash_restart_delay: ms(10),
        backoff: vec![ms(20), ms(40), ms(60)],
        update_stall_pause: ms(300),
        poll: ms(5),
    }
}

impl Env {
    fn new(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!(
            "launcher-supervise-{name}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        // Canonical, so it compares equal to what the child sees as its cwd (macOS /var -> /private/var,
        // Windows 8.3 short names). Windows drops the `\\?\` prefix canonicalize adds when it sets a
        // child's cwd, so the prefix goes too.
        let base = fs::canonicalize(&base).unwrap();
        let base = match base.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
            Some(plain) => PathBuf::from(plain),
            None => base,
        };
        let env = Self {
            s: base.join("install"),
            u: base.join("updates"),
            base,
            key: SigningKey::from_bytes(&[9u8; 32]),
        };
        fs::create_dir_all(&env.s).unwrap();
        fs::create_dir_all(&env.u).unwrap();
        env
    }

    fn version_dir(&self, store: Store, v: &str) -> PathBuf {
        let root = match store {
            Store::Install => &self.s,
            Store::Updates => &self.u,
        };
        root.join("versions").join(v)
    }

    /// A signed version tree whose `node` is fake-node.
    fn add_version(&self, store: Store, v: &str) -> PathBuf {
        let dir = self.version_dir(store, v);
        fs::create_dir_all(&dir).unwrap();
        fs::copy(env!("CARGO_BIN_EXE_fake-node"), dir.join(NODE)).unwrap();
        fs::write(dir.join("agent.mjs"), format!("// agent {v}\n")).unwrap();
        let mut files = serde_json::Map::new();
        for name in [NODE, "agent.mjs"] {
            files.insert(
                name.to_owned(),
                hex(&Sha256::digest(fs::read(dir.join(name)).unwrap())).into(),
            );
        }
        let manifest = serde_json::to_vec(&serde_json::json!({ "schema": 1, "version": v, "platform": current_platform(), "files": files })).unwrap();
        fs::write(dir.join(MANIFEST_FILE), &manifest).unwrap();
        fs::write(
            dir.join(SIGNATURE_FILE),
            self.key.sign(&manifest).to_bytes(),
        )
        .unwrap();
        dir
    }

    fn tamper(&self, store: Store, v: &str) {
        fs::write(
            self.version_dir(store, v).join("agent.mjs"),
            "// tampered\n",
        )
        .unwrap();
    }

    fn set_floor(&self, v: &str) {
        write_pointer(&self.s, "current", v).unwrap();
    }

    fn set_pointer(&self, name: &str, v: &str) {
        write_pointer(&self.u, name, v).unwrap();
    }

    fn pointer(&self, name: &str) -> Option<String> {
        read_pointer(&self.u, name).unwrap()
    }

    fn plan(&self, steps: &[&str]) {
        fs::write(self.base.join("fake-plan.txt"), steps.join("\n")).unwrap();
    }

    fn install(&self, keys: bool) -> Install {
        Install {
            root: self.s.clone(),
            updates: self.u.clone(),
            keys: if keys {
                vec![self.key.verifying_key()]
            } else {
                vec![]
            },
            platform: current_platform(),
        }
    }

    fn supervisor(&self, keys: bool, stop: Arc<AtomicBool>) -> Supervisor {
        Supervisor::new(self.install(keys), timing(), ChildOutput::Inherit, stop)
    }

    fn run(&self) -> i32 {
        self.supervisor(true, Arc::new(AtomicBool::new(false)))
            .run()
    }

    /// Versions fake-node was started as, in order.
    fn runs(&self) -> Vec<String> {
        self.call_lines()
            .iter()
            .map(|l| l.split(' ').next().unwrap().to_owned())
            .collect()
    }

    fn call_lines(&self) -> Vec<String> {
        fs::read_to_string(self.base.join("fake-calls.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn state(&self) -> LauncherState {
        LauncherState::load(&self.u)
    }

    /// Floor 1.0.0 in `S`, 1.0.5 (previous) and 1.1.0 (current) in `U`.
    fn standard(name: &str) -> Self {
        let env = Self::new(name);
        env.add_version(Store::Install, "1.0.0");
        env.set_floor("1.0.0");
        env.add_version(Store::Updates, "1.0.5");
        env.add_version(Store::Updates, "1.1.0");
        env.set_pointer("previous", "1.0.5");
        env.set_pointer("current", "1.1.0");
        env
    }
}

#[test]
fn three_crashes_at_startup_roll_back_to_previous() {
    let env = Env::standard("rollback");
    env.plan(&["1.1.0 1 0", "1.1.0 1 0", "1.1.0 1 0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0", "1.1.0", "1.1.0", "1.0.5"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.0.5"));
    let state = env.state();
    assert_eq!(state.bad, ["1.1.0"]);
    assert_eq!(state.boot_failures, None);
    let rollback = state
        .last_rollback
        .expect("lastRollback for the agent to report");
    assert_eq!(
        (rollback.from.as_str(), rollback.to.as_str()),
        ("1.1.0", "1.0.5")
    );
    assert_eq!(rollback.reason, "crashed 3 times at startup (last exit 1)");
    assert!(
        rollback.at.ends_with('Z') && rollback.at.len() == 24,
        "{}",
        rollback.at
    );
}

#[test]
fn child_gets_install_root_cwd_and_run_command() {
    let env = Env::standard("child-env");
    env.plan(&[]);
    assert_eq!(env.run(), 0);
    let lines = env.call_lines();
    assert_eq!(lines.len(), 1);
    let s = env.s.display().to_string();
    let entry = env
        .version_dir(Store::Updates, "1.1.0")
        .join("agent.mjs")
        .display()
        .to_string();
    assert_eq!(lines[0], format!("1.1.0 {s} {s} {entry} run"));
}

#[test]
fn boot_failures_survive_a_launcher_restart_and_not_ready_is_not_counted() {
    let env = Env::standard("persist");
    env.plan(&["1.1.0 1 0", "1.1.0 1 0", "1.1.0 78 0", "1.1.0 1 0"]);
    assert_eq!(env.run(), EXIT_NOT_READY);
    let state = env.state();
    assert_eq!(
        state.boot_failures.map(|b| (b.version, b.count)),
        Some(("1.1.0".to_owned(), 2))
    );
    assert!(state.bad.is_empty());
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));

    // As after a reboot: the next crash is the third one.
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0", "1.1.0", "1.1.0", "1.1.0", "1.0.5"]);
    assert_eq!(env.state().bad, ["1.1.0"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.0.5"));
}

#[test]
fn crash_after_the_boot_window_is_not_counted() {
    let env = Env::standard("late-crash");
    // quick, quick, late (resets the count), quick, quick: never three in a row.
    env.plan(&[
        "1.1.0 1 0",
        "1.1.0 1 0",
        "1.1.0 1 3500",
        "1.1.0 1 0",
        "1.1.0 1 0",
    ]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), vec!["1.1.0"; 6]);
    let state = env.state();
    assert!(state.bad.is_empty());
    assert_eq!(state.last_rollback, None);
    assert_eq!(state.boot_failures.map(|b| b.count), Some(2));
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));
}

#[test]
fn integrity_failure_rolls_back_at_once() {
    let env = Env::standard("exit-65");
    env.plan(&["1.1.0 65 0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0", "1.0.5"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.0.5"));
    let state = env.state();
    assert_eq!(state.bad, ["1.1.0"]);
    assert_eq!(
        state.last_rollback.map(|r| r.reason),
        Some("failed its integrity self-check (exit 65)".to_owned())
    );
}

#[test]
fn without_a_previous_version_it_keeps_running_with_backoff() {
    let env = Env::new("no-previous");
    env.add_version(Store::Install, "1.0.0");
    env.set_floor("1.0.0");
    env.plan(&["1.0.0 1 0", "1.0.0 1 0", "1.0.0 1 0", "1.0.0 1 0"]);
    let started = Instant::now();
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), vec!["1.0.0"; 5]);
    // Backoff 20 + 40 + 60 + 60 ms between the five runs.
    assert!(
        started.elapsed() >= Duration::from_millis(180),
        "{:?}",
        started.elapsed()
    );
    let state = env.state();
    assert_eq!(state.bad, ["1.0.0"]);
    assert_eq!(state.last_rollback, None);
    assert_eq!(env.pointer("current").as_deref(), Some("1.0.0"));
}

#[test]
fn update_switches_to_a_newer_verified_version() {
    let env = Env::standard("update");
    env.add_version(Store::Updates, "1.2.0");
    env.plan(&["1.1.0 75 0 next=1.2.0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0", "1.2.0"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.2.0"));
    assert_eq!(env.pointer("previous").as_deref(), Some("1.1.0"));
    assert_eq!(env.pointer("next"), None);
}

#[test]
fn a_version_staged_while_stopped_is_applied_at_start_and_a_bad_one_is_dropped() {
    let env = Env::standard("staged-at-start");
    env.add_version(Store::Updates, "1.2.0");
    env.set_pointer("next", "1.2.0");
    env.plan(&["1.2.0 0 0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.2.0"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.2.0"));
    assert_eq!(env.pointer("previous").as_deref(), Some("1.1.0"));
    assert_eq!(env.pointer("next"), None);

    let env = Env::standard("staged-at-start-tampered");
    env.add_version(Store::Updates, "1.2.0");
    env.tamper(Store::Updates, "1.2.0");
    env.set_pointer("next", "1.2.0");
    env.plan(&["1.1.0 0 0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0"]);
    assert_eq!(env.pointer("next"), None);
}

#[test]
fn update_to_an_older_same_bad_or_unverified_version_is_refused() {
    let env = Env::standard("update-refused");
    env.add_version(Store::Updates, "1.3.0");
    env.add_version(Store::Updates, "1.4.0");
    env.tamper(Store::Updates, "1.4.0");
    let mut state = LauncherState::default();
    state.mark_bad("1.3.0");
    state.save(&env.u).unwrap();
    env.plan(&[
        "1.1.0 75 0 next=1.0.5",
        "1.1.0 75 0 next=1.1.0",
        "1.1.0 75 0 next=1.3.0",
        "1.1.0 75 0 next=1.4.0",
    ]);
    let started = Instant::now();
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), vec!["1.1.0"; 5]);
    // Three unusable update restarts in a row pause the loop.
    assert!(
        started.elapsed() >= Duration::from_millis(300),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));
    assert_eq!(env.pointer("previous").as_deref(), Some("1.0.5"));
    assert_eq!(env.pointer("next"), None);
}

#[test]
fn never_selects_below_the_installer_version() {
    let env = Env::new("floor");
    env.add_version(Store::Install, "1.1.0");
    env.set_floor("1.1.0");
    env.add_version(Store::Updates, "1.0.0");
    env.set_pointer("current", "1.0.0");
    env.plan(&[]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));
}

#[test]
fn rollback_skips_a_previous_below_the_floor() {
    let env = Env::new("floor-rollback");
    env.add_version(Store::Install, "1.0.0");
    env.set_floor("1.0.0");
    env.add_version(Store::Updates, "0.9.0");
    env.add_version(Store::Updates, "1.1.0");
    env.set_pointer("previous", "0.9.0");
    env.set_pointer("current", "1.1.0");
    env.plan(&["1.1.0 1 0", "1.1.0 1 0", "1.1.0 1 0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.1.0", "1.1.0", "1.1.0", "1.0.0"]);
    assert_eq!(
        env.state().last_rollback.map(|r| r.to),
        Some("1.0.0".to_owned())
    );
}

#[test]
fn tampered_tree_falls_back_and_nothing_verifiable_exits_not_ready() {
    let env = Env::standard("tamper");
    env.tamper(Store::Updates, "1.1.0");
    env.plan(&[]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.0.5"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.0.5"));
    let rollback = env.state().last_rollback.expect("fallback is recorded");
    assert_eq!(
        (rollback.from.as_str(), rollback.to.as_str()),
        ("1.1.0", "1.0.5")
    );
    assert!(
        rollback
            .reason
            .starts_with("failed verification: HASH_MISMATCH"),
        "{}",
        rollback.reason
    );

    env.tamper(Store::Updates, "1.0.5");
    env.tamper(Store::Install, "1.0.0");
    assert_eq!(env.run(), EXIT_NOT_READY);
    assert_eq!(env.runs(), ["1.0.5"], "nothing unverified may start");
}

#[test]
fn without_a_pinned_key_nothing_runs_and_nothing_is_marked_bad() {
    let env = Env::standard("no-key");
    env.plan(&[]);
    let started = Instant::now();
    assert_eq!(
        env.supervisor(false, Arc::new(AtomicBool::new(false)))
            .run(),
        EXIT_NOT_READY
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "no backoff loop"
    );
    assert!(env.runs().is_empty(), "not even the installer's version");
    assert_eq!(env.state(), LauncherState::default());
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));
}

#[test]
fn update_is_rejected_and_previous_restored_when_current_cannot_be_written() {
    let env = Env::new("current-unwritable");
    env.add_version(Store::Install, "1.0.0");
    env.set_floor("1.0.0");
    env.add_version(Store::Updates, "1.0.5");
    env.add_version(Store::Updates, "1.2.0");
    env.set_pointer("previous", "1.0.5");
    // A non-empty directory where `current` belongs: the pointer can be neither read nor replaced.
    let current = env.u.join("current");
    fs::create_dir_all(current.join("blocker")).unwrap();
    env.plan(&["1.0.0 75 0 next=1.2.0"]);
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.0.0", "1.0.0"]);
    assert_eq!(env.pointer("previous").as_deref(), Some("1.0.5"));
    assert_eq!(env.pointer("next"), None);
    assert!(current.is_dir());

    // Without an earlier previous, the one written for the failed switch is removed again.
    fs::remove_file(env.u.join("previous")).unwrap();
    fs::remove_file(env.base.join("fake-calls.log")).unwrap();
    assert_eq!(env.run(), 0);
    assert_eq!(env.runs(), ["1.0.0", "1.0.0"]);
    assert_eq!(env.pointer("previous"), None);
}

#[test]
fn a_second_launcher_for_the_same_user_exits_at_once() {
    let env = Env::standard("locked");
    let held = fs::File::create(env.u.join(LOCK_FILE)).unwrap();
    held.try_lock().unwrap();
    env.plan(&[]);
    assert_eq!(env.run(), 0);
    assert!(env.runs().is_empty());
}

#[cfg(unix)]
#[test]
fn stop_request_is_forwarded_and_the_launcher_exits_zero() {
    let env = Env::standard("stop");
    env.plan(&["1.1.0 1 30000"]);
    let stop = Arc::new(AtomicBool::new(false));
    let trigger = Arc::clone(&stop);
    let calls = env.base.join("fake-calls.log");
    let started = Instant::now();
    // Stop only once the child is up, so the request reaches a running agent.
    let stopper = std::thread::spawn(move || {
        while !calls.exists() && started.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(100));
        trigger.store(true, Ordering::SeqCst);
    });
    assert_eq!(env.supervisor(true, stop).run(), 0);
    stopper.join().unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(25),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(env.runs(), ["1.1.0"]);
    assert_eq!(
        env.state().boot_failures,
        None,
        "a requested stop is not a crash"
    );
}

/// The real binaries, copied into `S` the way the installer lays them out.
fn binary_in_install(env: &Env, cargo_path: &str, name: &str) -> Command {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let target = env.s.join(file);
    // A new file each time: macOS may kill a signed binary rewritten in place after it has run.
    let _ = fs::remove_file(&target);
    fs::copy(cargo_path, &target).unwrap();
    let mut cmd = Command::new(target);
    cmd.env("GOMFEED_AGENT_HOME", &env.base).env(
        "AGENT_LAUNCHER_TEST_KEYS",
        hex(env.key.verifying_key().as_bytes()),
    );
    cmd
}

#[test]
fn launcher_verify_command_reports_pass_and_fail() {
    let env = Env::new("verify-cli");
    env.add_version(Store::Install, "1.0.0");
    env.set_floor("1.0.0");
    let out = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .arg("verify")
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).starts_with("ok 1.0.0 in install dir"));

    let out = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .args(["verify", "--version", "9.9.9"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));

    env.tamper(Store::Install, "1.0.0");
    let out = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .arg("verify")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&out.stderr).contains("HASH_MISMATCH"));
}

#[test]
fn binaries_built_without_a_pinned_key_refuse_to_run() {
    let env = Env::standard("no-key-cli");
    env.plan(&[]);
    let out = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .arg("verify")
        .env("AGENT_LAUNCHER_TEST_KEYS", "")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&out.stderr).contains(NO_PINNED_KEY));

    let out = binary_in_install(&env, env!("CARGO_BIN_EXE_gomfeed"), "gomfeed")
        .arg("--version")
        .env("AGENT_LAUNCHER_TEST_KEYS", "")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(EXIT_NOT_READY));
    assert!(String::from_utf8_lossy(&out.stderr).contains(NO_PINNED_KEY));

    let status = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .env("AGENT_LAUNCHER_TEST_KEYS", "")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(EXIT_NOT_READY));
    assert!(env.runs().is_empty());
    assert_eq!(env.state(), LauncherState::default());
}

#[test]
fn agent_front_passes_arguments_and_exit_code_and_refuses_tampered_trees() {
    let env = Env::standard("agent-cli");
    env.plan(&["1.1.0 42 0"]);
    let status = binary_in_install(&env, env!("CARGO_BIN_EXE_gomfeed"), "gomfeed")
        .args(["doctor", "--json"])
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(42));
    let line = env.call_lines().pop().unwrap();
    assert!(
        line.starts_with("1.1.0 ") && line.ends_with("agent.mjs doctor --json"),
        "{line}"
    );
    // Read-only: the front never repoints or records anything.
    env.tamper(Store::Updates, "1.1.0");
    let status = binary_in_install(&env, env!("CARGO_BIN_EXE_gomfeed"), "gomfeed")
        .arg("--version")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(0));
    assert_eq!(env.runs().last().map(String::as_str), Some("1.0.5"));
    assert_eq!(env.pointer("current").as_deref(), Some("1.1.0"));
    assert_eq!(env.state().last_rollback, None);

    env.tamper(Store::Updates, "1.0.5");
    env.tamper(Store::Install, "1.0.0");
    let status = binary_in_install(&env, env!("CARGO_BIN_EXE_gomfeed"), "gomfeed")
        .arg("--version")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(EXIT_NOT_READY));
}

/// `~/.local/bin/gomfeed` is a link into `S`: the front still finds `S`
/// beside the real binary, not beside the link.
#[cfg(unix)]
#[test]
fn agent_front_run_through_a_symlink_finds_its_install_root() {
    let env = Env::standard("agent-cli-link");
    env.plan(&["1.1.0 7 0"]);
    // Copies the binary into `S`; the command itself is not used.
    drop(binary_in_install(
        &env,
        env!("CARGO_BIN_EXE_gomfeed"),
        "gomfeed",
    ));
    let bin = env.base.join("bin");
    fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(env.s.join("gomfeed"), bin.join("gomfeed")).unwrap();
    let status = Command::new(bin.join("gomfeed"))
        .arg("--version")
        .env("GOMFEED_AGENT_HOME", &env.base)
        .env(
            "AGENT_LAUNCHER_TEST_KEYS",
            hex(env.key.verifying_key().as_bytes()),
        )
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(7));
    assert!(
        env.call_lines()
            .pop()
            .unwrap()
            .ends_with("agent.mjs --version")
    );
}

#[test]
fn launcher_service_runs_end_to_end() {
    let env = Env::standard("service-cli");
    env.add_version(Store::Updates, "1.2.0");
    env.plan(&["1.1.0 75 0 next=1.2.0"]);
    let status = binary_in_install(&env, env!("CARGO_BIN_EXE_launcher"), "launcher")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(0));
    assert_eq!(env.runs(), ["1.1.0", "1.2.0"]);
    assert_eq!(env.pointer("current").as_deref(), Some("1.2.0"));
    assert!(Path::new(&env.u.join(LOCK_FILE)).exists());
}
