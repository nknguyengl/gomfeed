//! The diagnostic bundle: one zip a person saves where they choose and passes on themselves when they
//! ask for help. The app never sends it anywhere.
//!
//! It holds only what is listed here, never a whole file or table: the versions and the system, the
//! agent's own checks, log lines put together again from their known parts (`lines`), and on a server
//! the state of its services and how reading goes per account, under stand-in names. No post, lead,
//! comment or message, and no name, address or key. A part that cannot be read is named in the
//! manifest and the rest is still written.
pub mod lines;

use crate::agent_logs;
use crate::app::{self, App, UiError};
use crate::cli::{AgentStatus, Cli, CliError, Doctor};
use crate::engine;
use crate::host;
use crate::member;
use crate::server::bundle::private_file;
use crate::server::diagnostic_facts::Facts;
use crate::server::logs::{self, BundleMask, MAX_LINES, Mask, Source};
use crate::server::{self, ServerError, payload};
use crate::wizard::blocking;
use lines::{Profiles, is_error_code};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// The version of the bundle's layout.
const FORMAT: u32 = 1;
const EXTENSION: &str = "zip";

/// What a bundle can lack, as the window names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    AgentStatus,
    Doctor,
    AgentLog,
    HubLog,
    WebLog,
    PostgresLog,
    SupervisorLog,
    Accounts,
    FailedReads,
}

/// A part left out, or not whole, and why as a code: an error's words may name a file or a person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Missing {
    part: Part,
    reason: String,
}

/// What the agent's side of this computer says.
struct AgentFacts {
    status: Result<AgentStatus, CliError>,
    doctor: Result<Doctor, CliError>,
    logs: Option<PathBuf>,
}

/// What the server's side says.
struct ServerFacts {
    logs: PathBuf,
    status: server::Status,
    version: Option<String>,
    database: Facts,
}

/// Who uses this computer, all of it hidden from the bundle.
#[derive(Default)]
struct Owner {
    home: Option<PathBuf>,
    /// The sign-in name and the computer's.
    names: Vec<String>,
}

impl Owner {
    fn here() -> Self {
        let home = member::home_dir();
        let mut names: Vec<String> = ["USER", "LOGNAME", "USERNAME", "COMPUTERNAME"]
            .iter()
            .filter_map(|var| std::env::var(var).ok())
            .collect();
        if let Some(name) = home.as_deref().and_then(Path::file_name) {
            names.push(name.to_string_lossy().into_owned());
        }
        if let Some(host) = sysinfo::System::host_name() {
            // `name.local` is also just `name`.
            names.extend(host.split('.').next().map(str::to_string));
            names.push(host);
        }
        Self { home, names }
    }
}

