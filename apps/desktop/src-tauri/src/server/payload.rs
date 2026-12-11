//! The server payload: Node, the hub, the web app and Postgres, published as one signed archive per
//! platform. The release's `index.json` is signed with the agent's release key; the archive is checked
//! against the size and SHA-256 the index lists before a byte of it is unpacked.
use super::{Paths, ServerError};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The oldest server version this build of the app runs: the hub's version when the app was built.
pub const SERVER_VERSION: &str = env!("GOMFEED_SERVER_VERSION");
/// This app's version, checked against a release's `minAppVersion`.
pub const APP_VERSION: &str = env!("GOMFEED_APP_VERSION");
/// Keys the release index may be signed with, the same file the agent pins.
const PUBLIC_KEYS: &str = include_str!("../../../../agent/release/manifest-public-keys.txt");
/// The static release host. It mirrors each published GitHub Release under the same paths
/// (`download/<tag>/<file>`), so nothing here depends on GitHub being reachable.
const DEFAULT_RELEASES: &str = "https://releases.gomfeed.com";
/// The published server releases, tagged `server-v<version>`, as a static file shaped like GitHub's
/// release list.
const DEFAULT_RELEASES_API: &str = "https://releases.gomfeed.com/server-releases.json";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Index {
    pub schema: u32,
    pub version: String,
    /// Part of the signed format; nothing reads it yet.
    #[serde(rename = "publishedAt")]
    #[allow(dead_code)]
    pub published_at: String,
    pub platforms: BTreeMap<String, Entry>,
    /// The oldest app that can run this server; older apps must be updated first.
    #[serde(default, rename = "minAppVersion")]
    pub min_app_version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub archive: String,
    pub sha256: String,
    pub size: u64,
}

/// The release platform of this build, as the index names it.
pub fn platform() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "darwin-arm64"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "darwin-x64"
    } else if cfg!(all(windows, target_arch = "x86_64")) {
        "win32-x64"
    } else {
        "unsupported"
    }
}

/// The 32-byte keys in a keys file: one 64-hex line each, `#` comments and blank lines ignored.
pub fn parse_keys(text: &str) -> Vec<[u8; 32]> {
    text.lines()
        .filter_map(|line| {
            let hex = line.split('#').next()?.trim();
            let bytes = from_hex(hex)?;
            bytes.try_into().ok()
        })
        .collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if text.is_empty() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Orders two versions `x.y.z[-pre]`: by the numbers, then a pre-release before its release. None when
/// either is not such a version.
pub fn compare(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    fn parse(v: &str) -> Option<(Vec<u64>, Option<&str>)> {
        let (core, pre) = match v.split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (v, None),
        };
        let nums = core
            .split('.')
            .map(|n| n.parse().ok())
            .collect::<Option<Vec<u64>>>()?;
        (nums.len() == 3).then_some((nums, pre))
    }
    let (an, ap) = parse(a)?;
    let (bn, bp) = parse(b)?;
    Some(an.cmp(&bn).then_with(|| match (ap, bp) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(x), Some(y)) => compare_pre(x, y),
    }))
}

/// Orders two pre-release tags as semver does: part by part on the dots, numbers by value and before
/// words, and a tag that runs out first before a longer one (`beta.2` < `beta.10` < `beta.10.1`).
fn compare_pre(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let mut a = a.split('.');
    let mut b = b.split('.');
    loop {
        let order = match (a.next(), b.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => Ordering::Less,
            (Some(_), None) => Ordering::Greater,
            (Some(x), Some(y)) => match (x.parse::<u64>(), y.parse::<u64>()) {
                (Ok(x), Ok(y)) => x.cmp(&y),
                (Ok(_), Err(_)) => Ordering::Less,
                (Err(_), Ok(_)) => Ordering::Greater,
                (Err(_), Err(_)) => x.cmp(y),
            },
        };
        if order != Ordering::Equal {
            return order;
        }
    }
}

/// Whether `a` is a newer version than `b`.
pub fn newer(a: &str, b: &str) -> bool {
    compare(a, b) == Some(std::cmp::Ordering::Greater)
}

/// Refuses a release that needs a newer app than this one.
pub fn check_app(index: &Index, app: &str) -> Result<(), ServerError> {
    match &index.min_app_version {
        Some(min) if compare(app, min).is_none_or(|o| o.is_lt()) => Err(bad(
            "APP_TOO_OLD",
            &format!(
                "server {} needs app {min} or later; this app is {app}",
                index.version
            ),
        )),
        _ => Ok(()),
    }
}

