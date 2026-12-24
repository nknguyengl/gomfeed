//! What the diagnostic bundle reads from the database: how each social account's reading goes, the
//! last failed reads, and the names the bundle must hide. Only these columns, in a read-only session
//! that gives up after a few seconds. A failure is a code: what `psql` says may quote a value.
use super::{Supervisor, backup};
use crate::diagnostics::lines::is_error_code;
use crate::process;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

/// Set on the session itself, so it holds whatever the query says.
const SESSION: [(&str, &str); 3] = [
    (
        "PGOPTIONS",
        "-c default_transaction_read_only=on -c statement_timeout=5000 -c timezone=UTC",
    ),
    ("PGCLIENTENCODING", "UTF8"),
    ("PGCONNECT_TIMEOUT", "5"),
];
/// Past the statement's own limit: the connection, and `psql` itself.
const DEADLINE: Duration = Duration::from_secs(15);
/// The supervisor holds the running server while it checks its services.
const LOCK_WAIT: Duration = Duration::from_secs(5);

const ACCOUNTS: &str = r#"select json_build_object(
  'accounts', (select coalesce(json_agg(json_build_object(
      'platform', a.platform, 'locked_until', h.locked_until, 'strikes', coalesce(h.strikes, 0),
      'last_error_code', h.last_error_code, 'last_error_at', h.last_error_at
    ) order by a.created_at, a.id), '[]'::json)
    from social_accounts a left join account_health h on h.social_account_id = a.id),
  'names', (select coalesce(json_agg(distinct n), '[]'::json) from (
      select handle from social_accounts union all select label from social_accounts
      union all select profile from social_accounts
      union all select name from "user" union all select email from "user"
      union all select name from organization union all select display from member_links
    ) t(n) where n is not null))"#;

const FAILED_READS: &str = r#"select coalesce(json_agg(json_build_object(
    'channel', channel, 'error_code', error_code, 'finished_at', finished_at)
    order by finished_at desc), '[]'::json)
  from (select s.channel, r.error_code, r.finished_at
    from runs r join sources s on s.id = r.source_id
    where r.error_code is not null and r.finished_at is not null
    order by r.finished_at desc limit 50) t"#;

