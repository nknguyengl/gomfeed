//! Signed manifest of a version directory: every file listed with its sha256, signed with ed25519.
//! Verification fails closed: bad signature, wrong version or platform, unsafe or colliding path,
//! missing, extra, changed or non-regular file. Error codes match `IntegrityError` on the agent side.
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::semver::is_agent_version;

pub const MANIFEST_FILE: &str = "manifest.json";
pub const SIGNATURE_FILE: &str = "manifest.sig";
pub const SCHEMA: u64 = 1;
/// Every `VerifyError::code`, in the agent's `INTEGRITY_CODES` order.
pub const INTEGRITY_CODES: [&str; 9] = [
    "BAD_SIGNATURE",
    "BAD_MANIFEST",
    "VERSION_MISMATCH",
    "PLATFORM_MISMATCH",
    "NOT_REGULAR",
    "MISSING",
    "EXTRA",
    "HASH_MISMATCH",
    "PATH_COLLISION",
];

#[derive(Debug)]
pub enum VerifyError {
    Io(PathBuf, io::Error),
    BadSignature,
    BadManifest(String),
    VersionMismatch { expected: String, manifest: String },
    PlatformMismatch { expected: String, manifest: String },
    NotRegular(String),
    Missing(String),
    Extra(String),
    HashMismatch(String),
    PathCollision(String, String),
}

impl VerifyError {
    /// Stable code shared with the agent's `IntegrityError.code`. I/O failures have none: they are
    /// not evidence that the tree is bad, so callers must not mark a version bad because of them.
    pub fn code(&self) -> Option<&'static str> {
        Some(match self {
            Self::Io(..) => return None,
            Self::BadSignature => "BAD_SIGNATURE",
            Self::BadManifest(_) => "BAD_MANIFEST",
            Self::VersionMismatch { .. } => "VERSION_MISMATCH",
            Self::PlatformMismatch { .. } => "PLATFORM_MISMATCH",
            Self::NotRegular(_) => "NOT_REGULAR",
            Self::Missing(_) => "MISSING",
            Self::Extra(_) => "EXTRA",
            Self::HashMismatch(_) => "HASH_MISMATCH",
            Self::PathCollision(..) => "PATH_COLLISION",
        })
    }
}

impl fmt::Display for VerifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(p, e) => write!(f, "cannot read {}: {e}", p.display()),
            Self::BadSignature => write!(
                f,
                "manifest signature does not verify against any pinned key"
            ),
            Self::BadManifest(m) => write!(f, "malformed manifest: {m}"),
            Self::VersionMismatch { expected, manifest } => write!(
                f,
                "expected version {expected} but manifest says {manifest}"
            ),
            Self::PlatformMismatch { expected, manifest } => write!(
                f,
                "expected platform {expected} but manifest says {manifest}"
            ),
            Self::NotRegular(p) => write!(
                f,
                "{p} is not a regular file or directory (symlinks are refused)"
            ),
            Self::Missing(p) => write!(f, "{p} is listed in the manifest but missing"),
            Self::Extra(p) => write!(f, "{p} is not listed in the manifest"),
            Self::HashMismatch(p) => write!(f, "{p} does not match its manifest hash"),
            Self::PathCollision(a, b) => write!(f, "{a} and {b} differ only by letter case"),
        }
    }
}

impl std::error::Error for VerifyError {}

pub fn parse_key_hex(hex: &str) -> Result<VerifyingKey, String> {
    let hex = hex.trim();
    if hex.len() != 64 || !hex.is_ascii() {
        return Err(format!(
            "public key must be 64 hex chars, got {}",
            hex.len()
        ));
    }
    let mut bytes = [0u8; 32];
    for (i, b) in bytes.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16)
            .map_err(|e| format!("public key is not hex: {e}"))?;
    }
    VerifyingKey::from_bytes(&bytes).map_err(|e| format!("invalid ed25519 public key: {e}"))
}

