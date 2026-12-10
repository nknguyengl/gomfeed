//! The services the owner connects the bundled hub to (YouTube, mail, the hub's LLM, Firecrawl,
//! Serper) and the accounts made the hub's administrators. Kept in the data folder next to the
//! server's secrets, readable by the user only, and handed to the hub through its environment only:
//! never through arguments, logs or the window, which learns only whether a key is set.
use super::secrets::{self, Secrets};
use super::services::{self, Layout};
use super::{Captured, Saved, ServerError, Supervisor, payload, run_captured};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fmt;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

/// Most accounts the hub takes as administrators (`SYSTEM_ADMINS_MAX` in the hub's config).
pub const ADMINS_MAX: usize = 20;

/// The hub's variable for the administrators' account ids, comma-separated.
pub const ADMINS_VAR: &str = "HUB_SYSTEM_ADMINS";

/// One setting the window can change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    YoutubeKey,
    ResendKey,
    MailFrom,
    LlmKind,
    LlmBaseUrl,
    LlmKey,
    LlmModelClassify,
    LlmModelDetect,
    LlmModelScore,
    LlmModelDraft,
    LlmModelSuggestIndustry,
    FirecrawlKey,
    SerperKey,
}

impl Field {
    pub const ALL: [Field; 13] = [
        Field::YoutubeKey,
        Field::ResendKey,
        Field::MailFrom,
        Field::LlmKind,
        Field::LlmBaseUrl,
        Field::LlmKey,
        Field::LlmModelClassify,
        Field::LlmModelDetect,
        Field::LlmModelScore,
        Field::LlmModelDraft,
        Field::LlmModelSuggestIndustry,
        Field::FirecrawlKey,
        Field::SerperKey,
    ];

    /// The hub's variable for this setting.
    pub fn var(self) -> &'static str {
        match self {
            Field::YoutubeKey => "HUB_YOUTUBE_API_KEY",
            Field::ResendKey => "HUB_RESEND_API_KEY",
            Field::MailFrom => "HUB_MAIL_FROM",
            Field::LlmKind => "HUB_LLM_KIND",
            Field::LlmBaseUrl => "HUB_LLM_BASE_URL",
            Field::LlmKey => "HUB_LLM_API_KEY",
            Field::LlmModelClassify => "HUB_LLM_MODEL_CLASSIFY",
            Field::LlmModelDetect => "HUB_LLM_MODEL_DETECT",
            Field::LlmModelScore => "HUB_LLM_MODEL_SCORE",
            Field::LlmModelDraft => "HUB_LLM_MODEL_DRAFT",
            Field::LlmModelSuggestIndustry => "HUB_LLM_MODEL_SUGGEST_INDUSTRY",
            Field::FirecrawlKey => "HUB_FIRECRAWL_API_KEY",
            Field::SerperKey => "HUB_SERPER_API_KEY",
        }
    }

    /// A key: never shown again once saved, and looked for in the logs.
    pub fn secret(self) -> bool {
        matches!(
            self,
            Field::YoutubeKey
                | Field::ResendKey
                | Field::LlmKey
                | Field::FirecrawlKey
                | Field::SerperKey
        )
    }

    /// A setting of the hub's own model, the only ones `hub llm check` reads.
    pub fn llm(self) -> bool {
        matches!(
            self,
            Field::LlmKind
                | Field::LlmBaseUrl
                | Field::LlmKey
                | Field::LlmModelClassify
                | Field::LlmModelDetect
                | Field::LlmModelScore
                | Field::LlmModelDraft
                | Field::LlmModelSuggestIndustry
        )
    }

    /// The setting the hub's variable `var` holds; None for a variable the window does not set.
    pub fn of_var(var: &str) -> Option<Field> {
        Field::ALL.iter().copied().find(|f| f.var() == var)
    }
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Integrations {
    /// The settings given; a setting left out is not passed to the hub.
    pub values: BTreeMap<Field, String>,
    /// Account ids (uuid) of the hub's administrators.
    pub admins: Vec<String>,
}

impl fmt::Debug for Integrations {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Integrations")
            .field("set", &self.values.keys().collect::<Vec<_>>())
            .field("admins", &self.admins.len())
            .finish()
    }
}

/// What the window may know: the settings that are not keys, which keys are set, the administrators.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub values: BTreeMap<Field, String>,
    pub keys_set: Vec<Field>,
    pub admins: Vec<String>,
}

/// A change from the window. A key left empty keeps the saved one; `clear` removes keys. Another
/// setting given empty is removed. `admins`, when given, replaces the list.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Change {
    pub values: BTreeMap<Field, String>,
    pub clear: Vec<Field>,
    pub admins: Option<Vec<String>>,
}

/// Names the settings a change gives, never their values: some are keys.
impl fmt::Debug for Change {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Change")
            .field("given", &self.values.keys().collect::<Vec<_>>())
            .field("clear", &self.clear)
            .field("admins", &self.admins.as_ref().map(Vec::len))
            .finish()
    }
}

/// Why the hub refused a setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Invalid,
    /// Needed by another setting that is given.
    Required,
    /// Not used with the other settings given.
    NotUsed,
}

/// A setting the hub refused, by its field (`admins` for the administrators' list).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub field: String,
    pub reason: Reason,
}

impl Integrations {
    /// The saved settings; none when the file is missing.
    pub fn load(path: &Path) -> Result<Self, ServerError> {
        match std::fs::read(path) {
            // Where it fails, never what it read there: the file holds keys.
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                ServerError::new(
                    "INTEGRATIONS",
                    &format!(
                        "{} is not readable as the server's integrations (line {}, column {})",
                        path.display(),
                        e.line(),
                        e.column()
                    ),
                )
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(ServerError::io(&format!("read {}", path.display()), e)),
        }
    }

    pub fn save(&self, path: &Path) -> Result<(), ServerError> {
        let json = serde_json::to_vec_pretty(self).expect("integrations serialize");
        secrets::write_private(path, &json)
            .map_err(|e| ServerError::io(&format!("write {}", path.display()), e))
    }

    /// The hub's variables for what is set, and nothing for what is not.
    pub fn env(&self) -> Vec<(OsString, OsString)> {
        let mut out: Vec<(OsString, OsString)> = self
            .values
            .iter()
            .filter(|(_, v)| !v.is_empty())
            .map(|(f, v)| (f.var().into(), v.into()))
            .collect();
        if !self.admins.is_empty() {
            out.push((ADMINS_VAR.into(), self.admins.join(",").into()));
        }
        out
    }

