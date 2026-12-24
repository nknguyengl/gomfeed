//! The server's recent log lines for the window: the tails of the Postgres, hub, web and supervisor
//! logs, each line given a time and a level, merged oldest first, filtered, and with anything that
//! looks like a key masked before it leaves the app.
//!
//! Formats, by source:
//! - hub and web: pino JSON (`{"level":30,"time":1733800000000,"msg":"…"}`) or plain text;
//! - Postgres: `2026-12-10 11:10:00.123 +07 [123] LOG:  message` (the default `%m [%p] ` prefix);
//! - supervisor: `2026-12-10T04:10:00Z message`, stamped by [`super::log`].
//!
//! A line in a format not listed here is kept as is at level `info`, with the time of the line
//! before it, so a change in a service's output never hides its lines.
use super::Paths;
use super::integrations::Integrations;
use super::secrets::Secrets;
use regex::{NoExpand, Regex};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

/// Bytes read from the end of each source: a few thousand lines, enough for the window's view.
const TAIL_BYTES: u64 = 256 * 1024;
/// The most lines the window may ask for at once.
pub const MAX_LINES: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Postgres,
    Hub,
    Web,
    Supervisor,
    /// The background agent's own output, read by [`crate::agent_logs`].
    Agent,
    /// The launcher that starts and updates the agent, in the agent's error log.
    Launcher,
}

impl Source {
    /// The server's sources: the agent's are not part of the server's logs.
    pub const ALL: [Source; 4] = [
        Source::Postgres,
        Source::Hub,
        Source::Web,
        Source::Supervisor,
    ];
}

/// Ordered by severity, so a filter keeps a level and everything worse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    /// Milliseconds since the Unix epoch.
    pub at: i64,
    pub source: Source,
    pub level: Level,
    pub text: String,
}

/// The last `limit` lines of `sources` at `min` or worse, oldest first, masked.
pub fn read(paths: &Paths, sources: &[Source], min: Level, limit: usize) -> Vec<Line> {
    let mask = Mask::for_server(paths);
    let dir = paths.logs();
    let mut lines: Vec<Line> = Vec::new();
    for &source in sources {
        for file in files(&dir, source) {
            lines.extend(parse_file(&file, source));
        }
    }
    // Stable: lines of one file keep their order when they share a time.
    lines.sort_by_key(|l| l.at);
    lines.retain(|l| l.level >= min);
    let skip = lines.len().saturating_sub(limit.min(MAX_LINES));
    lines
        .into_iter()
        .skip(skip)
        .map(|mut l| {
            l.text = mask.apply(&l.text);
            l
        })
        .collect()
}

/// The ends of a log's files, oldest first, each with its last write in ms since the epoch: the lines
/// as written, nothing masked.
#[derive(Debug, Default)]
pub(crate) struct Tails {
    pub texts: Vec<(String, i64)>,
    /// A file is there but could not be read.
    pub unreadable: bool,
}

pub(crate) fn tails(dir: &Path, source: Source) -> Tails {
    tails_of(&files(dir, source))
}

pub(crate) fn tails_of(files: &[PathBuf]) -> Tails {
    let mut out = Tails::default();
    for file in files {
        match tail_text(file) {
            Some(text) => out.texts.push((text, modified_ms(file))),
            None => out.unreadable = true,
        }
    }
    out
}

/// A source's files, oldest first: the rolled-over file before the live one, or the two newest
/// daily Postgres files.
fn files(dir: &Path, source: Source) -> Vec<PathBuf> {
    let live = |name: &str| {
        let path = dir.join(name);
        vec![dir.join(format!("{name}.1")), path]
    };
    let mut out = match source {
        Source::Hub => live("hub.log"),
        Source::Web => live("web.log"),
        Source::Supervisor => live("supervisor.log"),
        Source::Postgres => postgres_files(dir),
        Source::Agent | Source::Launcher => Vec::new(),
    };
    out.retain(|p| p.is_file());
    out
}

/// `postgres-Mon.log` … `postgres-Sun.log`, the two most recently written, oldest first.
fn postgres_files(dir: &Path) -> Vec<PathBuf> {
    const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    let mut found: Vec<(SystemTime, PathBuf)> = DAYS
        .iter()
        .map(|d| dir.join(format!("postgres-{d}.log")))
        .filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p)))
        .collect();
    found.sort_by_key(|(t, _)| *t);
    let skip = found.len().saturating_sub(2);
    found.into_iter().skip(skip).map(|(_, p)| p).collect()
}

/// The end of a file, from the first whole line.
pub(crate) fn tail_text(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut raw = Vec::new();
    file.read_to_end(&mut raw).ok()?;
    let text = String::from_utf8_lossy(&raw).into_owned();
    if start == 0 {
        return Some(text);
    }
    Some(match text.find('\n') {
        Some(i) => text[i + 1..].to_string(),
        None => String::new(),
    })
}

