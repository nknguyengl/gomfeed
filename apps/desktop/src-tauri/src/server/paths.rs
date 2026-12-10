//! Where the bundled server keeps everything: one folder per user, readable by that user only.
//!
//! On Windows every path a Postgres binary is handed must be ASCII (initdb, the data folder, the log and
//! pg_dump's output all fail on other characters), so the folder lives under `C:\ProgramData` and is
//! named after the user's SID, never under the profile folder whose name may carry accents.
use super::ServerError;
use std::path::{Path, PathBuf};

/// Written first by a delete and removed last: a delete cut half way is finished by the next start,
/// never read as data.
const DELETING: &str = "deleting";

/// The app's identifier, as tauri.conf.json has it.
#[cfg(target_os = "macos")]
const APP_ID: &str = "com.gomfeed.desktop";

#[derive(Debug, Clone)]
pub struct Paths {
    pub root: PathBuf,
}

impl Paths {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Unpacked server payloads, one folder per version.
    pub fn payloads(&self) -> PathBuf {
        self.root.join("payload")
    }
    pub fn payload(&self, version: &str) -> PathBuf {
        self.payloads().join(version)
    }
    /// Names the payload version in use; replaced by a rename, so it is never half written.
    pub fn current(&self) -> PathBuf {
        self.payloads().join("current")
    }
    pub fn downloads(&self) -> PathBuf {
        self.root.join("downloads")
    }
    pub fn pgdata(&self) -> PathBuf {
        self.root.join("pgdata")
    }
    pub fn logs(&self) -> PathBuf {
        self.root.join("logs")
    }
    pub fn backups(&self) -> PathBuf {
        self.root.join("backups")
    }
    pub fn artifacts(&self) -> PathBuf {
        self.root.join("artifacts")
    }
    pub fn secrets(&self) -> PathBuf {
        self.root.join("secrets.json")
    }
    pub fn state(&self) -> PathBuf {
        self.root.join("state.json")
    }
    /// The tunnel's node: its tailnet sign-in and keys, kept until the person signs out.
    pub fn tunnel(&self) -> PathBuf {
        self.root.join("tunnel")
    }
    /// The services the hub is connected to and its administrators, with their keys.
    pub fn integrations(&self) -> PathBuf {
        self.root.join("integrations.json")
    }

    /// Creates the folder tree; a new root is made readable by the current user only.
    pub fn prepare(&self) -> Result<(), ServerError> {
        check_ascii(&self.root)?;
        if self.root.join(DELETING).exists() {
            self.delete()?;
        }
        let new = !self.root.exists();
        std::fs::create_dir_all(&self.root)
            .map_err(|e| ServerError::io(&format!("create {}", self.root.display()), e))?;
        if new {
            restrict(&self.root)?;
        }
        for dir in [
            self.payloads(),
            self.downloads(),
            self.logs(),
            self.backups(),
            self.artifacts(),
        ] {
            std::fs::create_dir_all(&dir)
                .map_err(|e| ServerError::io(&format!("create {}", dir.display()), e))?;
        }
        Ok(())
    }

    /// Deletes the whole folder. A marker goes in first and out last, so a delete that fails or is cut
    /// half way leaves a folder the next start finishes deleting, not a database without its keys.
    pub fn delete(&self) -> Result<(), ServerError> {
        let fail = |e| ServerError::io("delete the server data", e);
        let marker = self.root.join(DELETING);
        match std::fs::write(&marker, b"") {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(fail(e)),
        }
        for entry in std::fs::read_dir(&self.root).map_err(fail)? {
            let entry = entry.map_err(fail)?;
            if entry.file_name() == DELETING {
                continue;
            }
            let path = entry.path();
            if entry.file_type().map_err(fail)?.is_dir() {
                std::fs::remove_dir_all(&path).map_err(fail)?;
            } else {
                std::fs::remove_file(&path).map_err(fail)?;
            }
        }
        std::fs::remove_file(&marker).map_err(fail)?;
        std::fs::remove_dir(&self.root).map_err(fail)
    }
}

/// The default root for this user.
pub fn default_root() -> Result<PathBuf, ServerError> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .ok_or_else(|| ServerError::new("DATA_DIR", "HOME is not set"))?;
        Ok(PathBuf::from(home)
            .join("Library/Application Support")
            .join(APP_ID)
            .join("server"))
    }
    #[cfg(windows)]
    {
        let base = std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
        Ok(base.join("GomFeed").join(windows::user_sid()?))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Err(ServerError::new(
            "DATA_DIR",
            "the bundled server runs on macOS and Windows only",
        ))
    }
}

/// Refuses a root Postgres could not use: on Windows, a path with a character outside ASCII.
pub fn check_ascii(path: &Path) -> Result<(), ServerError> {
    if cfg!(windows) && !path.to_string_lossy().is_ascii() {
        return Err(ServerError::new(
            "PATH_NOT_ASCII",
            &format!(
                "the data folder {} has characters Postgres cannot open on Windows",
                path.display()
            ),
        ));
    }
    Ok(())
}