    /// The keys, to look for in logs.
    pub fn secret_values(&self) -> Vec<&str> {
        self.values
            .iter()
            .filter(|(f, v)| f.secret() && !v.is_empty())
            .map(|(_, v)| v.as_str())
            .collect()
    }

    pub fn view(&self) -> View {
        View {
            values: self
                .values
                .iter()
                .filter(|(f, _)| !f.secret())
                .map(|(f, v)| (*f, v.clone()))
                .collect(),
            keys_set: self.values.keys().filter(|f| f.secret()).copied().collect(),
            admins: self.admins.clone(),
        }
    }

    /// These settings with those a `.env` file sets (`vars`, as `env_vars` reads them) put over them:
    /// each field it sets, and its administrators when it names any.
    pub fn with_env(&self, vars: &[(String, String)]) -> Self {
        let mut out = self.clone();
        for (name, value) in vars {
            if value.is_empty() {
                continue;
            }
            if name == ADMINS_VAR {
                let mut list: Vec<String> = Vec::new();
                for id in value.split(',').map(|id| id.trim().to_lowercase()) {
                    if is_user_id(&id) && !list.contains(&id) && list.len() < ADMINS_MAX {
                        list.push(id);
                    }
                }
                out.admins = list;
            } else if let Some(field) = Field::of_var(name) {
                out.values.insert(field, value.clone());
            }
        }
        out
    }

    /// These settings with `change` made: what is offered to the hub's check.
    pub fn changed(&self, change: &Change) -> Self {
        let mut out = self.clone();
        for (field, value) in &change.values {
            let value = value.trim();
            match (value.is_empty(), field.secret()) {
                (true, true) => {}
                (true, false) => {
                    out.values.remove(field);
                }
                (false, _) => {
                    out.values.insert(*field, value.to_string());
                }
            }
        }
        for field in &change.clear {
            out.values.remove(field);
        }
        if let Some(admins) = &change.admins {
            let mut list: Vec<String> = Vec::new();
            for id in admins {
                let id = id.trim().to_lowercase();
                if !id.is_empty() && !list.contains(&id) {
                    list.push(id);
                }
            }
            out.admins = list;
        }
        out
    }
}

/// The field a variable `hub config check` names belongs to; None for a variable the window does not
/// set.
pub fn field_of(var: &str) -> Option<String> {
    if var == ADMINS_VAR {
        return Some("admins".into());
    }
    Field::of_var(var).map(|f| {
        serde_json::to_value(f)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .expect("a field serializes as its name")
    })
}

/// The reason for one of the hub's messages: `missing`, `invalid`, or one it states itself
/// (`required with HUB_RESEND_API_KEY`, `needs HUB_LLM_KIND`, `not used with HUB_LLM_KIND=anthropic`).
pub fn reason_of(message: &str) -> Reason {
    if message == "missing" || message.starts_with("required") || message.starts_with("needs") {
        Reason::Required
    } else if message.starts_with("not used") {
        Reason::NotUsed
    } else {
        Reason::Invalid
    }
}

/// `true` for a user id the hub takes: a uuid, lower case.
pub fn is_user_id(id: &str) -> bool {
    id.len() == 36
        && id.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_digit() || ('a'..='f').contains(&c),
        })
}

/// Most bytes a `.env` file to import may have: such a file holds a few dozen lines.
pub const ENV_FILE_MAX: u64 = 256 * 1024;

/// What a `.env` file gives the window's settings: the values it holds for them, and the names of the
/// variables it sets that were left out (another program's, an empty one, one whose value cannot be
/// read). Shown to the window only, which offers them as unsaved changes.
#[derive(Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvImport {
    pub values: BTreeMap<Field, String>,
    pub skipped: Vec<String>,
}

/// Names what was read, never the values: some are keys.
impl fmt::Debug for EnvImport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EnvImport")
            .field("values", &self.values.keys().collect::<Vec<_>>())
            .field("skipped", &self.skipped)
            .finish()
    }
}

/// A name a shell takes for a variable: a letter or `_`, then letters, digits and `_`.
fn is_var_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The value after a variable's `=`: in single quotes as written, in double quotes with `\n`, `\"`
/// and `\\` read, or bare up to a comment (a `#` after a space). Err with the quote for a quoted value
/// the line does not close.
fn env_value(raw: &str) -> Result<String, char> {
    let rest = raw.trim_start();
    if let Some(inner) = rest.strip_prefix('\'') {
        return inner
            .find('\'')
            .map(|end| inner[..end].to_string())
            .ok_or('\'');
    }
    if let Some(inner) = rest.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => return Ok(out),
                '\\' => match chars.next() {
                    Some('n') => out.push('\n'),
                    Some(c @ ('"' | '\\')) => out.push(c),
                    Some(c) => {
                        out.push('\\');
                        out.push(c);
                    }
                    None => return Err('"'),
                },
                c => out.push(c),
            }
        }
        return Err('"');
    }
    let end = raw
        .char_indices()
        .find(|&(i, c)| c == '#' && raw[..i].ends_with(char::is_whitespace))
        .map_or(raw.len(), |(i, _)| i);
    Ok(raw[..end].trim().to_string())
}

/// The settings a `.env` file holds, as a Docker install or a shell reads it: blank lines and `#`
/// comments skipped, `export X=…` taken, the last of a repeated variable kept. Only the variables of
/// `Field` are taken; the others, and those left empty, are named in `skipped`. A line that is no
/// assignment is passed over without a word: it may be part of a key.
pub fn parse_env_file(text: &str) -> EnvImport {
    let mut out = EnvImport::default();
    for (name, value) in env_vars(text) {
        match Field::of_var(&name) {
            Some(field) if !value.is_empty() => {
                out.values.insert(field, value);
            }
            _ => out.skipped.push(name),
        }
    }
    out
}