pub(crate) fn modified_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(epoch_ms)
        .unwrap_or_else(|_| epoch_ms(SystemTime::now()))
}

fn epoch_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_file(path: &Path, source: Source) -> Vec<Line> {
    let Some(text) = tail_text(path) else {
        return Vec::new();
    };
    parse_text(&text, source, modified_ms(path))
}

/// One line as read, before it gets the time of its neighbours.
struct Parsed {
    at: Option<Stamp>,
    level: Level,
    text: String,
}

#[derive(Clone, Copy)]
enum Stamp {
    /// A moment.
    Utc(i64),
    /// A wall-clock time in a zone named only by an abbreviation (`EST`): its offset is worked out
    /// from when the file was last written.
    Local(i64),
}

/// Lines of one file. `modified` is the file's last write, in ms since the epoch: it fixes the
/// offset of a Postgres zone abbreviation, and is the time of a file with no times in it at all.
pub(crate) fn parse_text(text: &str, source: Source, modified: i64) -> Vec<Line> {
    let mut parsed: Vec<Parsed> = Vec::new();
    for raw in text.lines() {
        let raw = raw.trim_end_matches('\r');
        if raw.trim().is_empty() {
            continue;
        }
        let line = match source {
            Source::Postgres => parse_postgres(raw),
            Source::Supervisor => parse_supervisor(raw),
            Source::Hub | Source::Web => parse_pino(raw),
            Source::Agent | Source::Launcher => None,
        };
        match line {
            Some(p) => parsed.push(p),
            // A line with no time and no level of its own continues the one before it in Postgres
            // (a multi-line statement); elsewhere it is plain output.
            None if source == Source::Postgres && !parsed.is_empty() => {
                let level = parsed.last().map(|p| p.level).unwrap_or(Level::Info);
                parsed.push(Parsed {
                    at: None,
                    level,
                    text: raw.to_string(),
                });
            }
            None => parsed.push(Parsed {
                at: None,
                level: plain_level(raw),
                text: raw.to_string(),
            }),
        }
    }
    let offset = local_offset(&parsed, modified);
    let resolved: Vec<Option<i64>> = parsed
        .iter()
        .map(|p| {
            p.at.map(|s| match s {
                Stamp::Utc(ms) => ms,
                Stamp::Local(ms) => ms - offset,
            })
        })
        .collect();
    let first = resolved
        .iter()
        .flatten()
        .next()
        .copied()
        .unwrap_or(modified);
    let mut last = first;
    parsed
        .into_iter()
        .zip(resolved)
        .map(|(p, at)| {
            let at = at.unwrap_or(last);
            last = at;
            Line {
                at,
                source,
                level: p.level,
                text: p.text,
            }
        })
        .collect()
}

/// The zone offset of `Local` stamps in ms: the gap between the file's last write and its last
/// wall-clock time, rounded to a quarter hour. Zero when the gap is not a believable offset.
fn local_offset(parsed: &[Parsed], modified: i64) -> i64 {
    const QUARTER: i64 = 15 * 60 * 1000;
    const MAX: i64 = 14 * 60 * 60 * 1000;
    let Some(last) = parsed.iter().rev().find_map(|p| match p.at {
        Some(Stamp::Local(ms)) => Some(ms),
        _ => None,
    }) else {
        return 0;
    };
    // The last line was written moments before the file's time, so wall clock minus that time is
    // the zone's offset, give or take seconds the rounding absorbs.
    let gap = last - modified;
    let offset = (gap as f64 / QUARTER as f64).round() as i64 * QUARTER;
    if offset.abs() > MAX { 0 } else { offset }
}

/// Plain output (Next.js, a stack trace): an error or warning marker at the start, info otherwise.
pub(crate) fn plain_level(text: &str) -> Level {
    let t = text.trim_start();
    let lower = t.to_ascii_lowercase();
    if t.starts_with('⨯') || lower.starts_with("error") || lower.starts_with("uncaught") {
        Level::Error
    } else if t.starts_with('⚠') || lower.starts_with("warn") {
        Level::Warn
    } else {
        Level::Info
    }
}

