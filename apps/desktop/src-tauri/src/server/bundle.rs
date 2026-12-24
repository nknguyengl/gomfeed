//! A backup taken out of the app: one `.gfbackup` file holding the database dump, a manifest and,
//! when asked for, the server's configuration (keys and encryption secrets, never the Postgres
//! password). It is a tar of `manifest.json`, `hub.dump` and `config.json`; with a password the whole
//! tar is encrypted with age (scrypt), so not even the manifest can be read without it.
//!
//! Unpacking trusts nothing in the file: only the three known names, each once, as plain files, and
//! the dump is written to a private file in the data folder that is deleted when dropped.

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};

use age::secrecy::SecretString;
use serde::{Deserialize, Serialize};

use super::ServerError;
use super::backup::Kind;

pub const EXTENSION: &str = "gfbackup";
/// The bundle layout this app writes; a newer one is refused rather than half read.
pub const FORMAT: u32 = 1;

const MANIFEST: &str = "manifest.json";
const DUMP: &str = "hub.dump";
const CONFIG: &str = "config.json";
/// The manifest and the configuration are read into memory; anything larger is not one of ours.
const SMALL_MAX: u64 = 1 << 20;
/// Every age file starts with this line.
const AGE_MAGIC: &[u8] = b"age-encryption.org/";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    pub kind: Kind,
    /// RFC 3339, UTC.
    pub created_at: String,
    pub server_version: String,
    pub app_version: String,
    pub with_config: bool,
}

/// What `unpack` took out of a bundle. The dump is deleted when this is dropped.
#[derive(Debug)]
pub struct Unpacked {
    pub manifest: Manifest,
    pub dump: TempFile,
    pub config: Option<Vec<u8>>,
}

/// A private file deleted when dropped, whatever happened in between.
#[derive(Debug)]
pub struct TempFile(PathBuf);

impl TempFile {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Writes `dump` (with `config` when given) as a bundle at `out`, encrypted when `password` is given.
/// The bundle appears under its name only once it is complete.
pub fn pack(
    out: &Path,
    dump: &Path,
    manifest: &Manifest,
    config: Option<&[u8]>,
    password: Option<&str>,
) -> Result<(), ServerError> {
    let manifest = Manifest {
        format: FORMAT,
        with_config: config.is_some(),
        ..manifest.clone()
    };
    let dir = out.parent().unwrap_or(Path::new("."));
    let (file, partial) = private_file(dir, "gfbackup")
        .map_err(|e| ServerError::io(&format!("write in {}", dir.display()), e))?;
    let written = (|| -> io::Result<()> {
        let out = BufWriter::new(file);
        match password {
            Some(password) => {
                let encryptor = age::Encryptor::with_user_passphrase(secret(password));
                let mut writer = encryptor.wrap_output(out)?;
                write_tar(&mut writer, dump, &manifest, config)?;
                writer
                    .finish()?
                    .into_inner()
                    .map_err(|e| e.into_error())?
                    .sync_all()
            }
            None => {
                let mut out = out;
                write_tar(&mut out, dump, &manifest, config)?;
                out.into_inner().map_err(|e| e.into_error())?.sync_all()
            }
        }
    })();
    let result = written.and_then(|()| std::fs::rename(&partial.0, out));
    result.map_err(|e| ServerError::io(&format!("write {}", out.display()), e))?;
    std::mem::forget(partial);
    Ok(())
}

fn write_tar(
    out: &mut impl Write,
    dump: &Path,
    manifest: &Manifest,
    config: Option<&[u8]>,
) -> io::Result<()> {
    let mut tar = tar::Builder::new(out);
    let json = serde_json::to_vec_pretty(manifest).expect("manifest serializes");
    append(&mut tar, MANIFEST, json.len() as u64, &json[..])?;
    let file = File::open(dump)?;
    let size = file.metadata()?.len();
    append(&mut tar, DUMP, size, file)?;
    if let Some(config) = config {
        append(&mut tar, CONFIG, config.len() as u64, config)?;
    }
    tar.finish()
}

fn append(
    tar: &mut tar::Builder<impl Write>,
    name: &str,
    size: u64,
    data: impl Read,
) -> io::Result<()> {
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Regular);
    header.set_size(size);
    header.set_mode(0o600);
    header.set_mtime(0);
    // A file that changed size while being read would make a tar the reader refuses; say so here.
    tar.append_data(&mut header, name, data.take(size))
}

