//! The two version stores and version selection.
//! `S` (install root) is the read-only directory the installer owns; its `current` is the floor no
//! selection may go below. `U` (updates dir) is the per-user directory the agent downloads into.
//! A version is looked up in `S/versions` first, then `U/versions`.
use crate::contract::{CURRENT_FILE, PREVIOUS_FILE, VERSIONS_DIR};
use crate::log::{log, utc_now_iso};
use crate::manifest::{VerifyError, verify_tree};
use crate::semver::{is_agent_version, is_newer, is_older};
use crate::state::{LauncherState, Rollback, read_pointer, write_pointer};
use ed25519_dalek::VerifyingKey;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The hub accepts at most this many characters in a rollback reason.
pub const MAX_REASON_CHARS: usize = 200;

/// Why a build without a pinned release key runs nothing, not even the installer's own version.
pub const NO_PINNED_KEY: &str =
    "no pinned release key: this build cannot run, see apps/agent/release/manifest-public-keys.txt";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Install,
    Updates,
}

impl fmt::Display for Origin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Install => "install dir",
            Self::Updates => "updates dir",
        })
    }
}

#[derive(Debug)]
pub enum Refusal {
    InvalidName,
    NotInstalled,
    /// The build pinned no key, so no signature can be checked.
    NoPinnedKey,
    Integrity(VerifyError),
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidName => f.write_str("not a valid version name"),
            Self::NotInstalled => f.write_str("not installed"),
            Self::NoPinnedKey => f.write_str(NO_PINNED_KEY),
            Self::Integrity(e) => match e.code() {
                Some(code) => write!(f, "{code}: {e}"),
                None => write!(f, "{e}"),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verified {
    pub version: String,
    pub dir: PathBuf,
    pub origin: Origin,
    pub files: usize,
}

pub struct Install {
    /// `S`
    pub root: PathBuf,
    /// `U`
    pub updates: PathBuf,
    pub keys: Vec<VerifyingKey>,
    /// `darwin-arm64 | darwin-x64 | win32-x64`
    pub platform: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Service: repoint `U/current` and record fallbacks.
    Write,
    /// CLI front and `verify`: never touch `U`.
    ReadOnly,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selection {
    pub verified: Verified,
    pub floor: String,
    pub fell_back: Option<Rollback>,
}

impl Install {
    pub fn locate(&self, v: &str) -> Option<(PathBuf, Origin)> {
        let s = self.root.join(VERSIONS_DIR).join(v);
        if fs::symlink_metadata(&s).is_ok() {
            return Some((s, Origin::Install));
        }
        let u = self.updates.join(VERSIONS_DIR).join(v);
        fs::symlink_metadata(&u)
            .is_ok()
            .then_some((u, Origin::Updates))
    }

    pub fn verify(&self, v: &str) -> Result<Verified, Refusal> {
        if !is_agent_version(v) {
            return Err(Refusal::InvalidName);
        }
        if self.keys.is_empty() {
            return Err(Refusal::NoPinnedKey);
        }
        let (dir, origin) = self.locate(v).ok_or(Refusal::NotInstalled)?;
        let files = verify_tree(&dir, v, &self.platform, &self.keys).map_err(Refusal::Integrity)?;
        Ok(Verified {
            version: v.to_owned(),
            dir,
            origin,
            files,
        })
    }

    /// Logs the outcome of a verification; returns it unchanged.
    pub fn verify_logged(&self, v: &str) -> Result<Verified, Refusal> {
        let started = std::time::Instant::now();
        let r = self.verify(v);
        match &r {
            Ok(ok) => log(&format!(
                "verified {v} in {}: {} files in {} ms",
                ok.origin,
                ok.files,
                started.elapsed().as_millis()
            )),
            Err(e) => log(&format!("refusing version {v}: {e}")),
        }
        r
    }

    /// `S/current`: the installer's version and the anti-rollback floor. Required.
    pub fn floor(&self) -> Result<String, String> {
        read_pointer(&self.root, CURRENT_FILE)
            .map_err(|e| {
                format!(
                    "cannot read {}: {e}",
                    self.root.join(CURRENT_FILE).display()
                )
            })?
            .ok_or_else(|| {
                format!(
                    "installation is incomplete: {} is missing",
                    self.root.join(CURRENT_FILE).display()
                )
            })
    }

    fn pointer(&self, name: &str) -> Option<String> {
        read_pointer(&self.updates, name).unwrap_or_else(|e| {
            log(&format!(
                "ignoring {}: {e}",
                self.updates.join(name).display()
            ));
            None
        })
    }

    pub fn current(&self) -> Option<String> {
        self.pointer(CURRENT_FILE)
    }

    pub fn previous(&self) -> Option<String> {
        self.pointer(PREVIOUS_FILE)
    }

    /// The version selection would try first: the highest of `U/current` and `S/current` that is not
    /// below the floor, skipping bad versions unless nothing else is left.
    pub fn primary(&self, floor: &str, state: &LauncherState) -> String {
        let mut candidates: Vec<String> = vec![floor.to_owned()];
        if let Some(c) = self.current().filter(|c| !is_older(c, floor) && c != floor) {
            candidates.push(c);
        }
        let usable: Vec<&String> = candidates.iter().filter(|c| !state.is_bad(c)).collect();
        let pool: Vec<&String> = if usable.is_empty() {
            candidates.iter().collect()
        } else {
            usable
        };
        pool.into_iter().fold(floor.to_owned(), |best, c| {
            if is_newer(c, &best) { c.clone() } else { best }
        })
    }

    /// Picks the version to run. Falls back to `U/previous`, then `S/current`, when the primary
    /// candidate fails verification. In `Write` mode, repoints `U/current` and records a fallback in
    /// `state.last_rollback` (the caller saves the state).
    /// Without a pinned key nothing is selected and nothing is marked bad: the build itself is unusable.
    pub fn select(&self, state: &mut LauncherState, mode: Mode) -> Result<Selection, String> {
        if self.keys.is_empty() {
            return Err(NO_PINNED_KEY.to_owned());
        }
        let floor = self.floor()?;
        let primary = self.primary(&floor, state);
        let (verified, fell_back) = match self.verify_logged(&primary) {
            Ok(v) => (v, None),
            Err(refusal) => {
                let mut fallbacks = Vec::new();
                if let Some(p) = self
                    .previous()
                    .filter(|p| *p != primary && !is_older(p, &floor) && !state.is_bad(p))
                {
                    fallbacks.push(p);
                }
                if floor != primary && !fallbacks.contains(&floor) {
                    fallbacks.push(floor.clone());
                }
                let verified = fallbacks
                    .iter()
                    .find_map(|f| self.verify_logged(f).ok())
                    .ok_or_else(|| format!("no installed version passes verification (tried {primary} and {fallbacks:?})"))?;
                let rollback = rollback_record(
                    &primary,
                    &verified.version,
                    &format!("failed verification: {refusal}"),
                );
                (verified, Some(rollback))
            }
        };
        if mode == Mode::Write {
            if let Some(r) = &fell_back {
                log(&format!("falling back from {} to {}", r.from, r.to));
                state.last_rollback = Some(r.clone());
            }
            // The verified version runs either way; a failed write only costs a re-selection.
            if let Err(e) = self.set_current(&verified.version) {
                log(&format!(
                    "cannot write {}: {e}",
                    self.updates.join(CURRENT_FILE).display()
                ));
            }
        }
        Ok(Selection {
            verified,
            floor,
            fell_back,
        })
    }

    /// Repoints `U/current` when it differs.
    pub fn set_current(&self, v: &str) -> io::Result<()> {
        if self.current().as_deref() == Some(v) {
            return Ok(());
        }
        write_pointer(&self.updates, CURRENT_FILE, v)
    }
}

pub fn rollback_record(from: &str, to: &str, reason: &str) -> Rollback {
    Rollback {
        from: from.to_owned(),
        to: to.to_owned(),
        reason: truncate_chars(reason, MAX_REASON_CHARS),
        at: utc_now_iso(),
    }
}

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// `S` for the running binary: the directory holding the launcher, symlinks resolved.
pub fn install_root_of_current_exe() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .and_then(fs::canonicalize)
        .map_err(|e| format!("cannot locate the launcher binary: {e}"))?;
    exe.parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "the launcher binary has no parent directory".to_owned())
}

/// The `Install` of this machine: `S` beside the binary, `U` from the agent's path rules, pinned keys.
pub fn from_environment() -> Result<Install, String> {
    let dirs = crate::paths::current_dirs()?;
    Ok(Install {
        root: install_root_of_current_exe()?,
        updates: PathBuf::from(dirs.updates_dir),
        keys: crate::keys::pinned_keys()?,
        platform: crate::manifest::current_platform(),
    })
}