/// A pino JSON line. `None` for anything else.
fn parse_pino(raw: &str) -> Option<Parsed> {
    let t = raw.trim_start();
    if !t.starts_with('{') {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(t).ok()?;
    let obj = value.as_object()?;
    let level = match obj.get("level")? {
        serde_json::Value::Number(n) => match n.as_u64()? {
            0..=39 => Level::Info,
            40..=49 => Level::Warn,
            _ => Level::Error,
        },
        serde_json::Value::String(s) => match s.to_ascii_lowercase().as_str() {
            "warn" | "warning" => Level::Warn,
            "error" | "fatal" => Level::Error,
            _ => Level::Info,
        },
        _ => return None,
    };
    let at = obj.get("time").and_then(|t| t.as_i64()).map(Stamp::Utc);
    let msg = obj.get("msg").and_then(|m| m.as_str()).unwrap_or_default();
    let err = obj
        .get("err")
        .and_then(|e| e.get("message"))
        .and_then(|m| m.as_str())
        .unwrap_or_default();
    let text = match (msg.is_empty(), err.is_empty()) {
        (false, true) => msg.to_string(),
        (true, false) => err.to_string(),
        (false, false) if msg.contains(err) => msg.to_string(),
        (false, false) => format!("{msg}: {err}"),
        (true, true) => t.to_string(),
    };
    Some(Parsed { at, level, text })
}

/// `2026-12-10 11:10:00.123 +07 [123] LOG:  message`. `None` for a line without that prefix.
fn parse_postgres(raw: &str) -> Option<Parsed> {
    let mut parts = raw.splitn(4, ' ');
    let date = parts.next()?;
    let time = parts.next()?;
    let zone = parts.next()?;
    let rest = parts.next().unwrap_or_default();
    let naive = naive_ms(date, time)?;
    let at = match zone_offset(zone) {
        Some(offset) => Stamp::Utc(naive - offset),
        None if zone.chars().all(|c| c.is_ascii_alphabetic()) => Stamp::Local(naive),
        None => return None,
    };
    // Without `[pid] ` when the prefix was changed: the level follows the zone then.
    let body = match rest.strip_prefix('[').and_then(|r| r.split_once("] ")) {
        Some((pid, body)) if pid.chars().all(|c| c.is_ascii_digit()) => body,
        _ => rest,
    };
    let word = body.split(':').next().unwrap_or_default().trim();
    let level = match word {
        "WARNING" => Level::Warn,
        "ERROR" | "FATAL" | "PANIC" => Level::Error,
        _ => Level::Info,
    };
    Some(Parsed {
        at: Some(at),
        level,
        text: body.to_string(),
    })
}

/// `2026-12-10T04:10:00Z message`, with the level read from the sentence.
fn parse_supervisor(raw: &str) -> Option<Parsed> {
    let (stamp, text) = raw.split_once(' ')?;
    let (date, time) = stamp.strip_suffix('Z')?.split_once('T')?;
    let at = naive_ms(date, time)?;
    Some(Parsed {
        at: Some(Stamp::Utc(at)),
        level: supervisor_level(text),
        text: text.to_string(),
    })
}

/// The supervisor writes sentences, not levels: a failure is an error, a restart or a service
/// that stopped answering a warning.
fn supervisor_level(text: &str) -> Level {
    let t = text.to_ascii_lowercase();
    if ["failed", "did not start", "could not", "error"]
        .iter()
        .any(|w| t.contains(w))
    {
        Level::Error
    } else if [
        "restarting it",
        "starting it again",
        "not running",
        "stopped answering",
        "ended",
    ]
    .iter()
    .any(|w| t.contains(w))
    {
        Level::Warn
    } else {
        Level::Info
    }
}

/// `YYYY-MM-DD` and `HH:MM:SS[.fff]` as ms since the epoch, read as UTC.
pub(crate) fn naive_ms(date: &str, time: &str) -> Option<i64> {
    let mut d = date.split('-');
    let y: i64 = d.next()?.parse().ok()?;
    let m: u32 = d.next()?.parse().ok()?;
    let day: u32 = d.next()?.parse().ok()?;
    if d.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&day) {
        return None;
    }
    let (hms, frac) = time.split_once('.').unwrap_or((time, ""));
    let mut t = hms.split(':');
    let h: i64 = t.next()?.parse().ok()?;
    let min: i64 = t.next()?.parse().ok()?;
    let s: i64 = t.next()?.parse().ok()?;
    if t.next().is_some() || h > 23 || min > 59 || s > 60 {
        return None;
    }
    let ms: i64 = match frac {
        "" => 0,
        f if f.chars().all(|c| c.is_ascii_digit()) => {
            let f = format!("{f:0<3}");
            f[..3].parse().ok()?
        }
        _ => return None,
    };
    Some((days_from_civil(y, m, day) * 86_400 + h * 3600 + min * 60 + s) * 1000 + ms)
}

