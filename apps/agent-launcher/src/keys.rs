//! Release public keys pinned at build time by `build.rs`.
use crate::manifest::parse_key_list;
use ed25519_dalek::VerifyingKey;

const PINNED: &str = include_str!(concat!(env!("OUT_DIR"), "/pinned-keys.txt"));

/// Test builds only: replaces the pinned keys (an empty value means "no key").
#[cfg(feature = "test-support")]
pub const ENV_TEST_KEYS: &str = "AGENT_LAUNCHER_TEST_KEYS";

pub fn pinned_keys() -> Result<Vec<VerifyingKey>, String> {
    #[cfg(feature = "test-support")]
    if let Ok(over) = std::env::var(ENV_TEST_KEYS) {
        return parse_key_list(&over).map_err(|e| format!("{ENV_TEST_KEYS}: {e}"));
    }
    parse_key_list(PINNED).map_err(|e| format!("pinned release key: {e}"))
}