/// Refuses to run the server from a copy macOS moved aside (App Translocation, for an app opened from
/// Downloads or a disk image): that path disappears, and the watchdog and start-at-login point at it.
pub fn check_not_translocated(exe: &Path) -> Result<(), ServerError> {
    if exe.to_string_lossy().contains("/AppTranslocation/") {
        return Err(ServerError::new(
            "TRANSLOCATED",
            "move Gomfeed to the Applications folder and open it from there",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn restrict(dir: &Path) -> Result<(), ServerError> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| ServerError::io(&format!("restrict {}", dir.display()), e))
}

#[cfg(windows)]
fn restrict(dir: &Path) -> Result<(), ServerError> {
    windows::restrict(dir)
}

#[cfg(windows)]
mod windows {
    use super::ServerError;
    use crate::process;
    use std::path::Path;
    use std::process::Stdio;

    fn system32(exe: &str) -> std::path::PathBuf {
        std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| r"C:\Windows".into())
            .join("System32")
            .join(exe)
    }

    /// The current user's SID, e.g. `S-1-5-21-…-1001`: ASCII whatever the user's name is.
    pub fn user_sid() -> Result<String, ServerError> {
        let out = process::command(system32("whoami.exe"))
            .args(["/user", "/fo", "csv", "/nh"])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| ServerError::io("whoami", e))?;
        let text = String::from_utf8_lossy(&out.stdout);
        parse_sid(&text)
            .ok_or_else(|| ServerError::new("DATA_DIR", "whoami did not print the user's SID"))
    }

    /// The SID out of `whoami /user /fo csv /nh`: `"machine\name","S-1-5-…"`.
    pub fn parse_sid(text: &str) -> Option<String> {
        let sid = text.trim().rsplit(',').next()?.trim().trim_matches('"');
        let ok = sid.starts_with("S-1-")
            && sid
                .chars()
                .all(|c| c.is_ascii_digit() || c == '-' || c == 'S');
        ok.then(|| sid.to_string())
    }

    /// Drops what the folder inherits from ProgramData (every user may read there) and gives the
    /// current user full control, to it and everything made under it.
    pub fn restrict(dir: &Path) -> Result<(), ServerError> {
        let sid = user_sid()?;
        let status = process::command(system32("icacls.exe"))
            .arg(dir)
            .args(["/inheritance:r", "/grant:r"])
            .arg(format!("*{sid}:(OI)(CI)F"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| ServerError::io("icacls", e))?;
        if !status.success() {
            return Err(ServerError::new(
                "DATA_DIR",
                &format!("icacls could not restrict {}", dir.display()),
            ));
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn reads_the_sid_from_whoami() {
            assert_eq!(
                super::parse_sid("\"desktop-01\\ng\u{1b0}\u{1edd}i\",\"S-1-5-21-1-2-3-1001\"\r\n")
                    .as_deref(),
                Some("S-1-5-21-1-2-3-1001")
            );
            assert_eq!(super::parse_sid("nothing"), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_delete_cut_half_way_is_finished_by_the_next_start() {
        let tmp = super::super::test_dir("delete");
        let paths = Paths::new(tmp.join("server"));
        paths.prepare().unwrap();
        std::fs::write(paths.secrets(), b"{}").unwrap();
        std::fs::write(paths.integrations(), b"{}").unwrap();
        std::fs::create_dir_all(paths.pgdata().join("base")).unwrap();
        // The marker is in and the keys are gone, but the database is still there.
        std::fs::write(paths.root.join(DELETING), b"").unwrap();
        std::fs::remove_file(paths.secrets()).unwrap();
        paths.prepare().unwrap();
        assert!(!paths.pgdata().exists());
        assert!(!paths.integrations().exists());
        assert!(!paths.root.join(DELETING).exists());
        assert!(paths.logs().is_dir());
        paths.delete().unwrap();
        assert!(!paths.root.exists());
        // Deleting what is not there is not an error.
        paths.delete().unwrap();
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn everything_sits_under_the_root() {
        let p = Paths::new("/data");
        for dir in [
            p.payload("1.2.3"),
            p.current(),
            p.pgdata(),
            p.logs(),
            p.secrets(),
            p.state(),
            p.integrations(),
        ] {
            assert!(dir.starts_with("/data"));
        }
    }

    #[test]
    fn a_translocated_copy_is_refused() {
        let moved = Path::new(
            "/private/var/folders/xy/T/AppTranslocation/1234/d/Gomfeed.app/Contents/MacOS/gomfeed-desktop",
        );
        assert_eq!(
            check_not_translocated(moved).unwrap_err().code,
            "TRANSLOCATED"
        );
        assert!(
            check_not_translocated(Path::new(
                "/Applications/Gomfeed.app/Contents/MacOS/gomfeed-desktop"
            ))
            .is_ok()
        );
    }

    #[test]
    fn a_root_outside_ascii_is_refused_on_windows_only() {
        let accented = Path::new("C:/Users/Nguy\u{1ec5}n/GomFeed");
        assert_eq!(check_ascii(accented).is_err(), cfg!(windows));
        assert!(check_ascii(Path::new("C:/ProgramData/GomFeed/S-1-5-21")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_root_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = super::super::test_dir("paths");
        let p = Paths::new(tmp.join("root"));
        p.prepare().unwrap();
        let mode = std::fs::metadata(&p.root).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        assert!(p.logs().is_dir() && p.payloads().is_dir());
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