/// `+07`, `-0330`, `+05:30`, `UTC`, `GMT` or `Z` as ms east of UTC. `None` for an abbreviation.
fn zone_offset(zone: &str) -> Option<i64> {
    if matches!(zone, "UTC" | "GMT" | "Z") {
        return Some(0);
    }
    let sign = match zone.chars().next()? {
        '+' => 1,
        '-' => -1,
        _ => return None,
    };
    let digits: String = zone[1..].chars().filter(|c| *c != ':').collect();
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (h, m) = match digits.len() {
        1 | 2 => (digits.parse::<i64>().ok()?, 0),
        4 => (digits[..2].parse().ok()?, digits[2..].parse().ok()?),
        _ => return None,
    };
    Some(sign * (h * 3600 + m * 60) * 1000)
}

/// Days from 1970-01-01 to a proleptic Gregorian date.
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = m as i64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date of a day counted from 1970-01-01.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

/// `2026-12-10T04:10:00Z`: the stamp the supervisor log puts before each line.
pub fn utc_stamp(t: SystemTime) -> String {
    let secs = t
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let rem = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}

/// Hides keys in a log line: the server's own secrets and the saved integration keys by value,
/// and anything shaped like a key, a bearer token, a password in a URL or a `password=` setting.
pub struct Mask {
    exact: Vec<String>,
}

/// Values shorter than this are not masked by value: a short value would hide ordinary words.
const MIN_EXACT: usize = 8;
const HIDDEN: &str = "••••";

static SHAPED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        // Gomfeed's own API keys (`gfk_<id>_<secret>`), then provider keys by their prefix: OpenAI and
        // Anthropic, Resend, Firecrawl, Google, GitHub, Slack, Stripe, Tailscale.
        r"\b(gfk_|sk-|sk_|re_|fc-|AIza|ghp_|gho_|github_pat_|xox[abposr]-|pk_live_|rk_live_|tskey-)",
        r"[A-Za-z0-9_\-]{8,}",
    ))
    .expect("key pattern compiles")
});
static BEARER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=\-]{8,}").unwrap());
static URL_PASSWORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(://[^:/@\s]+:)[^@\s]+@").unwrap());
static SETTING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)("?[A-Za-z_\-]*(?:password|passwd|secret|token|api[_\-]?key|private[_\-]?key|access[_\-]?key)"?"#,
        r#"\s*[:=]\s*"?)([^\s",;&}]+)"#,
    ))
    .unwrap()
});

impl Mask {
    pub fn new(exact: impl IntoIterator<Item = String>) -> Self {
        let mut exact: Vec<String> = exact.into_iter().filter(|v| v.len() >= MIN_EXACT).collect();
        // Longest first, so a value that contains another is hidden whole.
        exact.sort_by_key(|v| std::cmp::Reverse(v.len()));
        exact.dedup();
        Self { exact }
    }

    /// The secrets the server was given, read without making any: a missing or unreadable file
    /// only leaves the shape-based masking.
    pub fn for_server(paths: &Paths) -> Self {
        let mut exact: Vec<String> = Vec::new();
        if let Ok(bytes) = std::fs::read(paths.secrets())
            && let Ok(secrets) = serde_json::from_slice::<Secrets>(&bytes)
        {
            exact.extend(secrets.values().iter().map(|v| v.to_string()));
        }
        if let Ok(integrations) = Integrations::load(&paths.integrations()) {
            exact.extend(integrations.secret_values().into_iter().map(str::to_string));
        }
        Self::new(exact)
    }

    pub fn apply(&self, text: &str) -> String {
        let mut out = text.to_string();
        for value in &self.exact {
            if out.contains(value.as_str()) {
                out = out.replace(value.as_str(), HIDDEN);
            }
        }
        let out = SHAPED.replace_all(&out, format!("${{1}}{HIDDEN}"));
        let out = BEARER.replace_all(&out, format!("${{1}} {HIDDEN}"));
        let out = URL_PASSWORD.replace_all(&out, format!("${{1}}{HIDDEN}@"));
        let out = SETTING.replace_all(&out, format!("${{1}}{HIDDEN}"));
        out.into_owned()
    }
}

/// Hides what may name a person or a place in a text written to a file its owner passes on: all that
/// [`Mask`] hides, then cookies, email addresses, everything of an address but its host, the home
/// folder, and the names given. The window's logs keep to `Mask`: they never leave the computer.
pub struct BundleMask {
    keys: Mask,
    home: Option<Regex>,
    names: Vec<(Regex, String)>,
}

/// The shortest name hidden: a single letter would hide ordinary text.
const MIN_NAME: usize = 2;
/// Names per pattern, so that a server with many members never makes one too large to compile.
const NAMES_PER_PATTERN: usize = 200;