/// A version used as a folder name: digits, letters, dots and dashes only.
pub fn safe_version(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 64
        && v.chars().next().is_some_and(|c| c.is_ascii_digit())
        && v.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !v.contains("..")
}

fn bad(code: &str, message: &str) -> ServerError {
    ServerError::new(code, message)
}

/// Checks the index signature against `keys`, then its shape.
pub fn verify_index(bytes: &[u8], sig: &[u8], keys: &[[u8; 32]]) -> Result<Index, ServerError> {
    let sig = Signature::from_slice(sig).map_err(|_| {
        bad(
            "BAD_SIGNATURE",
            "index.json.sig is not an ed25519 signature",
        )
    })?;
    let signed = keys.iter().any(|key| {
        VerifyingKey::from_bytes(key).is_ok_and(|k| k.verify_strict(bytes, &sig).is_ok())
    });
    if !signed {
        return Err(bad(
            "BAD_SIGNATURE",
            "index.json is not signed by a key this app trusts",
        ));
    }
    let index: Index =
        serde_json::from_slice(bytes).map_err(|e| bad("BAD_INDEX", &format!("index.json: {e}")))?;
    if index.schema != 1 || !safe_version(&index.version) {
        return Err(bad(
            "BAD_INDEX",
            "index.json has an unknown schema or version",
        ));
    }
    Ok(index)
}

/// The archive entry for this platform, its name checked against the one the release must use.
pub fn entry_for<'a>(index: &'a Index, platform: &str) -> Result<&'a Entry, ServerError> {
    let entry = index.platforms.get(platform).ok_or_else(|| {
        bad(
            "NO_PAYLOAD",
            &format!("release {} has no server for {platform}", index.version),
        )
    })?;
    let expected = format!("{v}/server-{v}-{platform}.tar.zst", v = index.version);
    if entry.archive != expected || entry.sha256.len() != 64 || from_hex(&entry.sha256).is_none() {
        return Err(bad(
            "BAD_INDEX",
            &format!("index.json lists {} for {platform}", entry.archive),
        ));
    }
    Ok(entry)
}

/// Where the release of `version` is published; `GOMFEED_DOWNLOAD_URL` replaces the releases page, as
/// for the agent's installers.
pub fn release_url(version: &str) -> String {
    format!("{}/download/server-v{version}", releases_base())
}

/// The releases page with no `/` at the end: `GOMFEED_DOWNLOAD_URL` when set, so a local host can
/// stand in for it.
pub fn releases_base() -> String {
    releases_base_from(std::env::var("GOMFEED_DOWNLOAD_URL").ok().as_deref())
}

pub fn releases_base_from(set: Option<&str>) -> String {
    let base = set
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(DEFAULT_RELEASES);
    base.trim_end_matches('/').to_string()
}

/// Which server releases the app moves to: only finished ones, or test releases too.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Channel {
    #[default]
    Stable,
    /// Pre-releases `server-v<x.y.z>-beta.<n>` as well as finished releases.
    Beta,
}

/// A server release as the release list describes it. Its notes are not signed: shown as plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Published {
    pub version: String,
    pub notes: String,
    /// When it was published (RFC 3339).
    pub published_at: Option<String>,
}

/// The longest release notes kept, in characters.
const NOTES_MAX: usize = 20_000;

/// One entry of the release list.
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
}

/// The newest server release published on `channel`, from the release list;
/// `GOMFEED_RELEASES_API` replaces the list's address.
pub fn latest(channel: Channel) -> Result<Option<Published>, ServerError> {
    let url = std::env::var("GOMFEED_RELEASES_API")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_RELEASES_API.to_string());
    let failed = |e: &dyn std::fmt::Display| {
        bad(
            "DOWNLOAD",
            &format!("the release list at {}: {e}", host_of(&url)),
        )
    };
    let mut bytes = Vec::new();
    agent()
        .get(&url)
        .call()
        .map_err(|e| failed(&e))?
        .into_reader()
        .take(8 << 20)
        .read_to_end(&mut bytes)
        .map_err(|e| failed(&e))?;
    let releases: Vec<Release> = serde_json::from_slice(&bytes).map_err(|e| failed(&e))?;
    Ok(newest_release(&releases, channel))
}

/// The host part of `url`, to name where a download failed.
fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

/// The newest server release of `releases` on `channel`: never a draft, a pre-release only on the
/// test channel.
fn newest_release(releases: &[Release], channel: Channel) -> Option<Published> {
    let usable = releases
        .iter()
        .filter(|r| !r.draft && (channel == Channel::Beta || !r.prerelease));
    let version = newest_server(usable.clone().map(|r| r.tag_name.as_str()))?;
    let release = usable
        .into_iter()
        .find(|r| r.tag_name == format!("server-v{version}"))?;
    let notes = release.body.as_deref().unwrap_or_default().trim();
    Some(Published {
        notes: notes.chars().take(NOTES_MAX).collect(),
        published_at: release.published_at.clone().filter(|t| !t.is_empty()),
        version,
    })
}