/// Parses hex keys separated by whitespace or commas; text after `#` up to the end of a line is a
/// comment. An empty list is valid.
pub fn parse_key_list(text: &str) -> Result<Vec<VerifyingKey>, String> {
    text.lines()
        .map(|l| l.split('#').next().unwrap_or(""))
        .flat_map(|l| l.split(|c: char| c.is_whitespace() || c == ','))
        .filter(|s| !s.is_empty())
        .map(parse_key_hex)
        .collect()
}

fn sha256_file(path: &Path) -> Result<String, VerifyError> {
    let io_err = |e| VerifyError::Io(path.to_path_buf(), e);
    let mut file = fs::File::open(path).map_err(io_err)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file.read(&mut buf).map_err(io_err)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

/// A manifest path: relative, `/`-separated, printable ASCII, at most 1024 bytes, no `\` or `:`
/// (drive letters, alternate data streams), no empty, `.` or `..` segment, and no segment ending in
/// `.` or a space (Windows drops those, so two entries could name one file). Same rule as the agent's
/// `isSafeRelativePath`.
pub fn is_safe_relative_path(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 1024
        && p.bytes()
            .all(|b| (0x20..=0x7e).contains(&b) && b != b'\\' && b != b':')
        && p.split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != ".." && !seg.ends_with(['.', ' ']))
}

pub const PLATFORMS: [&str; 3] = ["darwin-arm64", "darwin-x64", "win32-x64"];

/// The parts of a manifest that verification needs.
struct Manifest {
    version: String,
    platform: String,
    files: BTreeMap<String, String>,
}

/// Collects every regular file under `dir` keyed by its `/`-separated relative path.
fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, PathBuf>) -> Result<(), VerifyError> {
    for entry in fs::read_dir(dir).map_err(|e| VerifyError::Io(dir.to_path_buf(), e))? {
        let entry = entry.map_err(|e| VerifyError::Io(dir.to_path_buf(), e))?;
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|_| VerifyError::BadManifest(format!("{} escaped the tree", path.display())))?
            .components()
            .map(|c| c.as_os_str().to_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| VerifyError::NotRegular(format!("non UTF-8 path {}", path.display())))?
            .join("/");
        // symlink_metadata: a symlink (or Windows junction) is reported as itself, never followed.
        let meta = fs::symlink_metadata(&path).map_err(|e| VerifyError::Io(path.clone(), e))?;
        if meta.is_dir() {
            walk(root, &path, out)?;
        } else if meta.is_file() {
            out.insert(rel, path);
        } else {
            return Err(VerifyError::NotRegular(rel));
        }
    }
    Ok(())
}

/// Schema and paths, the way the agent's zod schema checks them: any violation is `BAD_MANIFEST`,
/// then a manifest listing itself, then case collisions.
fn parse_manifest(bytes: &[u8]) -> Result<Manifest, VerifyError> {
    let bad = |m: String| VerifyError::BadManifest(m);
    let doc: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| bad(format!("manifest is not JSON: {e}")))?;
    let obj = doc
        .as_object()
        .ok_or_else(|| bad("manifest is not an object".into()))?;
    if let Some(k) = obj
        .keys()
        .find(|k| !matches!(k.as_str(), "schema" | "version" | "platform" | "files"))
    {
        return Err(bad(format!("unknown field {k:?}")));
    }
    if obj.get("schema").and_then(serde_json::Value::as_u64) != Some(SCHEMA) {
        return Err(bad(format!("\"schema\" must be {SCHEMA}")));
    }
    let version = obj
        .get("version")
        .and_then(|v| v.as_str())
        .filter(|v| is_agent_version(v));
    let version = version.ok_or_else(|| bad("\"version\" is not a valid version".into()))?;
    let platform = obj
        .get("platform")
        .and_then(|v| v.as_str())
        .filter(|p| PLATFORMS.contains(p));
    let platform = platform.ok_or_else(|| bad("\"platform\" is not a release platform".into()))?;
    let listed = obj
        .get("files")
        .and_then(|v| v.as_object())
        .ok_or_else(|| bad("missing \"files\" object".into()))?;
    let mut files = BTreeMap::new();
    for (path, hash) in listed {
        if !is_safe_relative_path(path) {
            return Err(bad(format!("unsafe path {path:?}")));
        }
        match hash.as_str() {
            Some(h)
                if h.len() == 64 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) =>
            {
                files.insert(path.clone(), h.to_owned())
            }
            _ => return Err(bad(format!("bad sha256 for {path}"))),
        };
    }
    if files.contains_key(MANIFEST_FILE) || files.contains_key(SIGNATURE_FILE) {
        return Err(bad("the manifest lists itself or its signature".into()));
    }
    // macOS and Windows file systems are case-insensitive by default.
    let mut folded: BTreeMap<String, &str> = BTreeMap::new();
    for path in files.keys() {
        if let Some(other) = folded.insert(path.to_ascii_lowercase(), path) {
            return Err(VerifyError::PathCollision(other.to_owned(), path.clone()));
        }
    }
    Ok(Manifest {
        version: version.to_owned(),
        platform: platform.to_owned(),
        files,
    })
}

