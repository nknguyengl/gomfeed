//! Constants shared with the agent. The agent side asserts the same values against
//! `apps/agent/test/fixtures/release/contract.json`, and so do this crate's tests.
use std::time::Duration;

/// Normal stop, revoked, or drained on request. The launcher exits 0 so the OS does not restart it.
pub const EXIT_OK: i32 = 0;
/// A new version is staged in `U/next`; switch and restart.
pub const EXIT_RESTART_FOR_UPDATE: i32 = 75;
/// Environment not ready (setup needed, lock held). Exit 78 too; never counted against the version.
pub const EXIT_NOT_READY: i32 = 78;
/// The agent's own integrity self-check failed: mark the version bad and roll back now.
pub const EXIT_INTEGRITY_FAILURE: i32 = 65;

/// A crash before this uptime counts as a boot failure.
pub const BOOT_WINDOW: Duration = Duration::from_secs(120);
/// Boot failures in a row that make a version bad.
pub const BOOT_FAILURE_LIMIT: u32 = 3;
/// `75` exits in a row without a usable update before the launcher pauses.
pub const UPDATE_RESTART_LIMIT: u32 = 3;

/// Files the launcher owns or reads in the per-user update directory `U`.
pub const CURRENT_FILE: &str = "current";
pub const PREVIOUS_FILE: &str = "previous";
pub const NEXT_FILE: &str = "next";
pub const STATE_FILE: &str = "launcher-state.json";
pub const LOCK_FILE: &str = "launcher.lock";
pub const VERSIONS_DIR: &str = "versions";

/// Environment the launcher passes to the agent.
pub const ENV_INSTALL_ROOT: &str = "AGENT_INSTALL_ROOT";
pub const ENV_VERSION: &str = "AGENT_VERSION";

#[cfg(windows)]
pub const NODE_BIN: &str = "node.exe";
#[cfg(not(windows))]
pub const NODE_BIN: &str = "node";
pub const AGENT_ENTRY: &str = "agent.mjs";