struct Contents {
    files: Vec<(&'static str, Vec<u8>)>,
    missing: Vec<Missing>,
}

/// Puts the bundle together. `agent` is none on a server whose computer has no agent, which is not a
/// part missing; `server` is none for the agent's window.
fn contents(
    app_version: &str,
    created_at: &str,
    owner: Owner,
    keys: Mask,
    agent: Option<&AgentFacts>,
    server: Option<&ServerFacts>,
) -> Contents {
    let mut out = Contents {
        files: Vec::new(),
        missing: Vec::new(),
    };
    let mut dropped: BTreeMap<&'static str, usize> = BTreeMap::new();
    let accounts = server.map(|s| &s.database.accounts);
    let mut names = owner.names;
    if let Some(Ok(accounts)) = accounts {
        names.extend(accounts.names.iter().cloned());
    }
    let mask = BundleMask::new(keys, owner.home.as_deref(), names);

    if let Some(agent) = agent {
        let status = agent.status.as_ref();
        if let Err(e) = status {
            out.lacks(Part::AgentStatus, &e.code);
        }
        let listed = status.map(|s| s.profiles.as_slice()).unwrap_or_default();
        let logins = agent.doctor.as_ref().map(|d| d.profiles.as_slice());
        let mut profiles = Profiles::new(
            listed
                .iter()
                .map(|p| p.name.clone())
                .chain(logins.unwrap_or_default().iter().map(|p| p.name.clone())),
        );
        match agent.logs.as_deref().map(agent_logs::unmasked) {
            Some((all, unreadable)) => {
                if unreadable {
                    out.lacks(Part::AgentLog, "UNREADABLE");
                }
                if all.is_empty() {
                    if !unreadable {
                        out.lacks(Part::AgentLog, "NO_LOG");
                    }
                } else {
                    let known = all.iter().map(|l| {
                        let from = if l.source == Source::Launcher {
                            "launcher"
                        } else {
                            "agent"
                        };
                        lines::known(l, &mut profiles).map(|line| format!("{line} [{from}]"))
                    });
                    out.log(
                        "logs/agent.txt",
                        "agent",
                        known.collect(),
                        &mask,
                        &mut dropped,
                    );
                }
            }
            None => out.lacks(Part::AgentLog, "NO_LOG"),
        }
        match &agent.doctor {
            Ok(doctor) => out.json("doctor.json", &checks(doctor, &mut profiles, mask)),
            Err(e) => out.lacks(Part::Doctor, &e.code),
        }
    }

    if let Some(server) = server {
        out.server(server, &mut dropped);
    }

    let version = |v: Option<&str>| v.filter(|v| lines::is_version(v)).map(str::to_string);
    let agent_version = agent.and_then(|a| a.status.as_ref().ok());
    let manifest = json!({
        "format": FORMAT,
        "kind": if server.is_some() { "server" } else { "agent" },
        "created_at": created_at,
        "app_version": app_version,
        "agent_version": version(agent_version.map(|s| s.version.as_str())),
        "server_version": version(server.and_then(|s| s.version.as_deref())),
        "agent_installed": agent.is_some_and(|a| {
            !matches!(&a.status, Err(e) if e.code == NOT_INSTALLED)
        }),
        "os": std::env::consts::OS,
        "os_version": sysinfo::System::os_version(),
        "arch": std::env::consts::ARCH,
        "missing": &out.missing,
        // No list of names was there to hide; nothing written depends on it.
        "names_unavailable": !matches!(accounts, Some(Ok(_))),
        // Lines no known sentence matched, by log. They are counted, never written.
        "dropped_lines": dropped,
    });
    out.json("manifest.json", &manifest);
    out
}

impl Contents {
    fn lacks(&mut self, part: Part, reason: &str) {
        let reason = if is_error_code(reason) {
            reason
        } else {
            "OTHER"
        };
        self.missing.push(Missing {
            part,
            reason: reason.to_string(),
        });
    }

    fn json(&mut self, name: &'static str, value: &Value) {
        let mut text = format!("{value:#}");
        text.push('\n');
        self.files.push((name, text.into_bytes()));
    }

    /// The newest known lines of a log; the others are counted.
    fn log(
        &mut self,
        name: &'static str,
        source: &'static str,
        lines: Vec<Option<String>>,
        mask: &BundleMask,
        dropped: &mut BTreeMap<&'static str, usize>,
    ) {
        dropped.insert(source, lines.iter().filter(|l| l.is_none()).count());
        let known: Vec<String> = lines.into_iter().flatten().collect();
        let mut text = String::new();
        for line in &known[known.len().saturating_sub(MAX_LINES)..] {
            // The words are this app's own, so only shapes are hidden: a member called "Job" must not
            // take the word out of every line.
            text.push_str(&mask.shapes(line));
            text.push('\n');
        }
        self.files.push((name, text.into_bytes()));
    }

