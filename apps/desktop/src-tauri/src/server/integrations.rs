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
const ADMINS_VAR: &str = "HUB_SYSTEM_ADMINS";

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
    Field::ALL.iter().find(|f| f.var() == var).map(|f| {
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
}