/// The highest version among `server-v<version>` tags.
fn newest_server<'a>(tags: impl Iterator<Item = &'a str>) -> Option<String> {
    tags.filter_map(|t| t.strip_prefix("server-v"))
        .filter(|v| safe_version(v) && compare(v, v).is_some())
        .fold(None, |best: Option<&str>, v| match best {
            Some(b) if !newer(v, b) => Some(b),
            _ => Some(v),
        })
        .map(str::to_string)
}

/// The version in use, if its payload is installed.
pub fn current_version(paths: &Paths) -> Option<String> {
    let version = std::fs::read_to_string(paths.current()).ok()?;
    let version = version.trim();
    (safe_version(version) && installed(&paths.payload(version), version))
        .then(|| version.to_string())
}

/// The versions whose payloads are unpacked in the data folder, the one in use included.
pub fn installed_versions(paths: &Paths) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(paths.payloads()) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|v| safe_version(v) && installed(&paths.payload(v), v))
        .collect()
}

/// The payload folder of the version in use, if one is installed.
pub fn current(paths: &Paths) -> Option<PathBuf> {
    current_version(paths).map(|v| paths.payload(&v))
}

/// Whether `dir` holds an unpacked payload of `version`.
fn installed(dir: &Path, version: &str) -> bool {
    std::fs::read_to_string(dir.join("VERSION")).is_ok_and(|v| v.trim() == version)
}

/// Makes `version` the payload in use: a temporary pointer renamed over the old one.
pub fn set_current(paths: &Paths, version: &str) -> Result<(), ServerError> {
    super::secrets::write_private(&paths.current(), format!("{version}\n").as_bytes())
        .map_err(|e| ServerError::io("switch the server version", e))
}

/// Progress of a download: bytes so far, bytes in all.
pub type Progress<'a> = &'a dyn Fn(u64, u64);

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build()
}

/// Makes sure the payload of `version` is installed and in use, downloading it when it is not.
pub fn ensure(paths: &Paths, version: &str, progress: Progress) -> Result<PathBuf, ServerError> {
    let dir = fetch(paths, version, progress)?;
    set_current(paths, version)?;
    Ok(dir)
}

/// The signed index of the release of `version` at `base`, checked: signed by a pinned key, naming
/// `version`, and meant for this app or an older one.
fn signed_index(agent: &ureq::Agent, base: &str, version: &str) -> Result<Index, ServerError> {
    let fetch = |name: &str| -> Result<Vec<u8>, ServerError> {
        let mut bytes = Vec::new();
        agent
            .get(&format!("{base}/{name}"))
            .call()
            .map_err(|e| bad("DOWNLOAD", &format!("{name}: {e}")))?
            .into_reader()
            .take(1 << 20)
            .read_to_end(&mut bytes)
            .map_err(|e| bad("DOWNLOAD", &format!("{name}: {e}")))?;
        Ok(bytes)
    };
    let index_bytes = fetch("index.json")?;
    let sig = fetch("index.json.sig")?;
    let index = verify_index(&index_bytes, &sig, &parse_keys(PUBLIC_KEYS))?;
    if index.version != version {
        return Err(bad(
            "BAD_INDEX",
            &format!("the release of {version} lists version {}", index.version),
        ));
    }
    check_app(&index, APP_VERSION)?;
    Ok(index)
}

/// The size of the archive this computer would download for `version`, from the release's signed
/// index. Refuses a release that needs a newer app, as a download would.
pub fn release_size(version: &str) -> Result<u64, ServerError> {
    let index = signed_index(&agent(), &release_url(version), version)?;
    Ok(entry_for(&index, platform())?.size)
}

/// Installs the payload of `version` beside the others, downloading it when it is not there yet,
/// without making it the one in use. A release that needs a newer app is refused before the download.
pub fn fetch(paths: &Paths, version: &str, progress: Progress) -> Result<PathBuf, ServerError> {
    let dir = paths.payload(version);
    if installed(&dir, version) {
        return Ok(dir);
    }
    let base = release_url(version);
    let agent = agent();
    let index = signed_index(&agent, &base, version)?;
    let entry = entry_for(&index, platform())?.clone();
    // Release assets are flat: the archive is published under its file name alone.
    let name = entry.archive.rsplit('/').next().unwrap_or_default();
    let archive = paths.downloads().join(name);
    if !matches(&archive, &entry) {
        download(
            &agent,
            &format!("{base}/{name}"),
            &archive,
            &entry,
            progress,
        )?;
    }
    let installed = install_archive(paths, &index, &archive);
    // A good install no longer needs the archive; one that does not unpack must not be tried again.
    if installed.as_ref().is_ok() || installed.as_ref().is_err_and(|e| e.code == "BAD_ARCHIVE") {
        let _ = std::fs::remove_file(&archive);
    }
    installed
}