/// Whether the bundle at `path` needs a password to open.
pub fn is_encrypted(path: &Path) -> Result<bool, ServerError> {
    let mut start = [0u8; AGE_MAGIC.len()];
    let mut file =
        File::open(path).map_err(|e| ServerError::io(&format!("open {}", path.display()), e))?;
    let mut got = 0;
    while got < start.len() {
        match file.read(&mut start[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(ServerError::io(&format!("read {}", path.display()), e)),
        }
    }
    Ok(start[..got] == *AGE_MAGIC)
}

/// Opens the bundle at `path` and writes its dump to a private file in `work_dir` (the data folder).
///
/// Errors: `BACKUP_PASSWORD_NEEDED` (encrypted, no password given), `BACKUP_PASSWORD` (wrong
/// password), `BACKUP_FORMAT` (made by a newer app), `BACKUP_CORRUPT` (anything else wrong in it).
pub fn unpack(
    path: &Path,
    password: Option<&str>,
    work_dir: &Path,
) -> Result<Unpacked, ServerError> {
    let encrypted = is_encrypted(path)?;
    let file =
        File::open(path).map_err(|e| ServerError::io(&format!("open {}", path.display()), e))?;
    let input = BufReader::new(file);
    let reader: Box<dyn Read> = if encrypted {
        let Some(password) = password else {
            return Err(ServerError::new(
                "BACKUP_PASSWORD_NEEDED",
                "this backup has a password",
            ));
        };
        let decryptor = age::Decryptor::new_buffered(input).map_err(|e| corrupt(&e.to_string()))?;
        if !decryptor.is_scrypt() {
            return Err(corrupt("it is not encrypted with a password"));
        }
        let identity = age::scrypt::Identity::new(secret(password));
        match decryptor.decrypt(std::iter::once(&identity as &dyn age::Identity)) {
            Ok(reader) => Box::new(reader),
            Err(age::DecryptError::DecryptionFailed | age::DecryptError::NoMatchingKeys) => {
                return Err(ServerError::new(
                    "BACKUP_PASSWORD",
                    "the password is not right",
                ));
            }
            Err(e) => return Err(corrupt(&e.to_string())),
        }
    } else {
        Box::new(input)
    };
    read_tar(reader, work_dir)
}

/// The manifest of a bundle without a password, read from its first entry; none for one with a
/// password or one that is not readable. For listing: nothing else in the file is read.
pub fn peek(path: &Path) -> Option<Manifest> {
    if is_encrypted(path).ok()? {
        return None;
    }
    let mut tar = tar::Archive::new(BufReader::new(File::open(path).ok()?));
    let mut entry = tar.entries().ok()?.next()?.ok()?;
    if entry_name(&entry).ok()? != MANIFEST
        || entry.header().entry_type() != tar::EntryType::Regular
    {
        return None;
    }
    parse_manifest(&read_small(&mut entry, MANIFEST).ok()?).ok()
}

fn read_tar(reader: impl Read, work_dir: &Path) -> Result<Unpacked, ServerError> {
    let mut manifest: Option<Vec<u8>> = None;
    let mut dump: Option<TempFile> = None;
    let mut config: Option<Vec<u8>> = None;
    let mut tar = tar::Archive::new(reader);
    let entries = tar.entries().map_err(|e| corrupt(&e.to_string()))?;
    for entry in entries {
        let mut entry = entry.map_err(|e| corrupt(&e.to_string()))?;
        let name = entry_name(&entry)?;
        if entry.header().entry_type() != tar::EntryType::Regular {
            return Err(corrupt(&format!("{name} is not a plain file")));
        }
        let taken = match name.as_str() {
            MANIFEST => manifest.is_some(),
            DUMP => dump.is_some(),
            _ => config.is_some(),
        };
        if taken {
            return Err(corrupt(&format!("{name} appears twice")));
        }
        match name.as_str() {
            MANIFEST => manifest = Some(read_small(&mut entry, MANIFEST)?),
            CONFIG => config = Some(read_small(&mut entry, CONFIG)?),
            _ => {
                let (mut file, temp) = private_file(work_dir, "dump")
                    .map_err(|e| ServerError::io("make a file for the dump", e))?;
                io::copy(&mut entry, &mut file).map_err(|e| corrupt(&e.to_string()))?;
                file.sync_all()
                    .map_err(|e| ServerError::io("write the dump", e))?;
                dump = Some(temp);
            }
        }
    }
    let manifest = manifest.ok_or_else(|| corrupt("it has no manifest"))?;
    let dump = dump.ok_or_else(|| corrupt("it has no database dump"))?;
    let manifest = parse_manifest(&manifest)?;
    if manifest.with_config != config.is_some() {
        return Err(corrupt("its configuration does not match its manifest"));
    }
    Ok(Unpacked {
        manifest,
        dump,
        config,
    })
}

/// The entry's name when it is one of the three a bundle holds: one plain component, nothing else.
fn entry_name<R: Read>(entry: &tar::Entry<R>) -> Result<String, ServerError> {
    let path = entry.path().map_err(|e| corrupt(&e.to_string()))?;
    let mut components = path.components();
    let name = match (components.next(), components.next()) {
        (Some(Component::Normal(name)), None) => name.to_str().unwrap_or_default().to_owned(),
        _ => String::new(),
    };
    if [MANIFEST, DUMP, CONFIG].contains(&name.as_str()) {
        Ok(name)
    } else {
        Err(corrupt(&format!(
            "it holds an unexpected entry {}",
            path.display()
        )))
    }
}

fn read_small(entry: &mut impl Read, name: &str) -> Result<Vec<u8>, ServerError> {
    let mut bytes = Vec::new();
    entry
        .take(SMALL_MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| corrupt(&e.to_string()))?;
    if bytes.len() as u64 > SMALL_MAX {
        return Err(corrupt(&format!("{name} is too large")));
    }
    Ok(bytes)
}

fn parse_manifest(bytes: &[u8]) -> Result<Manifest, ServerError> {
    #[derive(Deserialize)]
    struct Format {
        format: u32,
    }
    let format = serde_json::from_slice::<Format>(bytes)
        .map_err(|_| corrupt("its manifest is not readable"))?
        .format;
    if format > FORMAT {
        return Err(ServerError::new(
            "BACKUP_FORMAT",
            &format!("this backup was made by a newer app (format {format}); update the app first"),
        ));
    }
    serde_json::from_slice(bytes).map_err(|_| corrupt("its manifest is not readable"))
}

fn corrupt(why: &str) -> ServerError {
    ServerError::new(
        "BACKUP_CORRUPT",
        &format!("this file is not a readable backup: {why}"),
    )
}

fn secret(password: &str) -> SecretString {
    SecretString::from(password.to_owned())
}

/// Whether a file starting with `start` looks like a bundle: encrypted, or a tar.
pub fn starts_like_bundle(start: &[u8]) -> bool {
    start.starts_with(AGE_MAGIC) || start.get(257..262) == Some(b"ustar".as_slice())
}

/// What `private_file` names its files: `.gfbackup.<8 hex>.partial` or `.dump.<8 hex>.partial`.
fn is_partial(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(".gfbackup.")
        .or_else(|| name.strip_prefix(".dump."))
    else {
        return false;
    };
    rest.strip_suffix(".partial")
        .is_some_and(|hex| hex.len() == 8 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Deletes the half-written files a run that ended left in `dir`: all of them, or with `older_than`
/// only those not changed for that long (another computer may be writing to a shared folder).
pub fn sweep_partials(dir: &Path, older_than: Option<std::time::Duration>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_str().is_some_and(is_partial) {
            continue;
        }
        let old = older_than.is_none_or(|age| {
            entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|e| e >= age)
        });
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// A new file only this user can read, named `.<what>.<random>.partial` in `dir`.
pub(crate) fn private_file(dir: &Path, what: &str) -> io::Result<(File, TempFile)> {
    let mut random = [0u8; 4];
    getrandom::fill(&mut random).map_err(|e| io::Error::other(e.to_string()))?;
    let name = format!(
        ".{what}.{}.partial",
        random
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    let path = dir.join(name);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(&path)?;
    Ok((file, TempFile(path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> Manifest {
        Manifest {
            format: FORMAT,
            kind: Kind::Manual,
            created_at: "2026-12-10T03:00:00Z".into(),
            server_version: "1.4.0".into(),
            app_version: "0.9.0".into(),
            with_config: false,
        }
    }

    fn dump(dir: &Path) -> PathBuf {
        let path = dir.join("hub-2026-12-10T03-00-00-000Z.dump");
        std::fs::write(&path, b"PGDMP fake dump bytes").unwrap();
        path
    }

    fn work(dir: &Path) -> PathBuf {
        let work = dir.join("work");
        std::fs::create_dir_all(&work).unwrap();
        work
    }

    #[test]
    fn round_trip_without_a_password() {
        let dir = super::super::test_dir("bundle-plain");
        let out = dir.join("b.gfbackup");
        pack(&out, &dump(&dir), &manifest(), None, None).unwrap();
        assert!(!is_encrypted(&out).unwrap());
        assert_eq!(peek(&out), Some(manifest()));
        let work = work(&dir);
        let got = unpack(&out, None, &work).unwrap();
        assert_eq!(got.manifest, manifest());
        assert!(got.config.is_none());
        assert_eq!(
            std::fs::read(got.dump.path()).unwrap(),
            b"PGDMP fake dump bytes"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(got.dump.path())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
            assert_eq!(
                std::fs::metadata(&out).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let path = got.dump.path().to_owned();
        drop(got);
        assert!(!path.exists(), "the dump is deleted with the result");
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            3,
            "no partial file left beside the bundle"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_password_hides_everything_and_must_be_right() {
        let dir = super::super::test_dir("bundle-age");
        let out = dir.join("b.gfbackup");
        let config = br#"{"hub_kek":"k"}"#;
        pack(
            &out,
            &dump(&dir),
            &manifest(),
            Some(config),
            Some("correct horse"),
        )
        .unwrap();
        assert!(is_encrypted(&out).unwrap());
        assert_eq!(peek(&out), None, "a password hides the manifest too");
        let bytes = std::fs::read(&out).unwrap();
        assert!(
            !bytes.windows(5).any(|w| w == b"PGDMP"),
            "the dump is not readable in the file"
        );
        let work = work(&dir);
        let needed = unpack(&out, None, &work).unwrap_err();
        assert_eq!(needed.code, "BACKUP_PASSWORD_NEEDED");
        let wrong = unpack(&out, Some("wrong horse"), &work).unwrap_err();
        assert_eq!(wrong.code, "BACKUP_PASSWORD");
        let got = unpack(&out, Some("correct horse"), &work).unwrap();
        assert!(got.manifest.with_config);
        assert_eq!(got.config.as_deref(), Some(&config[..]));
        assert_eq!(
            std::fs::read(got.dump.path()).unwrap(),
            b"PGDMP fake dump bytes"
        );
        drop(got);
        assert_eq!(
            std::fs::read_dir(&work).unwrap().count(),
            0,
            "nothing left in the work folder"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_file_is_corrupt_not_a_wrong_password() {
        let dir = super::super::test_dir("bundle-damaged");
        let out = dir.join("b.gfbackup");
        pack(&out, &dump(&dir), &manifest(), None, Some("pw")).unwrap();
        let mut bytes = std::fs::read(&out).unwrap();
        let last = bytes.len() - 20;
        bytes[last] ^= 0xff;
        std::fs::write(&out, &bytes).unwrap();
        let work = work(&dir);
        assert_eq!(
            unpack(&out, Some("pw"), &work).unwrap_err().code,
            "BACKUP_CORRUPT"
        );
        assert_eq!(
            std::fs::read_dir(&work).unwrap().count(),
            0,
            "a failed unpack leaves no dump"
        );

        std::fs::write(&out, b"not a backup at all").unwrap();
        assert_eq!(
            unpack(&out, None, &work).unwrap_err().code,
            "BACKUP_CORRUPT"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A tar built by hand, for entries `pack` would never write.
    fn raw_tar(entries: &[(&str, tar::EntryType, &[u8])]) -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        for (name, kind, data) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(*kind);
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            // `set_path` refuses `..`, so write the name bytes the way a hostile tool would.
            let bytes = &mut header.as_old_mut().name;
            bytes[..name.len()].copy_from_slice(name.as_bytes());
            header.set_cksum();
            tar.append(&header, *data).unwrap();
        }
        tar.into_inner().unwrap()
    }

    fn manifest_json(format: u32) -> Vec<u8> {
        let mut value = serde_json::to_value(manifest()).unwrap();
        value["format"] = format.into();
        serde_json::to_vec(&value).unwrap()
    }

    #[test]
    fn refuses_entries_outside_the_three_names() {
        let dir = super::super::test_dir("bundle-hostile");
        let work = work(&dir);
        let out = dir.join("b.gfbackup");
        let m = manifest_json(FORMAT);
        let regular = tar::EntryType::Regular;
        let cases: Vec<Vec<(&str, tar::EntryType, &[u8])>> = vec![
            vec![(MANIFEST, regular, &m), ("../hub.dump", regular, b"x")],
            vec![(MANIFEST, regular, &m), ("/etc/hub.dump", regular, b"x")],
            vec![(MANIFEST, regular, &m), ("sub/hub.dump", regular, b"x")],
            vec![(MANIFEST, regular, &m), ("evil.sh", regular, b"x")],
            vec![
                (MANIFEST, regular, &m),
                (DUMP, tar::EntryType::Symlink, b""),
            ],
            vec![
                (MANIFEST, regular, &m),
                (DUMP, regular, b"x"),
                (DUMP, regular, b"y"),
            ],
            vec![(MANIFEST, regular, &m)],
            vec![(DUMP, regular, b"x")],
            vec![
                (MANIFEST, regular, &m),
                (DUMP, regular, b"x"),
                (CONFIG, regular, b"{}"),
            ],
        ];
        for entries in cases {
            std::fs::write(&out, raw_tar(&entries)).unwrap();
            let err = unpack(&out, None, &work).unwrap_err();
            assert_eq!(err.code, "BACKUP_CORRUPT", "{entries:?}");
            assert_eq!(std::fs::read_dir(&work).unwrap().count(), 0, "{entries:?}");
        }
        assert!(!dir.parent().unwrap().join("hub.dump").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_newer_format_asks_for_a_newer_app() {
        let dir = super::super::test_dir("bundle-format");
        let work = work(&dir);
        let out = dir.join("b.gfbackup");
        let m = manifest_json(FORMAT + 1);
        let entries: [(&str, tar::EntryType, &[u8]); 2] = [
            (MANIFEST, tar::EntryType::Regular, &m),
            (DUMP, tar::EntryType::Regular, b"x"),
        ];
        std::fs::write(&out, raw_tar(&entries)).unwrap();
        assert_eq!(unpack(&out, None, &work).unwrap_err().code, "BACKUP_FORMAT");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_old_partial_files_of_this_app_are_swept() {
        let dir = super::super::test_dir("bundle-sweep");
        std::fs::create_dir_all(&dir).unwrap();
        let ours = [".gfbackup.0a1b2c3d.partial", ".dump.deadbeef.partial"];
        let theirs = [
            "hub-2026-12-09T10-11-12-345Z.dump.partial",
            ".gfbackup.xyz.partial",
            "notes.partial",
        ];
        for name in ours.iter().chain(theirs.iter()) {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        sweep_partials(&dir, Some(std::time::Duration::from_secs(3600)));
        for name in ours.iter().chain(theirs.iter()) {
            assert!(dir.join(name).exists(), "{name} is too new to sweep");
        }
        sweep_partials(&dir, None);
        for name in ours {
            assert!(!dir.join(name).exists());
        }
        for name in theirs {
            assert!(dir.join(name).exists());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