/// Every variable a `.env` file sets, in the order first seen, each with its last value, trimmed: empty
/// for one left empty or whose quote the file never closes.
pub fn env_vars(text: &str) -> Vec<(String, String)> {
    let mut seen: Vec<(String, Option<String>)> = Vec::new();
    // The quote of a value still open from an earlier line: its lines are the value, not variables.
    let mut open: Option<char> = None;
    for line in text.trim_start_matches('\u{feff}').lines() {
        if let Some(quote) = open {
            if line.contains(quote) {
                open = None;
            }
            continue;
        }
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line
            .strip_prefix("export")
            .filter(|rest| rest.starts_with(char::is_whitespace))
            .map_or(line, str::trim_start);
        let Some((name, raw)) = line.split_once('=') else {
            continue;
        };
        let name = name.trim();
        if !is_var_name(name) {
            continue;
        }
        let value = match env_value(raw) {
            Ok(value) => Some(value),
            Err(quote) => {
                open = Some(quote);
                None
            }
        };
        match seen.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => entry.1 = value,
            None => seen.push((name.to_string(), value)),
        }
    }
    seen.into_iter()
        .map(|(name, value)| {
            (
                name,
                value.map(|v| v.trim().to_string()).unwrap_or_default(),
            )
        })
        .collect()
}

/// Reads the `.env` file at `path` for its settings. Its failures name the file, never what it holds.
pub fn read_env_file(path: &Path) -> Result<EnvImport, ServerError> {
    read_env_text(path).map(|text| parse_env_file(&text))
}

/// The text of the `.env` file at `path`, refused when too large to be one. Its failures name the
/// file, never what it holds.
pub fn read_env_text(path: &Path) -> Result<String, ServerError> {
    use std::io::Read;
    let failed = |why: String| ServerError::new("ENV_FILE", &format!("{}: {why}", path.display()));
    let file = std::fs::File::open(path).map_err(|e| failed(e.to_string()))?;
    let mut bytes = Vec::new();
    file.take(ENV_FILE_MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| failed(e.to_string()))?;
    if bytes.len() as u64 > ENV_FILE_MAX {
        return Err(failed(format!(
            "larger than {ENV_FILE_MAX} bytes, not a .env file"
        )));
    }
    String::from_utf8(bytes).map_err(|_| failed("not a text file".into()))
}

/// Why `hub llm check` found the hub's model not usable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum KeyProblem {
    /// The provider refused the key.
    Auth,
    /// The address is one the hub does not call.
    Blocked,
    /// No answer in time.
    Timeout,
    /// No connection to the address.
    Unreachable,
    /// The settings are missing or not valid.
    Config,
    /// Anything else: an unknown model, a provider error, a check that gave no answer.
    Failed,
}

/// What `hub llm check` said: `{"ok":true}`, or `{"ok":false,"code":…}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyCheck {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<KeyProblem>,
}

impl KeyCheck {
    fn failed(code: KeyProblem) -> Self {
        Self {
            ok: false,
            code: Some(code),
        }
    }
}

/// How long `hub llm check` may take: the hub gives up on the model a few seconds before.
const LLM_CHECK_TIMEOUT: Duration = Duration::from_secs(20);

/// The settings `hub llm check` runs with: the saved ones of the hub's model with `change` made (a key
/// left empty is the saved one), and nothing of the other services.
fn llm_candidate(saved: &Integrations, change: &Change) -> Integrations {
    let mut out = saved.changed(change);
    out.values.retain(|field, _| field.llm());
    out.admins.clear();
    out
}

/// The environment of `hub llm check`: the process basics and the settings of the hub's model, as
/// the running hub gets them; no database, no secret of the server, no key of another service.
fn llm_check_env(candidate: &Integrations) -> Vec<(OsString, OsString)> {
    let mut env = super::base_env(None);
    env.push(("NODE_ENV".into(), "production".into()));
    env.extend(candidate.env());
    env
}

/// The answer of `hub llm check`, from its output only: its errors hold nothing it is asked. A command
/// stopped at the deadline timed out; an answer that disagrees with how it ended is no answer.
fn read_key_check(out: Option<&Captured>) -> KeyCheck {
    let Some(out) = out else {
        return KeyCheck::failed(KeyProblem::Timeout);
    };
    reply::<KeyCheck>(&out.stdout)
        .filter(|reply| match (reply.ok, reply.code) {
            (true, None) => out.code == Some(0),
            (false, Some(_)) => out.code == Some(1),
            _ => false,
        })
        .unwrap_or(KeyCheck::failed(KeyProblem::Failed))
}

/// How a change of the integrations ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Applied {
    /// Saved, and the hub runs with it when the server runs.
    Saved,
    /// The hub refused these settings; nothing changed.
    Refused(Vec<Issue>),
}

/// Restarts the hub with the given settings.
type Restart<'a> = dyn FnMut(&Integrations) -> Result<(), ServerError> + 'a;

/// Checks `new`, saves it, and restarts the hub with it through `restart` (None while the server is
/// not running). A hub that does not start gets `old` back, file and run both.
fn apply_steps(
    path: &Path,
    old: &Integrations,
    new: &Integrations,
    check: impl FnOnce(&Integrations) -> Result<Vec<Issue>, ServerError>,
    restart: Option<&mut Restart<'_>>,
) -> Result<Applied, ServerError> {
    let issues = check(new)?;
    if !issues.is_empty() {
        return Ok(Applied::Refused(issues));
    }
    new.save(path)?;
    let Some(restart) = restart else {
        return Ok(Applied::Saved);
    };
    let Err(failed) = restart(new) else {
        return Ok(Applied::Saved);
    };
    let written = old.save(path);
    let back = restart(old);
    match (back, written) {
        (Ok(()), Ok(())) => Err(ServerError::new(
            "INTEGRATIONS_UNDONE",
            &format!(
                "the hub did not start with the new settings, so it runs with the old ones again:\n{}",
                failed.message
            ),
        )),
        (Ok(()), Err(e)) => Err(ServerError::new(
            "INTEGRATIONS_UNDO_FAILED",
            &format!(
                "the hub did not start with the new settings and runs with the old ones again, but \
                 {} could not be written back ({}): the next start reads the new ones",
                path.display(),
                e.message
            ),
        )),
        (Err(e), _) => Err(ServerError::new(
            "INTEGRATIONS_UNDO_FAILED",
            &format!(
                "the hub started with neither the new settings nor the old ones:\n{}",
                e.message
            ),
        )),
    }
}

/// How long a command of the hub's CLI may take.
const CLI_TIMEOUT: Duration = Duration::from_secs(60);

/// One line of `hub config check`.
#[derive(Deserialize)]
struct CheckReply {
    ok: bool,
    #[serde(default)]
    issues: Vec<CheckIssue>,
}

