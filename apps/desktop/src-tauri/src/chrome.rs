//! Facts about this computer the app checks itself, before any engine exists: where Google Chrome is
//! (the same places the agent looks) and whether the app runs from its installed location.
use std::path::{Path, PathBuf};

/// Chrome's executable in the places the agent's `findChrome` looks; `GOMFEED_CHROME_PATH` wins.
pub fn chrome_candidates(env: impl Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    if let Some(path) = env("GOMFEED_CHROME_PATH").filter(|p| !p.is_empty()) {
        return vec![PathBuf::from(path)];
    }
    let mut out = Vec::new();
    if cfg!(target_os = "macos") {
        let app = "Google Chrome.app/Contents/MacOS/Google Chrome";
        out.push(Path::new("/Applications").join(app));
        if let Some(home) = env("HOME") {
            out.push(Path::new(&home).join("Applications").join(app));
        }
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(base) = env(var) {
                out.push(
                    Path::new(&base)
                        .join("Google")
                        .join("Chrome")
                        .join("Application")
                        .join("chrome.exe"),
                );
            }
        }
    }
    out
}

pub fn chrome_found() -> bool {
    chrome_candidates(|k| std::env::var(k).ok())
        .iter()
        .any(|p| p.is_file())
}

/// macOS: whether the app bundle sits in `/Applications` or `~/Applications`. Opened from the dmg or
/// from a translocated copy, the start-at-login entry would point at a path gone after a reboot.
/// Other systems: always (the Windows installer chose the folder).
pub fn in_applications(exe: &Path, home: Option<&Path>) -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    let user_apps = home.map(|h| h.join("Applications"));
    exe.starts_with("/Applications/") || user_apps.is_some_and(|dir| exe.starts_with(dir))
}

pub fn in_applications_here() -> bool {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    std::env::current_exe().is_ok_and(|exe| in_applications(&exe, home.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_override_replaces_the_usual_places() {
        let env = |k: &str| (k == "GOMFEED_CHROME_PATH").then(|| "/opt/chrome".to_string());
        assert_eq!(chrome_candidates(env), vec![PathBuf::from("/opt/chrome")]);
        let none = |k: &str| (k == "HOME").then(|| "/Users/me".to_string());
        let list = chrome_candidates(none);
        if cfg!(target_os = "macos") {
            assert_eq!(
                list[0],
                Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            );
            assert_eq!(
                list[1],
                Path::new("/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_applications_folders_count() {
        let home = Path::new("/Users/me");
        assert!(in_applications(
            Path::new("/Applications/Gomfeed.app/Contents/MacOS/gomfeed-desktop"),
            Some(home)
        ));
        assert!(in_applications(
            Path::new("/Users/me/Applications/Gomfeed.app/Contents/MacOS/gomfeed-desktop"),
            Some(home)
        ));
        assert!(!in_applications(
            Path::new("/Volumes/Gomfeed/Gomfeed.app/Contents/MacOS/gomfeed-desktop"),
            Some(home)
        ));
        assert!(!in_applications(
            Path::new(
                "/private/var/folders/xy/T/AppTranslocation/1234/d/Gomfeed.app/Contents/MacOS/gomfeed-desktop"
            ),
            Some(home)
        ));
        assert!(!in_applications(
            Path::new("/Users/me/Downloads/Gomfeed.app/Contents/MacOS/gomfeed-desktop"),
            Some(home)
        ));
    }
}