/// A required file of the tree; absence is `MISSING`, like on the agent side.
fn read_required(dir: &Path, name: &str) -> Result<Vec<u8>, VerifyError> {
    let path = dir.join(name);
    fs::read(&path).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            VerifyError::Missing(name.to_owned())
        } else {
            VerifyError::Io(path, e)
        }
    })
}

fn check_signature(
    manifest: &[u8],
    sig_bytes: &[u8],
    keys: &[VerifyingKey],
) -> Result<(), VerifyError> {
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| VerifyError::BadSignature)?;
    let sig = Signature::from_bytes(&sig_arr);
    if keys.iter().any(|k| k.verify_strict(manifest, &sig).is_ok()) {
        Ok(())
    } else {
        Err(VerifyError::BadSignature)
    }
}

/// Verifies `dir` against its manifest for `version` on `platform`. Returns the number of files checked.
pub fn verify_tree(
    dir: &Path,
    version: &str,
    platform: &str,
    keys: &[VerifyingKey],
) -> Result<usize, VerifyError> {
    let root_meta = fs::symlink_metadata(dir).map_err(|e| VerifyError::Io(dir.to_path_buf(), e))?;
    if !root_meta.is_dir() {
        return Err(VerifyError::NotRegular(".".into()));
    }
    let bytes = read_required(dir, MANIFEST_FILE)?;
    check_signature(&bytes, &read_required(dir, SIGNATURE_FILE)?, keys)?;
    let manifest = parse_manifest(&bytes)?;
    if manifest.version != version {
        return Err(VerifyError::VersionMismatch {
            expected: version.to_owned(),
            manifest: manifest.version,
        });
    }
    if manifest.platform != platform {
        return Err(VerifyError::PlatformMismatch {
            expected: platform.to_owned(),
            manifest: manifest.platform,
        });
    }
    let expected = manifest.files;
    let mut actual = BTreeMap::new();
    walk(dir, dir, &mut actual)?;
    actual.remove(MANIFEST_FILE);
    actual.remove(SIGNATURE_FILE);

    // Cheap set comparison first, hashing last.
    if let Some(extra) = actual.keys().find(|p| !expected.contains_key(*p)) {
        return Err(VerifyError::Extra(extra.clone()));
    }
    let present: HashSet<&String> = actual.keys().collect();
    if let Some(missing) = expected.keys().find(|p| !present.contains(p)) {
        return Err(VerifyError::Missing(missing.clone()));
    }
    for (rel, path) in &actual {
        if sha256_file(path)? != expected[rel] {
            return Err(VerifyError::HashMismatch(rel.clone()));
        }
    }
    Ok(actual.len())
}