/// The keys only this app and its bots use: a sign-up or device secret, a Telegram bot's token.
static OWN_KEYS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:(?:enr|dev)_[A-Za-z0-9_\-]{32,}|(?:bot)?[0-9]{6,}:[A-Za-z0-9_\-]{30,})")
        .unwrap()
});
/// A cookie header to the end of its line: its values hold spaces and any separator.
static COOKIE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)\b((?:set-)?cookie2?)"?\s*[:=][^\r\n]*"#).unwrap());
static EMAIL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\w.%+\-]+(?:@|%40)[\w\-]+(?:\.[\w\-]+)+").unwrap());
/// An address: its scheme, who it signs in as, its host, and the rest. The slashes may be escaped.
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"\b([A-Za-z][A-Za-z0-9+.\-]*):(?:\\?/){2}(?:[^\s"'<>`/@]*@)?"#,
        r#"(\[[0-9A-Fa-f:.]+\]|[\w.\-]*)[^\s"'<>`]*"#,
    ))
    .unwrap()
});
/// The same without a scheme (`facebook.com/groups/1`), not inside a file path.
static BARE_ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(^|[^\w./\\@~\-])((?:[\w\-]+\.)+[A-Za-z]{2,})(?::[0-9]+)?\\?[/?#][^\s"'<>`]*"#)
        .unwrap()
});
/// Anybody's home folder on macOS, Linux or Windows, the slashes of the last escaped or turned. A
/// Windows name may hold spaces, so it ends only at the next separator.
static ANY_HOME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"[A-Za-z]:(?:\\{1,2}|/)(?i:Users)(?:\\{1,2}|/)[^\\/:*?"<>|\r\n]+"#,
        r#"|/(?:Users|home)/[^/\s"'`:;,)]+"#,
    ))
    .unwrap()
});

impl BundleMask {
    /// `home` is this user's home folder; `names` are hidden as whole words, whatever their case.
    pub fn new(keys: Mask, home: Option<&Path>, names: impl IntoIterator<Item = String>) -> Self {
        let home = home
            .map(|h| h.to_string_lossy().into_owned())
            .filter(|h| h.len() > 1)
            .and_then(|h| {
                let forms = [h.clone(), h.replace('\\', r"\\"), h.replace('\\', "/")];
                word_pattern(forms.iter().map(String::as_str)).ok()
            });
        Self {
            keys,
            home,
            names: Vec::new(),
        }
        .with_names(names.into_iter().map(|n| (n, HIDDEN.to_string())))
    }

    /// Puts each name's stand-in where the name is, before the names already given.
    pub fn with_names(mut self, names: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut names: Vec<(String, String)> = names
            .into_iter()
            // A handle is hidden with its `@` or without.
            .map(|(name, shown)| (name.trim().trim_start_matches('@').to_string(), shown))
            .filter(|(name, _)| name.chars().count() >= MIN_NAME)
            .collect();
        // Longest first, so a name that contains another is hidden whole.
        names.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then(a.cmp(b)));
        names.dedup();
        let mut added = Vec::new();
        for same in names.chunk_by(|a, b| a.1 == b.1) {
            for chunk in same.chunks(NAMES_PER_PATTERN) {
                if let Ok(pattern) = word_pattern(chunk.iter().map(|(name, _)| name.as_str())) {
                    added.push((pattern, chunk[0].1.clone()));
                }
            }
        }
        added.append(&mut self.names);
        self.names = added;
        self
    }

    pub fn apply(&self, text: &str) -> String {
        let out = self.shapes(text);
        self.names.iter().fold(out, |out, (pattern, shown)| {
            pattern.replace_all(&out, NoExpand(shown)).into_owned()
        })
    }

    /// Everything but the names: for a text put together from known words, where a member called
    /// "Job" would hide the word itself.
    pub fn shapes(&self, text: &str) -> String {
        let out = self.keys.apply(text);
        let out = OWN_KEYS.replace_all(&out, HIDDEN);
        let out = COOKIE.replace_all(&out, format!("${{1}}: {HIDDEN}"));
        let out = EMAIL.replace_all(&out, HIDDEN);
        let out = ADDRESS.replace_all(&out, "${1}://${2}");
        let out = BARE_ADDRESS.replace_all(&out, "${1}${2}");
        let out = match &self.home {
            Some(home) => home.replace_all(&out, "~"),
            None => out,
        };
        ANY_HOME.replace_all(&out, "~").into_owned()
    }
}