/// Installs the payload from a release folder on disk (`index.json`, `index.json.sig` and the archive,
/// as a release publishes them), checked against `keys` exactly as a download is, without making it the
/// one in use. Returns its version and folder.
pub fn install_release_dir(
    paths: &Paths,
    dir: &Path,
    keys: &[[u8; 32]],
) -> Result<(String, PathBuf), ServerError> {
    let read = |name: &str| {
        std::fs::read(dir.join(name)).map_err(|e| ServerError::io(&format!("read {name}"), e))
    };
    let index = verify_index(&read("index.json")?, &read("index.json.sig")?, keys)?;
    check_app(&index, APP_VERSION)?;
    let entry = entry_for(&index, platform())?;
    let installed_dir = paths.payload(&index.version);
    if installed(&installed_dir, &index.version) {
        return Ok((index.version.clone(), installed_dir));
    }
    // As the release workflow lays it out (`<version>/<archive>`), or flat as a GitHub Release holds it.
    let nested = dir.join(&entry.archive);
    let archive = if nested.is_file() {
        nested
    } else {
        dir.join(entry.archive.rsplit('/').next().unwrap_or_default())
    };
    let installed_dir = install_archive(paths, &index, &archive)?;
    Ok((index.version.clone(), installed_dir))
}

/// The keys a release must be signed with: the ones pinned in this build.
pub fn pinned_keys() -> Vec<[u8; 32]> {
    parse_keys(PUBLIC_KEYS)
}

/// Whether `file` already is the archive `entry` lists (a download that finished before a restart).
fn matches(file: &Path, entry: &Entry) -> bool {
    std::fs::metadata(file).is_ok_and(|m| m.len() == entry.size)
        && sha256_file(file).is_ok_and(|h| h == entry.sha256)
}

/// Downloads `url` to `dest`. A `.part` left by a download that broke off (the network dropped, the
/// app was closed) is continued with a range request; a server that answers with the whole file
/// starts it over.
fn download(
    agent: &ureq::Agent,
    url: &str,
    dest: &Path,
    entry: &Entry,
    progress: Progress,
) -> Result<(), ServerError> {
    let part = dest.with_extension("part");
    let fail = |e: String| bad("DOWNLOAD", &format!("{url}: {e}"));
    let kept = std::fs::metadata(&part)
        .map(|m| m.len())
        .unwrap_or(0)
        .min(entry.size.saturating_sub(1));
    let mut request = agent.get(url);
    if kept > 0 {
        request = request.set("Range", &format!("bytes={kept}-"));
    }
    let response = request.call().map_err(|e| fail(e.to_string()))?;
    let resumed = kept > 0
        && response.status() == 206
        && response
            .header("Content-Range")
            .is_some_and(|r| r.starts_with(&format!("bytes {kept}-")));
    let mut hasher = Sha256::new();
    let mut out = if resumed {
        let mut old = File::open(&part).map_err(|e| ServerError::io("read the download", e))?;
        std::io::copy(&mut (&mut old).take(kept), &mut hasher)
            .map_err(|e| ServerError::io("read the download", e))?;
        let out = OpenOptions::new()
            .write(true)
            .open(&part)
            .map_err(|e| ServerError::io("continue the download", e))?;
        out.set_len(kept)
            .map_err(|e| ServerError::io("continue the download", e))?;
        out
    } else {
        File::create(&part).map_err(|e| ServerError::io("create the download", e))?
    };
    let mut got = if resumed { kept } else { 0 };
    out.seek(SeekFrom::Start(got))
        .map_err(|e| ServerError::io("continue the download", e))?;
    // Never more than the signed size: a longer answer is cut, then fails the size check.
    let mut reader = response.into_reader().take(entry.size - got + 1);
    let mut buf = vec![0u8; 1 << 16];
    progress(got, entry.size);
    loop {
        let n = reader.read(&mut buf).map_err(|e| fail(e.to_string()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])
            .map_err(|e| ServerError::io("write the download", e))?;
        got += n as u64;
        progress(got, entry.size);
    }
    out.sync_all()
        .map_err(|e| ServerError::io("write the download", e))?;
    drop(out);
    if got != entry.size || to_hex(&hasher.finalize()) != entry.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err(bad(
            "BAD_ARCHIVE",
            "the downloaded server does not match the signed index",
        ));
    }
    std::fs::rename(&part, dest).map_err(|e| ServerError::io("keep the download", e))
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = BufReader::new(File::open(path)?);
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)?;
    Ok(to_hex(&hasher.finalize()))
}