#[derive(Deserialize)]
struct CheckIssue {
    name: String,
    message: String,
}

/// The JSON object a CLI command printed as its answer: the last line that reads as `T`, the hub's
/// own log lines skipped.
fn reply<T: serde::de::DeserializeOwned>(stdout: &str) -> Option<T> {
    stdout
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str(line.trim()).ok())
}

/// What `hub config check` said of a candidate's environment, by field. A refused variable the window
/// does not set is the app's own fault, not the person's.
fn read_check(out: &Captured) -> Result<Vec<Issue>, ServerError> {
    // The answer agrees with how the command ended: `ok` exits 0, a refusal 1, anything else failed.
    let reply = reply::<CheckReply>(&out.stdout)
        .filter(|reply| reply.ok == (out.code == Some(0)) && (reply.ok || out.code == Some(1)));
    let reply = reply.ok_or_else(|| {
        ServerError::new(
            "CONFIG_CHECK",
            &format!("the hub's check gave no answer:\n{}", tail(&out.stderr)),
        )
    })?;
    if reply.ok {
        return Ok(Vec::new());
    }
    let mut issues = Vec::new();
    let mut others = Vec::new();
    for issue in reply.issues {
        match field_of(&issue.name) {
            Some(field) => issues.push(Issue {
                field,
                reason: reason_of(&issue.message),
            }),
            None => others.push(format!("{}: {}", issue.name, issue.message)),
        }
    }
    if !others.is_empty() || issues.is_empty() {
        return Err(ServerError::new(
            "CONFIG_CHECK",
            &format!("the hub refused its own settings: {}", others.join(", ")),
        ));
    }
    Ok(issues)
}

/// The hub's own log records of level warn (40) or above in a command's output, one per line after
/// a newline each.
fn failure_records(stdout: &str) -> String {
    stdout
        .lines()
        .filter(|line| {
            serde_json::from_str::<serde_json::Value>(line.trim())
                .ok()
                .and_then(|record| record.get("level")?.as_u64())
                .is_some_and(|level| level >= 40)
        })
        .map(|line| format!("\n{}", line.trim()))
        .collect()
}

/// The last lines of a command's errors, for a message.
fn tail(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(15)..].join("\n")
}

/// An account, as `hub system users list` prints it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub email: String,
    pub name: String,
    pub created_at: String,
    pub workspaces: u32,
}

/// The accounts `hub system users list` printed, its log lines skipped.
fn read_accounts(stdout: &str) -> Vec<Account> {
    stdout
        .lines()
        .filter_map(|line| serde_json::from_str(line.trim()).ok())
        .collect()
}

/// A one-time password reset token and when it expires.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetToken {
    pub token: String,
    pub expires_at: String,
}

impl fmt::Debug for ResetToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ResetToken(expires {})", self.expires_at)
    }
}

/// What a command of the hub's CLI needs from the server that runs.
struct Server {
    layout: Layout,
    secrets: Secrets,
    pg_port: u16,
    origin: String,
}

impl Supervisor {
    /// The integrations as saved, for the window.
    pub fn integrations(&self) -> Result<View, ServerError> {
        Ok(Integrations::load(&self.paths.integrations())?.view())
    }

    /// Makes `change` to the integrations: the hub checks the result first, then it is saved and the
    /// hub restarted with it. A hub that does not start with it gets the old settings back. While the
    /// server is not running, the result is checked and saved only.
    pub fn apply_integrations(&self, change: &Change) -> Result<Applied, ServerError> {
        self.check_quitting()?;
        let _guard = self.maint.lock().unwrap();
        let path = self.paths.integrations();
        let old = Integrations::load(&path)?;
        let new = old.changed(change);
        if new == old {
            return Ok(Applied::Saved);
        }
        // Held throughout, so the monitor does not restart the hub half way.
        let mut running = self.running.lock().unwrap();
        let server = match running.as_ref() {
            Some(run) => Server {
                layout: run.layout.clone(),
                secrets: run.secrets.clone(),
                pg_port: run.pg_port,
                origin: run.origin(),
            },
            None => self.stopped_server()?,
        };
        let check = |candidate: &Integrations| self.check_config(&server, candidate);
        match running.as_mut() {
            Some(run) => {
                let mut restart = |with: &Integrations| {
                    run.integrations = with.clone();
                    self.note_integrations("the integrations changed: restarting the hub");
                    let started = self.restart_hub_in(run);
                    // A stop asked for meanwhile ends the wait for the hub: the settings passed the
                    // check and stay saved for the next start, nothing to undo.
                    if started.is_err() && self.stop.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    started
                };
                apply_steps(&path, &old, &new, check, Some(&mut restart))
            }
            None => apply_steps(&path, &old, &new, check, None),
        }
    }

    /// Asks the provider of the hub's model, as `change` would set it, whether it answers to its key:
    /// `hub llm check` runs with those settings alone (a key left empty is the saved one). Nothing is
    /// saved and nothing it is asked or answers is logged.
    pub fn check_llm(&self, change: &Change) -> Result<KeyCheck, ServerError> {
        self.check_quitting()?;
        let saved = Integrations::load(&self.paths.integrations())?;
        let candidate = llm_candidate(&saved, change);
        let layout = match self.running.lock().unwrap().as_ref() {
            Some(run) => run.layout.clone(),
            None => payload::current(&self.paths)
                .map(|payload| Layout::new(&payload))
                .ok_or_else(|| {
                    ServerError::new("NOT_RUNNING", "the server is not installed yet")
                })?,
        };
        let cmd = services::hub_cli_command(&layout, llm_check_env(&candidate), &["llm", "check"]);
        let out = run_captured(cmd, &self.job, LLM_CHECK_TIMEOUT)
            .map_err(|e| ServerError::io("run hub llm check", e))?;
        Ok(read_key_check(out.as_ref()))
    }

