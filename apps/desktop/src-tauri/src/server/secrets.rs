//! The six secrets the server needs, made from the OS random source on the first run and kept in the
//! data folder, readable by the user only. They go to children through the environment, never through
//! arguments or logs.
use super::ServerError;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::io::Write;
use std::path::Path;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Secrets {
    /// The `postgres` superuser, used by `hub prestart` only.
    pub postgres: String,
    pub hub_owner: String,
    pub hub_app: String,
    pub hub_system: String,
    /// 32 random bytes, base64 (HUB_KEK).
    pub hub_kek: String,
    pub auth_secret: String,
}

impl fmt::Debug for Secrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secrets([redacted])")
    }
}

fn random(len: usize) -> Result<Vec<u8>, ServerError> {
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|e| ServerError::new("SECRETS", &e.to_string()))?;
    Ok(buf)
}

/// Lowercase hex: printable ASCII, so SASLprep leaves a password as it is and a URL needs no escaping.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl Secrets {
    pub fn generate() -> Result<Self, ServerError> {
        let password = || random(24).map(|b| hex(&b));
        Ok(Self {
            postgres: password()?,
            hub_owner: password()?,
            hub_app: password()?,
            hub_system: password()?,
            hub_kek: base64::engine::general_purpose::STANDARD.encode(random(32)?),
            auth_secret: hex(&random(32)?),
        })
    }

    /// Every value, to look for in logs.
    pub fn values(&self) -> [&str; 6] {
        [
            &self.postgres,
            &self.hub_owner,
            &self.hub_app,
            &self.hub_system,
            &self.hub_kek,
            &self.auth_secret,
        ]
    }
}

/// Reads the saved secrets, or makes and saves them when there are none yet.
pub fn load_or_create(path: &Path) -> Result<Secrets, ServerError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| {
            ServerError::new(
                "SECRETS",
                &format!("{} is not readable as the server's secrets", path.display()),
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let secrets = Secrets::generate()?;
            let json = serde_json::to_vec_pretty(&secrets).expect("secrets serialize");
            write_private(path, &json)
                .map_err(|e| ServerError::io(&format!("write {}", path.display()), e))?;
            Ok(secrets)
        }
        Err(e) => Err(ServerError::io(&format!("read {}", path.display()), e)),
    }
}

/// Writes `bytes` to `path` through a temporary file and a rename, mode 0600 on Unix. On Windows the
/// data folder's own access list keeps other users out.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_strong_printable_distinct_values() {
        let s = Secrets::generate().unwrap();
        for v in [&s.postgres, &s.hub_owner, &s.hub_app, &s.hub_system] {
            assert_eq!(v.len(), 48);
            assert!(v.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        let kek = base64::engine::general_purpose::STANDARD
            .decode(&s.hub_kek)
            .unwrap();
        assert_eq!(kek.len(), 32);
        assert!(s.auth_secret.len() >= 32);
        let mut all = s.values().to_vec();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), 6);
        assert_eq!(format!("{s:?}"), "Secrets([redacted])");
    }

    #[test]
    fn are_made_once_then_read_back() {
        let tmp = super::super::test_dir("secrets");
        let path = tmp.join("secrets.json");
        let first = load_or_create(&path).unwrap();
        let second = load_or_create(&path).unwrap();
        assert_eq!(first, second);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::write(&path, b"{").unwrap();
        assert_eq!(load_or_create(&path).unwrap_err().code, "SECRETS");
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