/// Checks `archive` against the index entry for this platform and unpacks it beside the other payloads.
/// `index` must come from `verify_index`.
pub fn install_archive(
    paths: &Paths,
    index: &Index,
    archive: &Path,
) -> Result<PathBuf, ServerError> {
    let entry = entry_for(index, platform())?;
    if !matches(archive, entry) {
        return Err(bad(
            "BAD_ARCHIVE",
            &format!(
                "{} does not match its size and sha256 in index.json",
                archive.display()
            ),
        ));
    }
    let dir = paths.payload(&index.version);
    let staging = paths.payloads().join(format!("{}.part", index.version));
    if staging.exists() {
        std::fs::remove_dir_all(&staging)
            .map_err(|e| ServerError::io("clear an unfinished unpack", e))?;
    }
    unpack(archive, &staging)?;
    if !installed(&staging, &index.version) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(bad(
            "BAD_ARCHIVE",
            "the unpacked server names another version",
        ));
    }
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| ServerError::io("replace the payload", e))?;
    }
    std::fs::rename(&staging, &dir).map_err(|e| ServerError::io("move the payload", e))?;
    Ok(dir)
}

/// A relative POSIX path an archive may hold: printable ASCII, no `\` or `:`, no empty, `.` or `..`
/// segment, none ending in a dot or space (Windows drops those). The publisher applies the same rule.
pub fn safe_relative_path(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 1024
        && p.bytes().all(|b| (0x20..=0x7e).contains(&b))
        && !p.contains(['\\', ':'])
        && p.split('/')
            .all(|s| !s.is_empty() && s != "." && s != ".." && !s.ends_with(['.', ' ']))
}