    fn server(&mut self, server: &ServerFacts, dropped: &mut BTreeMap<&'static str, usize>) {
        let mask = BundleMask::new(Mask::new([]), None, []);
        for (source, part, name, file) in [
            (Source::Hub, Part::HubLog, "hub", "logs/hub.txt"),
            (Source::Web, Part::WebLog, "web", "logs/web.txt"),
            (
                Source::Postgres,
                Part::PostgresLog,
                "postgres",
                "logs/postgres.txt",
            ),
            (
                Source::Supervisor,
                Part::SupervisorLog,
                "supervisor",
                "logs/supervisor.txt",
            ),
        ] {
            let tails = logs::tails(&server.logs, source);
            if tails.unreadable {
                self.lacks(part, "UNREADABLE");
            }
            let mut profiles = Profiles::default();
            let mut all: Vec<Option<String>> = Vec::new();
            for (text, modified) in &tails.texts {
                if matches!(source, Source::Hub | Source::Web) {
                    let raw = text.lines().filter(|l| !l.trim().is_empty());
                    all.extend(raw.map(lines::service));
                } else {
                    let parsed = logs::parse_text(text, source, *modified);
                    all.extend(parsed.iter().map(|l| lines::known(l, &mut profiles)));
                }
            }
            if !all.is_empty() {
                self.log(file, name, all, &mask, dropped);
            } else if !tails.unreadable {
                self.lacks(part, "NO_LOG");
            }
        }

        let status = &server.status;
        self.json(
            "server/services.json",
            &json!({
                "phase": status.phase,
                "postgres": status.postgres,
                "hub": status.hub,
                "web": status.web,
                "error": status.error.as_ref().map(|e| e.code.as_str()).filter(|c| is_error_code(c)),
            }),
        );
        match &server.database.accounts {
            Ok(read) => {
                let mut seen: HashMap<&str, usize> = HashMap::new();
                let rows: Vec<Value> = read
                    .accounts
                    .iter()
                    .map(|a| {
                        let n = seen.entry(&a.platform).or_default();
                        *n += 1;
                        json!({
                            "account": format!("{}-{n}", a.platform),
                            "platform": a.platform,
                            "locked_until": a.locked_until,
                            "strikes": a.strikes,
                            "last_error_code": a.last_error_code,
                            "last_error_at": a.last_error_at,
                        })
                    })
                    .collect();
                self.json("server/accounts.json", &rows.into());
            }
            Err(why) => self.lacks(Part::Accounts, why),
        }
        match &server.database.failed_reads {
            Ok(rows) => self.json("server/failed-reads.json", &json!(rows)),
            Err(why) => self.lacks(Part::FailedReads, why),
        }
    }
}

/// The checks `gomfeed doctor` makes (`apps/agent/src/doctor.ts`), besides those of a profile.
const CHECKS: &[&str] = &[
    "install",
    "self-update",
    "config",
    "writes",
    "credentials",
    "hub",
    "chrome",
];

/// The agent's own checks, its Chrome profiles under stand-in names.
fn checks(doctor: &Doctor, profiles: &mut Profiles, mask: BundleMask) -> Value {
    let logins: Vec<Value> = doctor
        .profiles
        .iter()
        .map(|p| {
            let networks = p.networks.as_ref().map(|all| {
                let known = all.iter().filter(|n| lines::is_network(n));
                known.collect::<Vec<_>>()
            });
            json!({
                "profile": profiles.alias(&p.name),
                "window_open": p.window_open,
                "networks": networks,
            })
        })
        .collect();
    let names: Vec<String> = doctor
        .checks
        .iter()
        .map(|check| {
            if CHECKS.contains(&check.name.as_str()) {
                return check.name.clone();
            }
            match check.name.strip_prefix("profile ") {
                Some(rest) => match rest.strip_suffix(" login") {
                    Some(name) => format!("{} login", profiles.alias(name)),
                    None => profiles.alias(rest),
                },
                None => "other".into(),
            }
        })
        .collect();
    let mask = mask.with_names(profiles.stand_ins());
    let checks: Vec<Value> = doctor
        .checks
        .iter()
        .zip(names)
        .map(|(check, name)| {
            json!({ "name": name, "status": check.status, "detail": mask.apply(&check.detail) })
        })
        .collect();
    json!({ "checks": checks, "profiles": logins })
}

/// Writes the zip next to `out` and gives it its name once it is whole, so a failure leaves neither
/// half a file nor a lost older one.
fn write_zip(out: &Path, files: &[(&'static str, Vec<u8>)], at: &jiff::Zoned) -> io::Result<()> {
    let dir = out
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let (file, partial) = private_file(dir, "gomfeed-diagnostics")?;
    let mut options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    // A zip's times have no zone: they are read as the clock on the wall.
    if let Ok(time) = zip::DateTime::from_date_and_time(
        at.year().max(1980) as u16,
        at.month() as u8,
        at.day() as u8,
        at.hour() as u8,
        at.minute() as u8,
        at.second() as u8,
    ) {
        options = options.last_modified_time(time);
    }
    let mut zip = zip::ZipWriter::new(file);
    for (name, bytes) in files {
        zip.start_file(*name, options)?;
        zip.write_all(bytes)?;
    }
    // Closed before the rename: Windows does not rename an open file.
    zip.finish()?.sync_all()?;
    std::fs::rename(partial.path(), out)
}

const NOT_INSTALLED: &str = "AGENT_NOT_INSTALLED";

/// Asks the agent on this computer. Doctor is asked even when the agent is logged out, which is often
/// what is wrong, and its failure is a reason.
fn agent_facts(app: &App) -> AgentFacts {
    let Some(located) = engine::locate_here() else {
        let absent = || CliError::new(NOT_INSTALLED, "the agent is not installed");
        return AgentFacts {
            status: Err(absent()),
            doctor: Err(absent()),
            logs: app::agent_logs_dir(None),
        };
    };
    ask(&app.cli(&located))
}

fn ask(cli: &Cli) -> AgentFacts {
    let status = cli.status();
    AgentFacts {
        logs: app::agent_logs_dir(status.as_ref().ok()),
        doctor: cli.doctor(),
        status,
    }
}

/// What the window says once the file is there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Saved {
    pub missing: Vec<Part>,
}

/// Where each window saved its last bundle, by the window's label. Kept here: a window names no path.
static SAVED: Mutex<BTreeMap<String, PathBuf>> = Mutex::new(BTreeMap::new());

fn failed(what: &str) -> UiError {
    UiError::from(&ServerError::new("DIAGNOSTICS", what))
}

/// Asks where to save, then builds and writes the bundle. None when the dialog was closed.
fn save(
    handle: &AppHandle,
    window: &str,
    build: impl FnOnce(&str) -> Contents,
) -> Result<Option<Saved>, UiError> {
    let now = jiff::Zoned::now();
    let Some(picked) = handle
        .dialog()
        .file()
        .set_file_name(file_name(&now))
        .add_filter("Zip", &[EXTENSION])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| failed(&e.to_string()))?;
    let contents = build(&now.timestamp().to_string());
    write_zip(&path, &contents.files, &now).map_err(|e| failed(&e.to_string()))?;
    SAVED.lock().unwrap().insert(window.to_string(), path);
    let mut missing: Vec<Part> = contents.missing.iter().map(|m| m.part).collect();
    missing.dedup();
    Ok(Some(Saved { missing }))
}

/// `gomfeed-chan-doan-2026-12-24.zip`: the same name in both languages, so support knows the file.
fn file_name(now: &jiff::Zoned) -> String {
    format!("gomfeed-chan-doan-{}.{EXTENSION}", now.date())
}

/// Saves what helps with a problem of the agent on this computer.
#[tauri::command]
pub async fn save_agent_diagnostics(
    handle: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<App>>,
) -> Result<Option<Saved>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        save(&handle, window.label(), |at| {
            let agent = agent_facts(&app);
            contents(
                &app.app_version,
                at,
                Owner::here(),
                Mask::new([]),
                Some(&agent),
                None,
            )
        })
    })
    .await
}