    /// The payload and ports a stopped server would use, to check settings with its hub.
    fn stopped_server(&self) -> Result<Server, ServerError> {
        let payload = payload::current(&self.paths)
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "the server is not installed yet"))?;
        let saved = Saved::load(&self.paths);
        Ok(Server {
            layout: Layout::new(&payload),
            secrets: secrets::load_or_create(&self.paths.secrets())?,
            pg_port: saved.pg_port.unwrap_or(5432),
            origin: format!("http://127.0.0.1:{}", saved.web_port.unwrap_or(3000)),
        })
    }

    /// Runs `hub config check` on the hub's environment with `candidate`.
    fn check_config(
        &self,
        server: &Server,
        candidate: &Integrations,
    ) -> Result<Vec<Issue>, ServerError> {
        let env = services::hub_env(
            &server.layout,
            &self.paths,
            &server.secrets,
            candidate,
            server.pg_port,
            &server.origin,
            self.public_origin().as_deref(),
        );
        let cmd = services::hub_cli_command(&server.layout, env, &["config", "check"]);
        let out = self.run_cli(cmd, "config check")?;
        read_check(&out)
    }

    /// The server's parts a command of the hub's CLI needs, while it runs.
    fn running_server(&self) -> Result<Server, ServerError> {
        let guard = self.running.lock().unwrap();
        let run = guard
            .as_ref()
            .ok_or_else(|| ServerError::new("NOT_RUNNING", "Gomfeed is not running"))?;
        Ok(Server {
            layout: run.layout.clone(),
            secrets: run.secrets.clone(),
            pg_port: run.pg_port,
            origin: run.origin(),
        })
    }

    /// The accounts on this server, oldest first.
    pub fn accounts(&self) -> Result<Vec<Account>, ServerError> {
        let server = self.running_server()?;
        let env = services::system_env(&server.layout, &server.secrets, server.pg_port);
        let cmd = services::hub_cli_command(&server.layout, env, &["system", "users", "list"]);
        let out = self.run_cli(cmd, "system users list")?;
        if out.code != Some(0) {
            return Err(cli_failed("listing the accounts", &out));
        }
        Ok(read_accounts(&out.stdout))
    }

    /// A one-time password reset token for the account `user_id`, made the way the hub's reset mail
    /// makes one. It is the caller's to open, never to log.
    pub fn reset_token(&self, user_id: &str) -> Result<ResetToken, ServerError> {
        let not_found = || ServerError::new("ACCOUNT_NOT_FOUND", "the account does not exist");
        if !is_user_id(user_id) {
            return Err(not_found());
        }
        let server = self.running_server()?;
        let public = self.public_origin();
        let auth_url = services::auth_url(&server.origin, public.as_deref());
        let env =
            services::reset_link_env(&server.layout, &server.secrets, server.pg_port, auth_url);
        let cmd = services::hub_cli_command(
            &server.layout,
            env,
            &["system", "users", "reset-link", user_id],
        );
        let out = self.run_cli(cmd, "system users reset-link")?;
        if out.code != Some(0) {
            if out.stderr.contains("account not found") {
                return Err(not_found());
            }
            return Err(cli_failed("making the reset link", &out));
        }
        let token: ResetToken = reply(&out.stdout)
            .ok_or_else(|| ServerError::new("HUB_COMMAND", "the hub gave no reset token"))?;
        if token.token.is_empty()
            || !token
                .token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(ServerError::new(
                "HUB_COMMAND",
                "the hub gave a reset token this app cannot put in a link",
            ));
        }
        Ok(token)
    }

    /// Runs a command of the hub's CLI; what it wrote to its error output goes to `hub-cli.log`, what
    /// it printed (a token, the accounts) nowhere.
    fn run_cli(&self, cmd: std::process::Command, what: &str) -> Result<Captured, ServerError> {
        let out = run_captured(cmd, &self.job, CLI_TIMEOUT)
            .map_err(|e| ServerError::io(&format!("run hub {what}"), e))?
            .ok_or_else(|| {
                ServerError::new("HUB_COMMAND", &format!("hub {what} did not end in time"))
            })?;
        // The CLI logs to its output; a failed command printed no answer there, only its warnings and
        // errors are kept.
        let failures = if out.code == Some(0) {
            String::new()
        } else {
            failure_records(&out.stdout)
        };
        let text = format!("{}{}", out.stderr.trim_end(), failures);
        if !text.trim().is_empty() {
            let log = self.paths.logs().join("hub-cli.log");
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log)
            {
                let _ = writeln!(
                    file,
                    "hub {what} (exit {:?}):\n{}",
                    out.code,
                    text.trim_start_matches('\n')
                );
            }
        }
        Ok(out)
    }

    fn note_integrations(&self, line: &str) {
        super::log::shared(self.paths.logs().join("supervisor.log"))
            .lock()
            .unwrap()
            .line(line);
    }
}