/// Unpacks a zstd tar into `out`, which must not exist. Only regular files are accepted.
pub fn unpack(archive: &Path, out: &Path) -> Result<usize, ServerError> {
    let refuse = |m: String| bad("BAD_ARCHIVE", &m);
    let file = File::open(archive).map_err(|e| ServerError::io("open the archive", e))?;
    let decoder = ruzstd::decoding::StreamingDecoder::new(BufReader::new(file))
        .map_err(|e| refuse(format!("not a zstd archive: {e}")))?;
    std::fs::create_dir_all(out.parent().unwrap_or(out))
        .map_err(|e| ServerError::io("create the payload folder", e))?;
    std::fs::create_dir(out).map_err(|e| ServerError::io("create the payload folder", e))?;
    let mut tar = tar::Archive::new(decoder);
    let mut files = 0;
    for entry in tar.entries().map_err(|e| refuse(e.to_string()))? {
        let mut entry = entry.map_err(|e| refuse(e.to_string()))?;
        let kind = entry.header().entry_type();
        if !kind.is_file() {
            return Err(refuse(format!(
                "tar entry of type {:?} refused: only regular files are unpacked",
                kind.as_byte() as char
            )));
        }
        let rel = String::from_utf8(entry.path_bytes().into_owned())
            .ok()
            .filter(|p| safe_relative_path(p))
            .ok_or_else(|| refuse("unsafe path in the archive".into()))?;
        let target = rel.split('/').fold(out.to_path_buf(), |p, s| p.join(s));
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| ServerError::io("unpack", e))?;
        }
        let executable = entry.header().mode().is_ok_and(|m| m & 0o111 != 0);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(if executable { 0o755 } else { 0o644 });
        }
        #[cfg(not(unix))]
        let _ = executable;
        let mut dest = options
            .open(&target)
            .map_err(|e| ServerError::io(&format!("unpack {rel}"), e))?;
        std::io::copy(&mut entry, &mut dest)
            .map_err(|e| ServerError::io(&format!("unpack {rel}"), e))?;
        files += 1;
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn index_json(version: &str, sha: &str, size: u64) -> Vec<u8> {
        format!(
            r#"{{"platforms":{{"{p}":{{"archive":"{version}/server-{version}-{p}.tar.zst","sha256":"{sha}","size":{size}}}}},"publishedAt":"2026-12-09T00:00:00.000Z","schema":1,"version":"{version}"}}"#,
            p = platform()
        )
        .into_bytes()
    }

    #[test]
    fn reads_the_pinned_keys_file() {
        let keys = parse_keys(PUBLIC_KEYS);
        assert!(!keys.is_empty());
        let text =
            "# c\n\n00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff # note\nzz\n";
        assert_eq!(parse_keys(text).len(), 1);
    }

    #[test]
    fn the_index_must_carry_a_trusted_signature() {
        let bytes = index_json("1.2.3", &"a".repeat(64), 10);
        let sig = key().sign(&bytes).to_bytes();
        let trusted = [key().verifying_key().to_bytes()];
        let index = verify_index(&bytes, &sig, &trusted).unwrap();
        assert_eq!(index.version, "1.2.3");
        assert_eq!(entry_for(&index, platform()).unwrap().size, 10);

        let other = [SigningKey::from_bytes(&[8u8; 32])
            .verifying_key()
            .to_bytes()];
        assert_eq!(
            verify_index(&bytes, &sig, &other).unwrap_err().code,
            "BAD_SIGNATURE"
        );
        let mut tampered = bytes.clone();
        tampered[20] ^= 1;
        assert_eq!(
            verify_index(&tampered, &sig, &trusted).unwrap_err().code,
            "BAD_SIGNATURE"
        );
        assert_eq!(
            verify_index(&bytes, &sig[..10], &trusted).unwrap_err().code,
            "BAD_SIGNATURE"
        );
    }

    #[test]
    fn an_entry_must_name_this_platforms_archive() {
        let text = String::from_utf8(index_json("1.2.3", &"a".repeat(64), 10))
            .unwrap()
            .replace("1.2.3/server", "../server");
        let sig = key().sign(text.as_bytes()).to_bytes();
        let index =
            verify_index(text.as_bytes(), &sig, &[key().verifying_key().to_bytes()]).unwrap();
        assert_eq!(entry_for(&index, platform()).unwrap_err().code, "BAD_INDEX");
        assert_eq!(
            entry_for(&index, "plan9-mips").unwrap_err().code,
            "NO_PAYLOAD"
        );
    }

    #[test]
    fn versions_and_paths_are_checked() {
        assert!(safe_version("0.1.0") && safe_version("0.1.0-test"));
        assert!(!safe_version("../x") && !safe_version("") && !safe_version("v1"));
        assert!(safe_relative_path("hub/dist/main.js"));
        for p in [
            "",
            "/abs",
            "a/../b",
            "a//b",
            "a\\b",
            "c:x",
            "dot.",
            "sp ",
            "caf\u{e9}",
        ] {
            assert!(!safe_relative_path(p), "{p:?}");
        }
    }

    #[test]
    fn versions_are_ordered_by_number_then_release() {
        use std::cmp::Ordering::*;
        assert_eq!(compare("0.10.0", "0.9.9"), Some(Greater));
        assert_eq!(compare("1.2.3", "1.2.3"), Some(Equal));
        assert_eq!(compare("1.2.3-test", "1.2.3"), Some(Less));
        assert_eq!(compare("1.2", "1.2.0"), None);
        assert!(newer("0.2.0", "0.1.9") && !newer("0.1.0", "0.1.0"));
        assert_eq!(
            newest_server(
                [
                    "v9.9.9",
                    "server-v0.2.0",
                    "server-v0.10.0",
                    "server-vX",
                    "server-v0.3.0-rc"
                ]
                .into_iter()
            )
            .as_deref(),
            Some("0.10.0")
        );
        assert_eq!(newest_server(["v1.0.0"].into_iter()), None);
    }

    #[test]
    fn test_releases_order_between_finished_ones() {
        let ordered = [
            "1.4.2",
            "1.5.0-beta.1",
            "1.5.0-beta.2",
            "1.5.0-beta.10",
            "1.5.0-beta.10.1",
            "1.5.0-rc.1",
            "1.5.0",
        ];
        for pair in ordered.windows(2) {
            assert!(newer(pair[1], pair[0]), "{} after {}", pair[1], pair[0]);
            assert!(!newer(pair[0], pair[1]), "{} before {}", pair[0], pair[1]);
        }
        assert!(newer("1.5.0-beta", "1.5.0-1"), "numbers come before words");
    }

    fn release(tag: &str, prerelease: bool, body: &str) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease,
            body: Some(body.into()),
            published_at: Some("2026-12-01T08:00:00Z".into()),
        }
    }

    #[test]
    fn the_stable_channel_never_sees_a_test_release() {
        let mut draft = release("server-v9.0.0", false, "draft");
        draft.draft = true;
        let releases = [
            release("server-v1.4.2", false, "  - fixes\n"),
            release("server-v1.5.0-beta.1", true, "try this"),
            release("v2.0.0", false, "the agent"),
            draft,
        ];
        let stable = newest_release(&releases, Channel::Stable).unwrap();
        assert_eq!(stable.version, "1.4.2");
        assert_eq!(stable.notes, "- fixes");
        assert_eq!(stable.published_at.as_deref(), Some("2026-12-01T08:00:00Z"));
        let beta = newest_release(&releases, Channel::Beta).unwrap();
        assert_eq!(beta.version, "1.5.0-beta.1");
        assert_eq!(beta.notes, "try this");
        assert_eq!(newest_release(&releases[2..], Channel::Beta), None);
        let long = [release("server-v1.0.0", false, &"x".repeat(NOTES_MAX + 5))];
        let cut = newest_release(&long, Channel::Stable).unwrap();
        assert_eq!(cut.notes.chars().count(), NOTES_MAX);
    }

    #[test]
    fn reads_the_static_release_list() {
        let json = r#"[{"tag_name":"server-v0.2.0-beta.1","draft":false,"prerelease":true,"body":"try","published_at":"2026-12-12T08:00:00Z"},{"tag_name":"server-v0.1.0","draft":false,"prerelease":false,"body":"first","published_at":"2026-12-11T08:00:00Z"}]"#;
        let releases: Vec<Release> = serde_json::from_str(json).unwrap();
        assert_eq!(
            newest_release(&releases, Channel::Stable).unwrap().version,
            "0.1.0"
        );
        assert_eq!(
            newest_release(&releases, Channel::Beta).unwrap().version,
            "0.2.0-beta.1"
        );
    }

    #[test]
    fn names_the_host_a_download_failed_at() {
        assert_eq!(host_of(DEFAULT_RELEASES_API), "releases.gomfeed.com");
        assert_eq!(host_of("http://127.0.0.1:8080?x=1"), "127.0.0.1:8080");
        assert_eq!(host_of("file.json"), "file.json");
    }

    #[test]
    fn reads_the_release_list_as_github_sends_it() {
        let json = r#"[{"tag_name":"server-v1.2.0","draft":false,"prerelease":false,"body":null,"published_at":"2026-12-01T08:00:00Z","assets":[]}]"#;
        let releases: Vec<Release> = serde_json::from_str(json).unwrap();
        let found = newest_release(&releases, Channel::Stable).unwrap();
        assert_eq!(found.version, "1.2.0");
        assert_eq!(found.notes, "");
    }

    #[test]
    fn a_release_for_a_newer_app_is_refused() {
        let text = String::from_utf8(index_json("1.2.3", &"a".repeat(64), 10))
            .unwrap()
            .replace(r#""platforms""#, r#""minAppVersion":"0.5.0","platforms""#);
        let sig = key().sign(text.as_bytes()).to_bytes();
        let index =
            verify_index(text.as_bytes(), &sig, &[key().verifying_key().to_bytes()]).unwrap();
        assert_eq!(check_app(&index, "0.4.9").unwrap_err().code, "APP_TOO_OLD");
        assert!(check_app(&index, "0.5.0").is_ok());
        let plain = index_json("1.2.3", &"a".repeat(64), 10);
        let sig = key().sign(&plain).to_bytes();
        let index = verify_index(&plain, &sig, &[key().verifying_key().to_bytes()]).unwrap();
        assert!(check_app(&index, "0.0.1").is_ok());
    }

    #[test]
    fn release_url_follows_the_download_override() {
        assert!(release_url("1.2.3").ends_with("/download/server-v1.2.3"));
    }

    /// Serves `body` on a local port: the first answer stops after `cut` bytes (a dropped network), the
    /// next ones honour a range request. Returns the URL and the Range headers seen.
    fn flaky_server(
        body: Vec<u8>,
        cut: usize,
    ) -> (String, std::sync::mpsc::Receiver<Option<String>>) {
        use std::io::{BufRead, BufReader as Lines};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/a.tar.zst", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for (i, stream) in listener.incoming().take(2).enumerate() {
                let mut stream = stream.unwrap();
                let mut range = None;
                let mut lines = Lines::new(stream.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    lines.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = line.strip_prefix("Range: bytes=") {
                        range = Some(v.trim().trim_end_matches('-').to_string());
                    }
                }
                tx.send(range.clone()).unwrap();
                let from: usize = range.and_then(|r| r.parse().ok()).unwrap_or(0);
                let head = if from > 0 {
                    format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {from}-{}/{}\r\nConnection: close\r\n\r\n",
                        body.len() - from,
                        body.len() - 1,
                        body.len()
                    )
                } else {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                };
                stream.write_all(head.as_bytes()).unwrap();
                let end = if i == 0 { cut } else { body.len() };
                stream.write_all(&body[from..end]).unwrap();
            }
        });
        (url, rx)
    }

    #[test]
    fn a_broken_download_continues_where_it_stopped() {
        let tmp = super::super::test_dir("download");
        let body: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let entry = Entry {
            archive: "a.tar.zst".into(),
            sha256: to_hex(&Sha256::digest(&body)),
            size: body.len() as u64,
        };
        let (url, ranges) = flaky_server(body.clone(), 70_000);
        let agent = ureq::AgentBuilder::new()
            .timeout_read(Duration::from_secs(5))
            .build();
        let dest = tmp.join("a.tar.zst");
        let first = download(&agent, &url, &dest, &entry, &|_, _| {});
        assert_eq!(first.unwrap_err().code, "DOWNLOAD");
        assert!(!dest.exists());
        let seen = std::cell::Cell::new(0u64);
        download(&agent, &url, &dest, &entry, &|got, _| {
            if seen.get() == 0 {
                seen.set(got.max(1));
            }
        })
        .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        assert_eq!(ranges.recv().unwrap(), None);
        assert_eq!(ranges.recv().unwrap().as_deref(), Some("70000"));
        // The progress of the second try starts where the first one stopped.
        assert_eq!(seen.get(), 70_000);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    /// A zstd tar of the files `names` under `src`, built with the system's tar (None without zstd
    /// support). Files are listed one by one, so no folder entry goes in, as in a release archive.
    fn tar_zst(src: &Path, names: &[&str], out: &Path) -> Option<PathBuf> {
        let ok = std::process::Command::new("tar")
            .args(["--zstd", "-cf"])
            .arg(out)
            .arg("-C")
            .arg(src)
            .args(names)
            .status()
            .is_ok_and(|s| s.success());
        ok.then(|| out.to_path_buf())
    }

    fn archive(dir: &Path, files: &[(&str, &str)]) -> Option<PathBuf> {
        let src = dir.join("src");
        for (name, body) in files {
            let path = src.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, body).unwrap();
        }
        let names: Vec<&str> = files.iter().map(|(n, _)| *n).collect();
        tar_zst(&src, &names, &dir.join("a.tar.zst"))
    }

    #[test]
    fn installs_a_matching_archive_and_refuses_a_changed_one() {
        let tmp = super::super::test_dir("payload");
        let Some(archive) = archive(&tmp, &[("VERSION", "1.2.3\n"), ("hub/dist/main.js", "x")])
        else {
            eprintln!("skipped: no tar with zstd");
            return;
        };
        let paths = Paths::new(tmp.join("root"));
        paths.prepare().unwrap();
        let size = std::fs::metadata(&archive).unwrap().len();
        let sha = sha256_file(&archive).unwrap();
        let bytes = index_json("1.2.3", &sha, size);
        let sig = key().sign(&bytes).to_bytes();
        let index = verify_index(&bytes, &sig, &[key().verifying_key().to_bytes()]).unwrap();

        let dir = install_archive(&paths, &index, &archive).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("hub/dist/main.js")).unwrap(),
            "x"
        );
        // Installing does not switch: the caller does, once it is ready to.
        assert_eq!(current(&paths), None);
        set_current(&paths, "1.2.3").unwrap();
        assert_eq!(current(&paths), Some(dir.clone()));
        assert_eq!(current_version(&paths).as_deref(), Some("1.2.3"));
        // Installing again replaces the folder instead of failing on it.
        install_archive(&paths, &index, &archive).unwrap();

        let mut bytes = std::fs::read(&archive).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        std::fs::write(&archive, bytes).unwrap();
        assert_eq!(
            install_archive(&paths, &index, &archive).unwrap_err().code,
            "BAD_ARCHIVE"
        );
        assert_eq!(current(&paths), Some(dir));
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_archive_is_refused() {
        let tmp = super::super::test_dir("payload-link");
        let Some(_) = archive(&tmp, &[("VERSION", "1\n")]) else {
            return;
        };
        std::os::unix::fs::symlink("/etc/passwd", tmp.join("src/link")).unwrap();
        let out = tar_zst(
            &tmp.join("src"),
            &["VERSION", "link"],
            &tmp.join("b.tar.zst"),
        )
        .unwrap();
        let err = unpack(&out, &tmp.join("out")).unwrap_err();
        assert_eq!(err.code, "BAD_ARCHIVE");
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