/// Saves what helps with a problem of the server on this computer, and of its agent when it has one.
#[tauri::command]
pub async fn save_server_diagnostics(
    handle: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<App>>,
) -> Result<Option<Saved>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let sup = app
            .server
            .clone()
            .ok_or_else(|| UiError::from(&host::unavailable(&app)))?;
        save(&handle, window.label(), |at| {
            let agent = engine::locate_here().map(|_| agent_facts(&app));
            let server = ServerFacts {
                logs: sup.paths().logs(),
                status: sup.status(),
                version: payload::current_version(sup.paths()),
                database: sup.diagnostic_facts(),
            };
            let keys = Mask::for_server(sup.paths());
            contents(
                &app.app_version,
                at,
                Owner::here(),
                keys,
                agent.as_ref(),
                Some(&server),
            )
        })
    })
    .await
}

/// Shows the bundle this window saved last in Finder or Explorer.
#[tauri::command]
pub fn reveal_diagnostics(window: WebviewWindow) -> Result<(), UiError> {
    let saved = SAVED.lock().unwrap().get(window.label()).cloned();
    match saved {
        Some(path) if path.is_file() => app::reveal_file(&path),
        Some(path) => app::open_folder(path.parent().unwrap_or(&path)),
        None => return Err(failed("nothing was saved yet")),
    }
    Ok(())
}

#[cfg(test)]
mod tests;