fn cli_failed(what: &str, out: &Captured) -> ServerError {
    ServerError::new(
        "HUB_COMMAND",
        &format!("{what} failed:\n{}", tail(&out.stderr)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0b5e4c1e-3c2a-4f7e-9d1b-2a6c8e0f1a2b";

    fn sample() -> Integrations {
        let mut values = BTreeMap::new();
        values.insert(
            Field::YoutubeKey,
            "AIzaSyA-test-key-0123456789abcdefghijk".into(),
        );
        values.insert(Field::LlmKind, "ollama".into());
        values.insert(Field::LlmBaseUrl, "http://127.0.0.1:11434".into());
        Integrations {
            values,
            admins: vec![ID.into()],
        }
    }

    fn lookup<'a>(env: &'a [(OsString, OsString)], key: &str) -> Option<&'a str> {
        env.iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| v.to_str())
    }

    #[test]
    fn round_trips_privately_and_a_missing_file_is_empty() {
        let tmp = super::super::test_dir("integrations");
        let path = tmp.join("integrations.json");
        assert_eq!(Integrations::load(&path).unwrap(), Integrations::default());
        sample().save(&path).unwrap();
        assert_eq!(Integrations::load(&path).unwrap(), sample());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::write(&path, b"{\"values\":{\"nope\":\"x\"}}").unwrap();
        assert_eq!(Integrations::load(&path).unwrap_err().code, "INTEGRATIONS");
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn each_field_is_one_hub_variable_and_an_empty_one_is_none() {
        let mut vars: Vec<&str> = Field::ALL.iter().map(|f| f.var()).collect();
        vars.push(ADMINS_VAR);
        let count = vars.len();
        vars.sort();
        vars.dedup();
        assert_eq!(vars.len(), count);
        for field in Field::ALL {
            let name = field_of(field.var()).unwrap();
            assert_eq!(
                serde_json::from_value::<Field>(name.clone().into()).unwrap(),
                field
            );
        }
        assert_eq!(field_of(ADMINS_VAR).as_deref(), Some("admins"));
        assert_eq!(field_of("DATABASE_URL"), None);

        assert!(Integrations::default().env().is_empty());
        let env = sample().env();
        assert_eq!(env.len(), 4);
        assert_eq!(lookup(&env, "HUB_LLM_KIND"), Some("ollama"));
        assert_eq!(lookup(&env, ADMINS_VAR), Some(ID));
        assert_eq!(lookup(&env, "HUB_RESEND_API_KEY"), None);
    }

    #[test]
    fn keys_stay_out_of_what_is_printed_and_shown() {
        let s = sample();
        let key = &s.values[&Field::YoutubeKey];
        assert!(!format!("{s:?}").contains(key.as_str()));
        let view = s.view();
        assert_eq!(view.keys_set, vec![Field::YoutubeKey]);
        assert!(!view.values.contains_key(&Field::YoutubeKey));
        assert_eq!(view.values[&Field::LlmKind], "ollama");
        assert!(!serde_json::to_string(&view).unwrap().contains(key.as_str()));
        assert_eq!(s.secret_values(), vec![key.as_str()]);
    }

    #[test]
    fn a_change_keeps_an_untouched_key_and_clears_on_request() {
        let s = sample();
        let mut change = Change::default();
        change.values.insert(Field::YoutubeKey, "  ".into());
        change.values.insert(Field::LlmBaseUrl, "".into());
        change
            .values
            .insert(Field::SerperKey, " serper-key ".into());
        change.admins = Some(vec![ID.to_uppercase(), ID.into(), " ".into()]);
        let next = s.changed(&change);
        assert_eq!(
            next.values[&Field::YoutubeKey],
            s.values[&Field::YoutubeKey]
        );
        assert!(!next.values.contains_key(&Field::LlmBaseUrl));
        assert_eq!(next.values[&Field::SerperKey], "serper-key");
        assert_eq!(next.admins, vec![ID.to_string()]);

        let cleared = next.changed(&Change {
            clear: vec![Field::YoutubeKey],
            ..Change::default()
        });
        assert!(!cleared.values.contains_key(&Field::YoutubeKey));
        assert_eq!(cleared.admins, next.admins);
    }

    #[test]
    fn reads_the_hub_s_reasons_and_user_ids() {
        assert_eq!(reason_of("missing"), Reason::Required);
        assert_eq!(
            reason_of("required with HUB_RESEND_API_KEY"),
            Reason::Required
        );
        assert_eq!(reason_of("needs HUB_LLM_KIND"), Reason::Required);
        assert_eq!(
            reason_of("not used with HUB_LLM_KIND=anthropic"),
            Reason::NotUsed
        );
        assert_eq!(reason_of("invalid"), Reason::Invalid);
        assert_eq!(reason_of("at most 20 user ids"), Reason::Invalid);
        assert!(is_user_id(ID));
        assert!(!is_user_id(&ID.to_uppercase()));
        assert!(!is_user_id("--actor"));
        assert!(!is_user_id(&ID.replace('-', "x")));
    }

    fn captured(stdout: &str, stderr: &str) -> Captured {
        exited(0, stdout, stderr)
    }

    fn exited(code: i32, stdout: &str, stderr: &str) -> Captured {
        Captured {
            code: Some(code),
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }

    #[test]
    fn a_refused_change_is_not_saved_and_restarts_nothing() {
        let tmp = super::super::test_dir("integrations-refused");
        let path = tmp.join("integrations.json");
        let old = Integrations::default();
        old.save(&path).unwrap();
        let before = std::fs::read(&path).unwrap();
        let issue = Issue {
            field: "youtubeKey".into(),
            reason: Reason::Invalid,
        };
        let mut restarts = 0;
        let mut restart = |_: &Integrations| {
            restarts += 1;
            Ok(())
        };
        let applied = apply_steps(
            &path,
            &old,
            &sample(),
            |_| Ok(vec![issue.clone()]),
            Some(&mut restart),
        )
        .unwrap();
        assert_eq!(applied, Applied::Refused(vec![issue]));
        assert_eq!(restarts, 0);
        assert_eq!(std::fs::read(&path).unwrap(), before);
        // A check that could not run saves nothing either.
        let failed = apply_steps(
            &path,
            &old,
            &sample(),
            |_| Err(ServerError::new("CONFIG_CHECK", "no answer")),
            None,
        );
        assert_eq!(failed.unwrap_err().code, "CONFIG_CHECK");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn an_accepted_change_is_saved_and_the_hub_restarted_with_it() {
        let tmp = super::super::test_dir("integrations-saved");
        let path = tmp.join("integrations.json");
        let mut ran_with = Vec::new();
        let mut restart = |with: &Integrations| {
            ran_with.push(with.clone());
            Ok(())
        };
        let applied = apply_steps(
            &path,
            &Integrations::default(),
            &sample(),
            |_| Ok(Vec::new()),
            Some(&mut restart),
        )
        .unwrap();
        assert_eq!(applied, Applied::Saved);
        assert_eq!(ran_with, vec![sample()]);
        assert_eq!(Integrations::load(&path).unwrap(), sample());
        // A stopped server: saved, nothing started.
        let stopped = apply_steps(
            &path,
            &sample(),
            &Integrations::default(),
            |_| Ok(Vec::new()),
            None,
        );
        assert_eq!(stopped.unwrap(), Applied::Saved);
        assert_eq!(Integrations::load(&path).unwrap(), Integrations::default());
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn a_hub_that_does_not_start_gets_the_old_settings_back() {
        let tmp = super::super::test_dir("integrations-undone");
        let path = tmp.join("integrations.json");
        let old = Integrations::default();
        old.save(&path).unwrap();
        let mut ran_with = Vec::new();
        let mut restart = |with: &Integrations| {
            ran_with.push(with.clone());
            match with == &sample() {
                true => Err(ServerError::new("HUB_START", "the hub exited")),
                false => Ok(()),
            }
        };
        let err = apply_steps(
            &path,
            &old,
            &sample(),
            |_| Ok(Vec::new()),
            Some(&mut restart),
        )
        .unwrap_err();
        assert_eq!(err.code, "INTEGRATIONS_UNDONE");
        assert!(err.message.contains("the hub exited"));
        assert_eq!(ran_with, vec![sample(), old.clone()]);
        assert_eq!(Integrations::load(&path).unwrap(), old);
        // Neither starts: said so, not hidden.
        let mut never = |_: &Integrations| Err(ServerError::new("HUB_START", "no"));
        let err =
            apply_steps(&path, &old, &sample(), |_| Ok(Vec::new()), Some(&mut never)).unwrap_err();
        assert_eq!(err.code, "INTEGRATIONS_UNDO_FAILED");
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn keeps_only_the_failure_records_of_a_command_output() {
        let out = "{\"level\":30,\"msg\":\"starting\"}\nnot json\n{\"level\":50,\"msg\":\"command failed\"}\n{\"ok\":false}\n";
        assert_eq!(
            failure_records(out),
            "\n{\"level\":50,\"msg\":\"command failed\"}"
        );
        assert_eq!(failure_records(""), "");
    }

    #[test]
    fn a_change_debug_names_settings_never_their_values() {
        let change = Change {
            values: sample().values,
            clear: vec![Field::SerperKey],
            admins: Some(vec![ID.into()]),
        };
        let shown = format!("{change:?}");
        assert!(shown.contains("YoutubeKey"));
        assert!(!shown.contains("AIzaSyA"));
        assert!(!shown.contains(ID));
    }

    #[test]
    fn reads_the_hub_cli_answers_past_its_log_lines() {
        let log = r#"{"level":30,"msg":"starting"}"#;
        assert_eq!(
            read_check(&captured(&format!("{log}\n{{\"ok\":true}}\n"), "")).unwrap(),
            Vec::new()
        );
        let refused = r#"{"ok":false,"issues":[{"name":"HUB_RESEND_API_KEY","message":"invalid"},{"name":"HUB_MAIL_FROM","message":"required with HUB_RESEND_API_KEY"},{"name":"HUB_SYSTEM_ADMINS","message":"at most 20 user ids"}]}"#;
        assert_eq!(
            read_check(&exited(1, refused, "")).unwrap(),
            vec![
                Issue {
                    field: "resendKey".into(),
                    reason: Reason::Invalid
                },
                Issue {
                    field: "mailFrom".into(),
                    reason: Reason::Required
                },
                Issue {
                    field: "admins".into(),
                    reason: Reason::Invalid
                },
            ]
        );
        // A variable the window does not set is the app's fault, and no answer is no check.
        let own = r#"{"ok":false,"issues":[{"name":"SYSTEM_DATABASE_URL","message":"missing"}]}"#;
        assert_eq!(
            read_check(&exited(1, own, "")).unwrap_err().code,
            "CONFIG_CHECK"
        );
        // An answer that disagrees with how the command ended is no answer.
        for out in [
            exited(1, r#"{"ok":true}"#, ""),
            captured(refused, ""),
            exited(2, refused, ""),
        ] {
            assert_eq!(read_check(&out).unwrap_err().code, "CONFIG_CHECK");
        }
        assert_eq!(
            read_check(&captured("", "boom")).unwrap_err().code,
            "CONFIG_CHECK"
        );

        let accounts = format!(
            "{log}\n{{\"id\":\"{ID}\",\"email\":\"a@example.com\",\"name\":\"A\",\"createdAt\":\"2026-12-01T00:00:00.000Z\",\"workspaces\":2}}\n"
        );
        let list = read_accounts(&accounts);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].id.as_str(), list[0].workspaces), (ID, 2));
        assert!(read_accounts("no accounts\n").is_empty());

        let token: ResetToken = reply(&format!(
            "{log}\n{{\"token\":\"abc_DEF-123\",\"expiresAt\":\"2026-12-10T10:00:00.000Z\"}}"
        ))
        .unwrap();
        assert_eq!(token.token, "abc_DEF-123");
        assert!(!format!("{token:?}").contains("abc_DEF"));
    }

    #[test]
    fn an_env_file_gives_the_known_settings_and_names_the_others() {
        let text = "\u{feff}# Gomfeed hub\r\n\
            \r\n\
            HUB_LLM_KIND=anthropic\r\n\
            export HUB_LLM_API_KEY='sk-ant-quoted # not a comment'\r\n\
            HUB_LLM_MODEL_CLASSIFY = \"claude-haiku\" # the cheap one\r\n\
            HUB_MAIL_FROM=Gomfeed <hi@example.test> # sender\r\n\
            HUB_LLM_BASE_URL=https://api.example.test/#v1\r\n\
            DATABASE_URL=postgres://hub:pw@db/hub\r\n\
            HUB_SYSTEM_ADMINS=0b5e4c1e-3c2a-4f7e-9d1b-2a6c8e0f1a2b\r\n\
            HUB_SERPER_API_KEY=\r\n\
            HUB_YOUTUBE_API_KEY=first\r\n\
            HUB_YOUTUBE_API_KEY=second\r\n\
            not an assignment\r\n\
            9BAD=x\r\n";
        let got = parse_env_file(text);
        let expect: BTreeMap<Field, String> = [
            (Field::LlmKind, "anthropic"),
            (Field::LlmKey, "sk-ant-quoted # not a comment"),
            (Field::LlmModelClassify, "claude-haiku"),
            (Field::MailFrom, "Gomfeed <hi@example.test>"),
            (Field::LlmBaseUrl, "https://api.example.test/#v1"),
            (Field::YoutubeKey, "second"),
        ]
        .into_iter()
        .map(|(f, v)| (f, v.to_string()))
        .collect();
        assert_eq!(got.values, expect);
        assert_eq!(
            got.skipped,
            ["DATABASE_URL", "HUB_SYSTEM_ADMINS", "HUB_SERPER_API_KEY"]
        );
    }

    #[test]
    fn an_env_file_reads_double_quoted_escapes_and_skips_an_unclosed_value() {
        let text = "HUB_LLM_MODEL_DRAFT=\"a \\\"b\\\" c\\\\d\"\n\
            HUB_RESEND_API_KEY=\"re_open\n\
            HUB_FIRECRAWL_API_KEY=inside-the-open-value\"\n\
            HUB_LLM_MODEL_SCORE=after\n\
            exporter=1\n";
        let got = parse_env_file(text);
        assert_eq!(
            got.values.get(&Field::LlmModelDraft).map(String::as_str),
            Some("a \"b\" c\\d")
        );
        assert_eq!(
            got.values.get(&Field::LlmModelScore).map(String::as_str),
            Some("after")
        );
        assert!(!got.values.contains_key(&Field::ResendKey));
        assert!(!got.values.contains_key(&Field::FirecrawlKey));
        assert_eq!(got.skipped, ["HUB_RESEND_API_KEY", "exporter"]);
    }

    #[test]
    fn an_empty_env_file_gives_nothing_and_debug_names_no_value() {
        assert_eq!(parse_env_file(""), EnvImport::default());
        assert_eq!(parse_env_file("\n# only\n  \n"), EnvImport::default());
        let got = parse_env_file("HUB_LLM_API_KEY=sk-secret-value\nOTHER=x\n");
        let shown = format!("{got:?}");
        assert!(shown.contains("LlmKey") && shown.contains("OTHER"));
        assert!(!shown.contains("sk-secret-value"));
    }

    #[test]
    fn reading_an_env_file_refuses_a_large_or_binary_file() {
        let tmp = super::super::test_dir("env-file");
        let good = tmp.join("hub.env");
        std::fs::write(&good, "HUB_LLM_KIND=ollama\n").unwrap();
        let got = read_env_file(&good).unwrap();
        assert_eq!(
            got.values.get(&Field::LlmKind).map(String::as_str),
            Some("ollama")
        );
        let big = tmp.join("big.env");
        std::fs::write(&big, vec![b'#'; ENV_FILE_MAX as usize + 1]).unwrap();
        assert_eq!(read_env_file(&big).unwrap_err().code, "ENV_FILE");
        let binary = tmp.join("binary.env");
        std::fs::write(&binary, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(read_env_file(&binary).unwrap_err().code, "ENV_FILE");
        assert_eq!(
            read_env_file(&tmp.join("missing.env")).unwrap_err().code,
            "ENV_FILE"
        );
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn the_key_check_runs_with_the_drafted_model_settings_and_the_saved_key() {
        let mut saved = sample();
        saved.values.insert(Field::LlmKey, "sk-saved-key".into());
        saved
            .values
            .insert(Field::LlmModelClassify, "old-model".into());
        saved.values.insert(Field::SerperKey, "serper-key".into());
        let change = Change {
            values: [
                (Field::LlmKind, "anthropic".to_string()),
                (Field::LlmBaseUrl, String::new()),
                (Field::LlmKey, String::new()),
                (Field::LlmModelClassify, "new-model".into()),
            ]
            .into_iter()
            .collect(),
            clear: vec![],
            admins: None,
        };
        let env = llm_check_env(&llm_candidate(&saved, &change));
        assert_eq!(lookup(&env, "HUB_LLM_KIND"), Some("anthropic"));
        assert_eq!(lookup(&env, "HUB_LLM_API_KEY"), Some("sk-saved-key"));
        assert_eq!(lookup(&env, "HUB_LLM_MODEL_CLASSIFY"), Some("new-model"));
        assert_eq!(lookup(&env, "HUB_LLM_BASE_URL"), None);
        assert_eq!(lookup(&env, "NODE_ENV"), Some("production"));
        for other in [
            "HUB_YOUTUBE_API_KEY",
            "HUB_SERPER_API_KEY",
            "HUB_SYSTEM_ADMINS",
            "HUB_LLM_ALLOWED_HOSTS",
            "DATABASE_URL",
        ] {
            assert_eq!(lookup(&env, other), None, "{other}");
        }

        let typed = Change {
            values: [(Field::LlmKey, " sk-typed ".to_string())]
                .into_iter()
                .collect(),
            clear: vec![],
            admins: None,
        };
        let env = llm_check_env(&llm_candidate(&saved, &typed));
        assert_eq!(lookup(&env, "HUB_LLM_API_KEY"), Some("sk-typed"));
        let cleared = Change {
            values: BTreeMap::new(),
            clear: vec![Field::LlmKey],
            admins: None,
        };
        let env = llm_check_env(&llm_candidate(&saved, &cleared));
        assert_eq!(lookup(&env, "HUB_LLM_API_KEY"), None);
    }

    #[test]
    fn the_key_check_answer_is_read_from_the_output_only() {
        let warning = "(node:1) ExperimentalWarning: SQLite is an experimental feature\n";
        let ok = read_key_check(Some(&exited(0, "{\"ok\":true}\n", warning)));
        assert_eq!(
            ok,
            KeyCheck {
                ok: true,
                code: None
            }
        );
        let auth = read_key_check(Some(&exited(
            1,
            "{\"ok\":false,\"code\":\"AUTH\"}\n",
            warning,
        )));
        assert_eq!(auth, KeyCheck::failed(KeyProblem::Auth));
        for (code, problem) in [
            ("BLOCKED", KeyProblem::Blocked),
            ("TIMEOUT", KeyProblem::Timeout),
            ("UNREACHABLE", KeyProblem::Unreachable),
            ("CONFIG", KeyProblem::Config),
            ("FAILED", KeyProblem::Failed),
        ] {
            let out = exited(1, &format!("{{\"ok\":false,\"code\":\"{code}\"}}"), "");
            assert_eq!(read_key_check(Some(&out)), KeyCheck::failed(problem));
        }
    }

    #[test]
    fn a_key_check_that_ends_late_or_unclear_is_no_success() {
        assert_eq!(read_key_check(None), KeyCheck::failed(KeyProblem::Timeout));
        let failed = KeyCheck::failed(KeyProblem::Failed);
        for out in [
            exited(1, "{\"ok\":true}", ""),
            exited(0, "{\"ok\":false,\"code\":\"AUTH\"}", ""),
            exited(0, "{\"ok\":true,\"code\":\"AUTH\"}", ""),
            exited(1, "{\"ok\":false}", ""),
            exited(1, "{\"ok\":false,\"code\":\"NEW\"}", ""),
            exited(2, "", "Error: Cannot find module"),
            Captured {
                code: None,
                stdout: String::new(),
                stderr: String::new(),
            },
        ] {
            assert_eq!(read_key_check(Some(&out)), failed, "{:?}", out.code);
        }
    }

    #[test]
    fn a_key_check_answer_goes_to_the_window_as_the_hub_wrote_it() {
        assert_eq!(
            serde_json::to_string(&KeyCheck {
                ok: true,
                code: None
            })
            .unwrap(),
            "{\"ok\":true}"
        );
        assert_eq!(
            serde_json::to_string(&KeyCheck::failed(KeyProblem::Unreachable)).unwrap(),
            "{\"ok\":false,\"code\":\"UNREACHABLE\"}"
        );
    }
}