/// `${process.platform}-${process.arch}` of the running machine, as the agent spells it.
pub fn current_platform() -> String {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    format!("{os}-{arch}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);
    const PLATFORM: &str = "darwin-arm64";

    struct Fixture {
        dir: PathBuf,
        key: SigningKey,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Some(base) = self.dir.parent() {
                let _ = fs::remove_dir_all(base);
            }
        }
    }

    fn hex_sha(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    /// Builds `<tmp>/<n>/1.0.0/{node,agent.mjs,node_modules/pkg/index.js}` with a valid signed manifest.
    fn fixture() -> Fixture {
        let base = std::env::temp_dir().join(format!(
            "launcher-manifest-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let dir = base.join("1.0.0");
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        let files: [(&str, &[u8]); 3] = [
            ("node", b"binary"),
            ("agent.mjs", b"console.log(1)"),
            ("node_modules/pkg/index.js", b"export {}"),
        ];
        let mut listed = serde_json::Map::new();
        for (rel, body) in files {
            fs::write(dir.join(rel), body).unwrap();
            listed.insert(rel.to_owned(), hex_sha(body).into());
        }
        let fx = Fixture {
            dir,
            key: SigningKey::from_bytes(&[42u8; 32]),
        };
        sign(
            &fx,
            &serde_json::json!({ "schema": 1, "version": "1.0.0", "platform": PLATFORM, "files": listed }),
        );
        fx
    }

    fn sign(fx: &Fixture, manifest: &serde_json::Value) {
        let bytes = serde_json::to_vec(manifest).unwrap();
        fs::write(fx.dir.join(MANIFEST_FILE), &bytes).unwrap();
        fs::write(fx.dir.join(SIGNATURE_FILE), fx.key.sign(&bytes).to_bytes()).unwrap();
    }

    fn resign_with(fx: &Fixture, edit: impl FnOnce(&mut serde_json::Value)) {
        let mut doc: serde_json::Value =
            serde_json::from_slice(&fs::read(fx.dir.join(MANIFEST_FILE)).unwrap()).unwrap();
        edit(&mut doc);
        sign(fx, &doc);
    }

    fn verify(fx: &Fixture) -> Result<usize, VerifyError> {
        verify_tree(&fx.dir, "1.0.0", PLATFORM, &[fx.key.verifying_key()])
    }

    fn code(r: Result<usize, VerifyError>) -> &'static str {
        r.expect_err("verification should fail")
            .code()
            .unwrap_or("IO")
    }

    #[test]
    fn accepts_untouched_directory() {
        assert_eq!(verify(&fixture()).unwrap(), 3);
    }

    #[test]
    fn accepts_any_of_the_pinned_keys() {
        let fx = fixture();
        let other = SigningKey::from_bytes(&[7u8; 32]).verifying_key();
        assert_eq!(
            verify_tree(&fx.dir, "1.0.0", PLATFORM, &[other, fx.key.verifying_key()]).unwrap(),
            3
        );
    }

    #[test]
    fn rejects_modified_file() {
        let fx = fixture();
        fs::write(fx.dir.join("agent.mjs"), b"console.log(2)").unwrap();
        assert!(matches!(verify(&fx), Err(VerifyError::HashMismatch(p)) if p == "agent.mjs"));
    }

    #[test]
    fn rejects_extra_and_missing_files() {
        let fx = fixture();
        fs::write(fx.dir.join("node_modules/pkg/evil.js"), b"x").unwrap();
        assert!(
            matches!(verify(&fx), Err(VerifyError::Extra(p)) if p == "node_modules/pkg/evil.js")
        );
        fs::remove_file(fx.dir.join("node_modules/pkg/evil.js")).unwrap();
        fs::remove_file(fx.dir.join("node_modules/pkg/index.js")).unwrap();
        assert!(
            matches!(verify(&fx), Err(VerifyError::Missing(p)) if p == "node_modules/pkg/index.js")
        );
    }

    #[test]
    fn rejects_bad_signatures() {
        let fx = fixture();
        let other = SigningKey::from_bytes(&[7u8; 32]).verifying_key();
        assert_eq!(
            code(verify_tree(&fx.dir, "1.0.0", PLATFORM, &[other])),
            "BAD_SIGNATURE"
        );
        assert_eq!(
            code(verify_tree(&fx.dir, "1.0.0", PLATFORM, &[])),
            "BAD_SIGNATURE"
        );
        fs::write(fx.dir.join(SIGNATURE_FILE), [0u8; 10]).unwrap();
        assert_eq!(code(verify(&fx)), "BAD_SIGNATURE");
    }

    #[test]
    fn rejects_tampered_manifest() {
        let fx = fixture();
        let mut bytes = fs::read(fx.dir.join(MANIFEST_FILE)).unwrap();
        let last = bytes.len() - 2;
        bytes[last] ^= 1;
        fs::write(fx.dir.join(MANIFEST_FILE), bytes).unwrap();
        assert_eq!(code(verify(&fx)), "BAD_SIGNATURE");
    }

    #[test]
    fn rejects_other_version_or_platform() {
        let fx = fixture();
        let keys = [fx.key.verifying_key()];
        assert_eq!(
            code(verify_tree(&fx.dir, "2.0.0", PLATFORM, &keys)),
            "VERSION_MISMATCH"
        );
        assert_eq!(
            code(verify_tree(&fx.dir, "1.0.0", "win32-x64", &keys)),
            "PLATFORM_MISMATCH"
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks() {
        let fx = fixture();
        std::os::unix::fs::symlink("/etc/hosts", fx.dir.join("link")).unwrap();
        assert!(matches!(verify(&fx), Err(VerifyError::NotRegular(p)) if p == "link"));
        let alias = fx.dir.with_file_name("alias");
        std::os::unix::fs::symlink(&fx.dir, &alias).unwrap();
        assert_eq!(
            code(verify_tree(
                &alias,
                "1.0.0",
                PLATFORM,
                &[fx.key.verifying_key()]
            )),
            "NOT_REGULAR"
        );
    }

    #[test]
    fn rejects_malformed_manifests_even_when_signed() {
        type Mutation = fn(&mut serde_json::Value);
        let cases: [(&str, Mutation); 7] = [
            ("bad hash", |d| d["files"]["node"] = "zz".into()),
            ("schema", |d| d["schema"] = 2.into()),
            ("unknown field", |d| d["extra"] = true.into()),
            ("parent segment", |d| {
                d["files"]["../node"] = d["files"]["node"].clone()
            }),
            ("absolute", |d| {
                d["files"]["/node"] = d["files"]["node"].clone()
            }),
            ("backslash", |d| {
                d["files"]["node_modules\\pkg"] = d["files"]["node"].clone()
            }),
            ("lists manifest", |d| {
                d["files"][MANIFEST_FILE] = d["files"]["node"].clone()
            }),
        ];
        for (name, edit) in cases {
            let fx = fixture();
            resign_with(&fx, edit);
            assert_eq!(code(verify(&fx)), "BAD_MANIFEST", "{name}");
        }
    }

    #[test]
    fn rejects_case_insensitive_duplicates() {
        let fx = fixture();
        resign_with(&fx, |d| {
            d["files"]["Agent.mjs"] = d["files"]["agent.mjs"].clone()
        });
        assert_eq!(code(verify(&fx)), "PATH_COLLISION");
    }

    #[test]
    fn safe_relative_paths() {
        for ok in ["a", "a/b.js", "node_modules/@x/y/package.json", "..a/b"] {
            assert!(is_safe_relative_path(ok), "{ok}");
        }
        for bad in [
            "", "/a", "a/../b", "..", "./a", "a//b", "a/", "a\\b", "C:\\x",
        ] {
            assert!(!is_safe_relative_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn parses_hex_public_keys() {
        let key = SigningKey::from_bytes(&[42u8; 32]).verifying_key();
        let hex: String = key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(parse_key_hex(&hex).unwrap(), key);
        assert_eq!(parse_key_list(&format!("{hex}, {hex}\n")).unwrap().len(), 2);
        assert!(parse_key_list("").unwrap().is_empty());
        assert!(parse_key_hex("abcd").is_err());
        assert!(parse_key_hex(&"g".repeat(64)).is_err());
    }
}
