//! Launcher for the packaged agent: picks and verifies a version, supervises `node agent.mjs run`,
//! applies staged updates and rolls back versions that fail at startup.
pub mod contract;
pub mod install;
pub mod keys;
pub mod log;
pub mod manifest;
pub mod paths;
pub mod process;
pub mod semver;
pub mod state;
pub mod supervise;