/// Any of `words` between word boundaries, whatever the case.
fn word_pattern<'a>(words: impl Iterator<Item = &'a str>) -> Result<Regex, regex::Error> {
    let any: Vec<String> = words.map(regex::escape).collect();
    Regex::new(&format!(
        r"(?i)\b{{start-half}}(?:{})\b{{end-half}}",
        any.join("|")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEC_10_0410_UTC: i64 = 1_765_339_800_000;

    #[test]
    fn converts_dates_both_ways() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        for day in [-1, 59, 365, 11_016, 20_432, 40_000] {
            let (y, m, d) = civil_from_days(day);
            assert_eq!(days_from_civil(y, m, d), day);
        }
        assert_eq!(naive_ms("2025-12-10", "04:10:00"), Some(DEC_10_0410_UTC));
        assert_eq!(
            utc_stamp(UNIX_EPOCH + std::time::Duration::from_millis(DEC_10_0410_UTC as u64)),
            "2025-12-10T04:10:00Z"
        );
        assert_eq!(naive_ms("2025-13-10", "04:10:00"), None);
        assert_eq!(naive_ms("2025-12-10", "4:10"), None);
    }

    #[test]
    fn reads_pino_lines_from_the_hub() {
        let text = concat!(
            r#"{"level":30,"time":1765339800000,"pid":1,"name":"hub","msg":"listening"}"#,
            "\n",
            r#"{"level":40,"time":1765339801000,"msg":"slow query"}"#,
            "\n",
            r#"{"level":50,"time":1765339802000,"msg":"collect failed","err":{"message":"timeout"}}"#,
            "\n",
            r#"{"level":60,"time":1765339803000,"err":{"message":"boom"}}"#,
            "\n",
        );
        let lines = parse_text(text, Source::Hub, 0);
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].at, DEC_10_0410_UTC);
        assert_eq!(lines[0].level, Level::Info);
        assert_eq!(lines[0].text, "listening");
        assert_eq!(lines[1].level, Level::Warn);
        assert_eq!(lines[2].level, Level::Error);
        assert_eq!(lines[2].text, "collect failed: timeout");
        assert_eq!(lines[3].text, "boom");
    }

    #[test]
    fn keeps_plain_web_output_at_the_time_of_its_neighbours() {
        let text = concat!(
            "   ▲ Next.js 15.1.0\n",
            r#"{"level":30,"time":1765339800000,"msg":"ready"}"#,
            "\n",
            " ⨯ Error: fetch failed\n",
            " ⚠ Deprecated option\n",
            "something new\n",
        );
        let lines = parse_text(text, Source::Web, 99);
        let levels: Vec<Level> = lines.iter().map(|l| l.level).collect();
        assert_eq!(
            levels,
            [
                Level::Info,
                Level::Info,
                Level::Error,
                Level::Warn,
                Level::Info
            ]
        );
        assert!(lines.iter().all(|l| l.at == DEC_10_0410_UTC));
        assert_eq!(lines[4].text, "something new");
    }

    #[test]
    fn dates_a_file_without_times_by_when_it_was_written() {
        let lines = parse_text("ready on 3000\nlistening\n", Source::Web, 42);
        assert!(lines.iter().all(|l| l.at == 42 && l.level == Level::Info));
    }

    #[test]
    fn reads_postgres_lines_with_their_zone() {
        let text = concat!(
            "2025-12-10 11:10:00.250 +07 [812] LOG:  database system is ready\n",
            "2025-12-10 11:10:01.000 +07 [813] WARNING:  could not flush dirty data\n",
            "2025-12-10 11:10:02.000 +07 [814] FATAL:  password authentication failed\n",
            "2025-12-10 11:10:02.000 +07 [814] DETAIL:  Connection matched pg_hba.conf line 3\n",
            "2025-12-10 11:10:03.000 +07 [815] ERROR:  relation \"x\" does not exist\n",
            "\tSELECT * FROM x\n",
        );
        let lines = parse_text(text, Source::Postgres, 0);
        assert_eq!(lines.len(), 6);
        assert_eq!(lines[0].at, DEC_10_0410_UTC + 250);
        assert_eq!(lines[0].text, "LOG:  database system is ready");
        let levels: Vec<Level> = lines.iter().map(|l| l.level).collect();
        assert_eq!(
            levels,
            [
                Level::Info,
                Level::Warn,
                Level::Error,
                Level::Info,
                Level::Error,
                Level::Error
            ]
        );
        assert_eq!(lines[5].at, lines[4].at);
    }

    #[test]
    fn works_out_a_postgres_zone_abbreviation_from_the_file_time() {
        // 23:10 EST is 04:10 UTC the next day; the file was written a second after its last line.
        let text = "2025-12-09 23:10:00.000 EST [9] LOG:  checkpoint starting: time\n";
        let lines = parse_text(text, Source::Postgres, DEC_10_0410_UTC + 1000);
        assert_eq!(lines[0].at, DEC_10_0410_UTC);
        assert_eq!(zone_offset("-0330"), Some(-(3 * 3600 + 30 * 60) * 1000));
        assert_eq!(zone_offset("+05:30"), Some((5 * 3600 + 30 * 60) * 1000));
        assert_eq!(zone_offset("UTC"), Some(0));
        assert_eq!(zone_offset("+7x"), None);
    }

    #[test]
    fn reads_supervisor_lines_and_their_level() {
        let text = concat!(
            "2025-12-10T04:10:00Z the hub stopped answering, restarting it\n",
            "2025-12-10T04:10:05Z the hub did not start: HUB_START\n",
            "2025-12-10T04:10:09Z backup /x/y.dump taken\n",
            "a line from before lines were stamped\n",
        );
        let lines = parse_text(text, Source::Supervisor, 0);
        assert_eq!(lines[0].level, Level::Warn);
        assert_eq!(lines[0].text, "the hub stopped answering, restarting it");
        assert_eq!(lines[1].level, Level::Error);
        assert_eq!(lines[2].level, Level::Info);
        assert_eq!(lines[2].at, DEC_10_0410_UTC + 9000);
        assert_eq!(lines[3].at, lines[2].at);
    }

    #[test]
    fn masks_keys_before_lines_leave_the_app() {
        let mask = Mask::new(["0123456789abcdefdeadbeef".to_string(), "short".to_string()]);
        let cases = [
            (
                "calling with sk-proj-AbCdEf0123456789xyz now",
                "sk-proj-AbCdEf0123456789xyz",
            ),
            (
                "resend key re_9xYzAbCdEf12345678 rejected",
                "re_9xYzAbCdEf12345678",
            ),
            (
                "Authorization: Bearer abc.def.ghijklmnop",
                "abc.def.ghijklmnop",
            ),
            (
                "postgres://gomfeed_app:s3cretPassw0rd@127.0.0.1:5432/db",
                "s3cretPassw0rd",
            ),
            (r#"{"apiKey":"zzzzzzzzzzzz"}"#, "zzzzzzzzzzzz"),
            (
                "HUB_KEK=0123456789abcdefdeadbeef",
                "0123456789abcdefdeadbeef",
            ),
            ("auth password=hunter2hunter2 ok", "hunter2hunter2"),
            (
                "refused key gfk_a1B2c3D4_Zz9-yX8_wV7uT6sR5 of a script",
                "a1B2c3D4_Zz9-yX8_wV7uT6sR5",
            ),
        ];
        for (line, secret) in cases {
            let out = mask.apply(line);
            assert!(!out.contains(secret), "{line} -> {out}");
            assert!(out.contains(HIDDEN), "{line} -> {out}");
        }
        let plain = "short words and task-runner_job stay as they are";
        assert_eq!(mask.apply(plain), plain);
        assert_eq!(mask.apply("re_try later"), "re_try later");
    }

    fn bundle_mask(home: &str, names: &[&str]) -> BundleMask {
        BundleMask::new(
            Mask::new([]),
            Some(Path::new(home)),
            names.iter().map(|n| n.to_string()),
        )
    }

    #[test]
    fn a_bundle_hides_who_and_where_too() {
        let mask = bundle_mask("/Users/lan.tester", &[]);
        for (line, want) in [
            (
                "key gfk_a1B2c3D4_Zz9-yX8_wV7uT6sR5 refused",
                "key gfk_•••• refused",
            ),
            (
                "secret dev_0123456789abcdefghijABCDEFGHIJ0123456789xyz used",
                "secret •••• used",
            ),
            (
                "bot123456789:AAE0123456789abcdefghijABCDEFGHIJ12 said no",
                "•••• said no",
            ),
            (
                "Set-Cookie: c_user=100012345678; path=/; xs=ab cd",
                "Set-Cookie: ••••",
            ),
            (r#"{"cookie":"sessionid=77; a=b"}"#, r#"{"cookie: ••••"#),
            (
                "mail to lan.tester+x@shop.example.vn failed",
                "mail to •••• failed",
            ),
            (
                "mail to lan%40shop.example.vn failed",
                "mail to •••• failed",
            ),
            (
                "open https://www.facebook.com/groups/123/posts/456/?comment_id=7 now",
                "open https://www.facebook.com now",
            ),
            ("at (http://127.0.0.1:64786)", "at (http://127.0.0.1"),
            (
                "db postgres://app:s3cretPassw0rd@127.0.0.1:5432/hub",
                "db postgres://127.0.0.1",
            ),
            (
                r"see https:\/\/m.facebook.com\/lan.shop",
                "see https://m.facebook.com",
            ),
            ("see facebook.com/lan.shop?x=1 now", "see facebook.com now"),
        ] {
            assert_eq!(mask.apply(line), want, "{line}");
        }
        let plain = "job 1 failed TIMEOUT at 2026-12-12T09:31:27Z, version 0.1.12, exit 70";
        assert_eq!(mask.apply(plain), plain);
    }

    #[test]
    fn a_bundle_writes_no_home_folder_of_either_system() {
        let mac = bundle_mask("/Users/lan.tester", &[]);
        let windows = bundle_mask(r"D:\Profiles\Lan Tester", &[]);
        for (mask, line, want) in [
            (
                &mac,
                "from /Users/lan.tester/Library/Application Support/gomfeed-agent/app",
                "from ~/Library/Application Support/gomfeed-agent/app",
            ),
            (&mac, "someone else's /Users/minh/x", "someone else's ~/x"),
            (&mac, "/home/minh", "~"),
            (
                &windows,
                r"from D:\Profiles\Lan Tester\AppData\Local",
                r"from ~\AppData\Local",
            ),
            (
                &windows,
                r#"{"dir":"d:\\profiles\\lan tester\\AppData"}"#,
                r#"{"dir":"~\\AppData"}"#,
            ),
            (&windows, "D:/Profiles/Lan Tester/x", "~/x"),
            (
                &windows,
                r"from C:\Users\Nguyễn Văn Minh\AppData\Local",
                r"from ~\AppData\Local",
            ),
        ] {
            assert_eq!(mask.apply(line), want, "{line}");
        }
    }

    #[test]
    fn a_bundle_hides_names_as_whole_words_however_short() {
        // Two, four, seven and eight bytes, then one with accents and one of several words.
        let names = ["An", "Minh", "lanshop", "@shop.vn1", "Đào", "Trần Thị Ổi"];
        let mask = bundle_mask("", &names);
        for name in names {
            let bare = name.trim_start_matches('@');
            for line in [
                format!("read as {name}, stopped"),
                format!("\"{}\"", bare.to_lowercase()),
            ] {
                let out = mask.apply(&line);
                assert!(out.contains(HIDDEN), "{line} -> {out}");
                assert!(
                    !out.to_lowercase().contains(&bare.to_lowercase()),
                    "{line} -> {out}"
                );
            }
        }
        // A name inside a longer word or a code is not that name.
        for plain in ["cannot scan the plan", "MINH_TAM", "lanshops"] {
            assert_eq!(mask.apply(plain), plain);
        }
        assert_eq!(mask.shapes("read as Minh"), "read as Minh");
        assert_eq!(bundle_mask("", &["x"]).apply("x y"), "x y");
        let many = BundleMask::new(Mask::new([]), None, (0..5000).map(|i| format!("người {i}")));
        assert_eq!(many.apply("của người 4999 đó"), "của •••• đó");
    }

    #[test]
    fn a_bundle_can_put_a_stand_in_for_a_name() {
        let mask = bundle_mask("/Users/sales", &["sales"]).with_names([
            ("Sales".to_string(), "profile-1".to_string()),
            ("Sales 2".to_string(), "profile-2".to_string()),
        ]);
        assert_eq!(
            mask.apply("/Users/sales/browsers/Sales 2; `open Sales`"),
            "~/browsers/profile-2; `open profile-1`"
        );
    }

    #[test]
    fn merges_filters_and_masks_the_newest_lines() {
        let root = super::super::test_dir("logs-read");
        let paths = Paths::new(root.clone());
        let dir = paths.logs();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("hub.log"),
            concat!(
                r#"{"level":30,"time":1765339800000,"msg":"one"}"#,
                "\n",
                r#"{"level":50,"time":1765339803000,"msg":"bad key sk-ant-0123456789abcdef"}"#,
                "\n",
            ),
        )
        .unwrap();
        std::fs::write(
            dir.join("hub.log.1"),
            concat!(r#"{"level":40,"time":1765339700000,"msg":"older"}"#, "\n"),
        )
        .unwrap();
        std::fs::write(
            dir.join("supervisor.log"),
            "2025-12-10T04:10:01Z the web app stopped answering, restarting it\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("postgres-Wed.log"),
            "2025-12-10 04:10:02.000 UTC [1] LOG:  ready\n",
        )
        .unwrap();
        std::fs::write(dir.join("postgres-start.log"), "not a daily log\n").unwrap();

        let all = read(&paths, &Source::ALL, Level::Info, 100);
        let texts: Vec<&str> = all.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "older",
                "one",
                "the web app stopped answering, restarting it",
                "LOG:  ready",
                "bad key sk-••••",
            ]
        );
        let warnings = read(&paths, &Source::ALL, Level::Warn, 100);
        assert_eq!(warnings.len(), 3);
        let last = read(&paths, &[Source::Hub], Level::Info, 1);
        assert_eq!(last.len(), 1);
        assert_eq!(last[0].source, Source::Hub);
        assert_eq!(last[0].level, Level::Error);
        std::fs::remove_dir_all(root).unwrap();
    }
}