/// One social account's reading, without which account it is.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct AccountHealth {
    pub platform: String,
    pub locked_until: Option<String>,
    pub strikes: i64,
    pub last_error_code: Option<String>,
    pub last_error_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Accounts {
    /// In the order they were added.
    pub accounts: Vec<AccountHealth>,
    /// Handles, labels and profiles of the accounts, names and emails of the members, workspace names.
    pub names: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct FailedRead {
    pub channel: String,
    pub error_code: String,
    pub finished_at: String,
}

/// Why the database could not be read, as a code.
pub type Reason = &'static str;

/// What the bundle takes from the database.
#[derive(Debug)]
pub struct Facts {
    pub accounts: Result<Accounts, Reason>,
    pub failed_reads: Result<Vec<FailedRead>, Reason>,
}

impl Supervisor {
    pub fn diagnostic_facts(&self) -> Facts {
        match self.psql_for([ACCOUNTS, FAILED_READS]) {
            Ok([accounts, failed]) => Facts {
                accounts: ask(accounts).and_then(|out| read_accounts(&out)),
                failed_reads: ask(failed).and_then(|out| read_failed(&out)),
            },
            Err(why) => Facts {
                accounts: Err(why),
                failed_reads: Err(why),
            },
        }
    }

    /// One `psql` per query against the running database; the supervisor is not held while they run.
    fn psql_for<const N: usize>(&self, queries: [&str; N]) -> Result<[Command; N], Reason> {
        let started = Instant::now();
        let guard = loop {
            if let Ok(guard) = self.running.try_lock() {
                break guard;
            }
            if started.elapsed() >= LOCK_WAIT {
                return Err("BUSY");
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let run = guard.as_ref().ok_or("NOT_RUNNING")?;
        Ok(queries.map(|query| {
            let mut cmd = backup::psql(&run.pg, &run.secrets, run.pg_port, "hub");
            cmd.envs(SESSION).args(["-At", "-c", query]);
            cmd
        }))
    }
}

fn ask(cmd: Command) -> Result<String, Reason> {
    let out = process::run(cmd, DEADLINE, |_| {}, |_, _| {}).map_err(|_| "TOOL_FAILED")?;
    match out.code {
        Some(0) => Ok(out.stdout),
        _ if out.timed_out => Err("TIMEOUT"),
        // psql's own code for a connection it could not make or lost.
        Some(2) => Err("UNREACHABLE"),
        _ => Err("QUERY_FAILED"),
    }
}

static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9_.\-]{0,29}$").unwrap());

/// A value the hub takes from a fixed list; anything else is replaced, never passed on.
fn word(value: String) -> String {
    if WORD.is_match(&value) {
        value
    } else {
        "other".into()
    }
}

fn code(value: String) -> String {
    if is_error_code(&value) {
        value
    } else {
        "OTHER".into()
    }
}

fn time(value: Option<String>) -> Option<String> {
    let at: jiff::Timestamp = value?.parse().ok()?;
    Some(at.to_string())
}

fn read_accounts(out: &str) -> Result<Accounts, Reason> {
    let mut read: Accounts = serde_json::from_str(out.trim()).map_err(|_| "BAD_OUTPUT")?;
    for account in &mut read.accounts {
        account.platform = word(std::mem::take(&mut account.platform));
        account.locked_until = time(account.locked_until.take());
        account.last_error_code = account.last_error_code.take().map(code);
        account.last_error_at = time(account.last_error_at.take());
    }
    Ok(read)
}

fn read_failed(out: &str) -> Result<Vec<FailedRead>, Reason> {
    let read: Vec<FailedRead> = serde_json::from_str(out.trim()).map_err(|_| "BAD_OUTPUT")?;
    Ok(read
        .into_iter()
        .filter_map(|r| {
            Some(FailedRead {
                channel: word(r.channel),
                error_code: code(r.error_code),
                finished_at: time(Some(r.finished_at))?,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::{Paths, test_dir};

    #[test]
    fn reads_what_the_queries_return() {
        let read = read_accounts(
            r#"{"accounts" : [{"platform" : "facebook", "locked_until" : "2026-12-24T09:00:00.5+00:00", "strikes" : 2, "last_error_code" : "CHECKPOINT", "last_error_at" : "2026-12-24T07:00:00+00:00"},
            {"platform" : "Lan's page", "locked_until" : null, "strikes" : 0, "last_error_code" : "said Lan", "last_error_at" : "soon"}], "names" : ["Lan", "lan.shop"]}
"#,
        )
        .unwrap();
        assert_eq!(read.names, ["Lan", "lan.shop"]);
        assert_eq!(
            read.accounts,
            [
                AccountHealth {
                    platform: "facebook".into(),
                    locked_until: Some("2026-12-24T09:00:00.5Z".into()),
                    strikes: 2,
                    last_error_code: Some("CHECKPOINT".into()),
                    last_error_at: Some("2026-12-24T07:00:00Z".into()),
                },
                AccountHealth {
                    platform: "other".into(),
                    locked_until: None,
                    strikes: 0,
                    last_error_code: Some("OTHER".into()),
                    last_error_at: None,
                },
            ]
        );
        let failed = read_failed(
            r#"[{"channel":"facebook","error_code":"TIMEOUT","finished_at":"2026-12-24T07:00:00+00:00"},
            {"channel":"a group","error_code":"said so","finished_at":"2026-12-24T06:00:00+00:00"}]"#,
        )
        .unwrap();
        assert_eq!(failed.len(), 2);
        assert_eq!(failed[0].error_code, "TIMEOUT");
        assert_eq!(failed[1].channel, "other");
        assert_eq!(failed[1].error_code, "OTHER");
        assert_eq!(read_failed("ERROR: x").unwrap_err(), "BAD_OUTPUT");
    }

    #[test]
    fn a_stopped_or_broken_database_is_a_reason_not_an_error() {
        let dir = test_dir("diagnostic-facts");
        let sup = Supervisor::new(Paths::new(dir.clone()), false).unwrap();
        let facts = sup.diagnostic_facts();
        assert_eq!(facts.accounts.unwrap_err(), "NOT_RUNNING");
        assert_eq!(facts.failed_reads.unwrap_err(), "NOT_RUNNING");
        // Marked as running with no Postgres installed.
        sup.pretend_running(4321);
        assert_eq!(sup.diagnostic_facts().accounts.unwrap_err(), "TOOL_FAILED");
        let held = sup.running.lock().unwrap();
        assert_eq!(sup.diagnostic_facts().accounts.unwrap_err(), "BUSY");
        drop(held);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_queries_never_read_a_message_or_an_address() {
        for query in [ACCOUNTS, FAILED_READS] {
            for column in ["error_message", "params", "chat_id", "url"] {
                assert!(!query.contains(column), "{column}");
            }
        }
    }
}
