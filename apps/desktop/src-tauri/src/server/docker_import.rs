//! Moving a Docker install of Gomfeed into this app. Its database comes as the dump `docker compose exec
//! -T postgres pg_dump -Fc --username=postgres hub` writes, its keys and settings as its `.env`: the
//! encryption key reads the secrets stored in that data, the sign-in secret keeps its sessions, and its
//! integrations become this server's. Only names ever go back to the window.
use super::backup::Config;
use super::integrations::{self, Integrations};
use super::{ServerError, base_env, run_captured};
use crate::process::{self, Job};
use base64::Engine;
use std::fmt;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

const KEK_VAR: &str = "HUB_KEK";
const KEK_FILE_VAR: &str = "HUB_KEK_FILE";
const AUTH_VAR: &str = "BETTER_AUTH_SECRET";
/// Most bytes read from the file `HUB_KEK_FILE` names: a key in base64 is 44.
const KEK_FILE_MAX: u64 = 4 * 1024;
/// How long reading the migrations out of a dump may take: it reads through the whole file.
const LIST_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MIGRATIONS_TABLE: &str = "__drizzle_migrations";

/// The keys and settings of a Docker install's `.env`. Debug names nothing: it holds keys.
pub struct DockerEnv {
    vars: Vec<(String, String)>,
    hub_kek: String,
    auth_secret: String,
}

impl fmt::Debug for DockerEnv {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DockerEnv([redacted])")
    }
}

fn keys_error(why: &str) -> ServerError {
    ServerError::new("DOCKER_KEYS", why)
}

impl DockerEnv {
    /// The keys and settings in `env`, the text of a `.env` file. When it takes its encryption key from
    /// a file (`HUB_KEK_FILE`), `kek_file` is that file's text. Fails before anything changes when a key
    /// is missing or not valid: the data would not be readable without it.
    pub fn parse(env: &str, kek_file: Option<&str>) -> Result<Self, ServerError> {
        let vars = integrations::env_vars(env);
        let var = |name: &str| {
            vars.iter()
                .rev()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.as_str())
                .filter(|v| !v.is_empty())
        };
        let hub_kek = match (var(KEK_VAR), var(KEK_FILE_VAR), kek_file) {
            (Some(kek), _, _) => kek.to_string(),
            (None, Some(_), Some(text)) => text.trim().to_string(),
            (None, Some(file), None) => {
                return Err(ServerError::new(
                    "DOCKER_KEK_FILE",
                    &format!("the .env takes its encryption key from {file}: choose that file too"),
                ));
            }
            (None, None, _) => {
                return Err(keys_error("the .env has no encryption key (HUB_KEK)"));
            }
        };
        let decoded = base64::engine::general_purpose::STANDARD.decode(&hub_kek);
        if decoded.map(|k| k.len()) != Ok(32) {
            return Err(keys_error(
                "the encryption key (HUB_KEK) is not 32 bytes in base64",
            ));
        }
        let auth_secret = var(AUTH_VAR)
            .ok_or_else(|| keys_error("the .env has no sign-in secret (BETTER_AUTH_SECRET)"))?
            .to_string();
        Ok(Self {
            vars,
            hub_kek,
            auth_secret,
        })
    }

    /// The file the `.env` takes its encryption key from, when the key is not in it.
    pub fn kek_file_named(env: &str) -> Option<String> {
        let vars = integrations::env_vars(env);
        let set = |name: &str| vars.iter().any(|(n, v)| n == name && !v.is_empty());
        if set(KEK_VAR) {
            return None;
        }
        vars.into_iter()
            .rev()
            .find(|(n, v)| n == KEK_FILE_VAR && !v.is_empty())
            .map(|(_, v)| v)
    }

    /// The variables taken as this server's settings, by name.
    pub fn settings(&self) -> Vec<String> {
        let taken = Integrations::default().with_env(&self.vars);
        let mut names: Vec<String> = taken.values.keys().map(|f| f.var().to_string()).collect();
        if !taken.admins.is_empty() {
            names.push(integrations::ADMINS_VAR.to_string());
        }
        names
    }

    /// The configuration the server takes from this install: its keys, and `current` settings with the
    /// `.env`'s put over them.
    pub fn config(&self, current: &Integrations) -> Config {
        Config {
            hub_kek: self.hub_kek.clone(),
            auth_secret: self.auth_secret.clone(),
            integrations: current.with_env(&self.vars),
        }
    }
}

/// The text of the file `HUB_KEK_FILE` names, chosen on this computer.
pub fn read_kek_file(path: &Path) -> Result<String, ServerError> {
    let failed = |why: String| {
        ServerError::new(
            "DOCKER_KEYS",
            &format!("the key file {}: {why}", path.display()),
        )
    };
    let file = std::fs::File::open(path).map_err(|e| failed(e.to_string()))?;
    let mut bytes = Vec::new();
    file.take(KEK_FILE_MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| failed(e.to_string()))?;
    if bytes.len() as u64 > KEK_FILE_MAX {
        return Err(failed("too large to be a key".into()));
    }
    String::from_utf8(bytes).map_err(|_| failed("not a text file".into()))
}

/// Refuses a dump this server cannot take, before anything stops: one `pg_restore` cannot read, one
/// with no Gomfeed database in it, or one from a newer server (its migrations go past `payload`'s,
/// which would then run on a schema it does not know).
pub fn check_dump(
    pg_restore: &Path,
    dump: &Path,
    payload: &Path,
    job: &Job,
) -> Result<(), ServerError> {
    let mut cmd = process::command(pg_restore);
    cmd.env_clear()
        .envs(base_env(None))
        .args(["--data-only", "--schema=drizzle"])
        .arg(format!("--table={MIGRATIONS_TABLE}"))
        .args(["--file=-"])
        .arg(dump);
    let corrupt = || {
        ServerError::new(
            "BACKUP_CORRUPT",
            "this file is not a readable database dump",
        )
    };
    let out = match run_captured(cmd, job, LIST_TIMEOUT) {
        Ok(Some(out)) if out.code == Some(0) => out,
        Ok(_) => return Err(corrupt()),
        Err(e) => return Err(ServerError::io("read the dump", e)),
    };
    let newest = newest_in_copy(&out.stdout)
        .ok_or_else(|| ServerError::new("BACKUP_CORRUPT", "this dump holds no Gomfeed database"))?;
    if newest_in_payload(payload).is_some_and(|known| newest > known) {
        return Err(ServerError::new(
            "BACKUP_NEWER",
            "this dump comes from a newer Gomfeed server: update first",
        ));
    }
    Ok(())
}

/// The newest migration (its `created_at`, in ms) in the `COPY` of the migrations table that
/// `pg_restore --data-only` prints; None when the table is not there.
fn newest_in_copy(sql: &str) -> Option<i64> {
    let mut lines = sql.lines();
    let header =
        lines.find(|l| l.starts_with("COPY ") && l.contains(&format!("{MIGRATIONS_TABLE} (")))?;
    let columns = header.split_once('(')?.1.split_once(')')?.0;
    let at = columns
        .split(',')
        .position(|c| c.trim().trim_matches('"') == "created_at")?;
    let mut newest: Option<i64> = None;
    for line in lines.take_while(|l| *l != "\\.") {
        if let Some(when) = line.split('\t').nth(at).and_then(|v| v.parse::<i64>().ok()) {
            newest = Some(newest.map_or(when, |n| n.max(when)));
        }
    }
    // A table with no rows ran no migration: a database the hub never set up.
    newest
}

/// The newest migration the server in `payload` knows (its `when`, in ms).
fn newest_in_payload(payload: &Path) -> Option<i64> {
    let journal = payload
        .join("hub")
        .join("drizzle")
        .join("meta")
        .join("_journal.json");
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(journal).ok()?).ok()?;
    json.get("entries")?
        .as_array()?
        .iter()
        .filter_map(|e| e.get("when")?.as_i64())
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEK: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

    #[test]
    fn takes_the_keys_and_settings_of_a_docker_env() {
        let env = format!(
            "# Docker\nHUB_KEK={KEK}\nBETTER_AUTH_SECRET='a secret'\nHUB_LLM_KIND=ollama\nPOSTGRES_PASSWORD=x\n\
             HUB_SYSTEM_ADMINS=0B6F3F5E-2B1A-4C1E-9A7D-1F2E3D4C5B6A,not-an-id\n"
        );
        let docker = DockerEnv::parse(&env, None).unwrap();
        assert_eq!(docker.settings(), ["HUB_LLM_KIND", "HUB_SYSTEM_ADMINS"]);
        let current = Integrations {
            admins: vec!["7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f".into()],
            ..Integrations::default()
        };
        let config = docker.config(&current);
        assert_eq!(config.hub_kek, KEK);
        assert_eq!(config.auth_secret, "a secret");
        assert_eq!(
            config.integrations.admins,
            ["0b6f3f5e-2b1a-4c1e-9a7d-1f2e3d4c5b6a"]
        );
        assert_eq!(format!("{docker:?}"), "DockerEnv([redacted])");
        assert!(!format!("{config:?}").contains(KEK));
    }

    #[test]
    fn takes_the_key_from_the_file_the_env_names() {
        let env = "HUB_KEK_FILE=/run/secrets/hub_kek\nBETTER_AUTH_SECRET=s\n";
        assert_eq!(
            DockerEnv::kek_file_named(env).as_deref(),
            Some("/run/secrets/hub_kek")
        );
        let missing = DockerEnv::parse(env, None).unwrap_err();
        assert_eq!(missing.code, "DOCKER_KEK_FILE");
        let docker = DockerEnv::parse(env, Some(&format!("{KEK}\n"))).unwrap();
        assert_eq!(docker.config(&Integrations::default()).hub_kek, KEK);
        assert_eq!(
            DockerEnv::kek_file_named(&format!("HUB_KEK={KEK}\n{env}")),
            None
        );
    }

    #[test]
    fn refuses_an_env_without_valid_keys() {
        let no_kek = DockerEnv::parse("BETTER_AUTH_SECRET=s\n", None).unwrap_err();
        assert_eq!(no_kek.code, "DOCKER_KEYS");
        let short = DockerEnv::parse("HUB_KEK=c2hvcnQ=\nBETTER_AUTH_SECRET=s\n", None).unwrap_err();
        assert_eq!(short.code, "DOCKER_KEYS");
        let no_auth =
            DockerEnv::parse(&format!("HUB_KEK={KEK}\nBETTER_AUTH_SECRET=\n"), None).unwrap_err();
        assert_eq!(no_auth.code, "DOCKER_KEYS");
        let bad_file =
            DockerEnv::parse("HUB_KEK_FILE=/k\nBETTER_AUTH_SECRET=s\n", Some("nope")).unwrap_err();
        assert_eq!(bad_file.code, "DOCKER_KEYS");
        for e in [no_kek, short, no_auth, bad_file] {
            assert!(!e.message.contains(KEK));
        }
    }

    #[test]
    fn reads_the_newest_migration_a_dump_ran() {
        let sql = "--\n-- Data for Name: __drizzle_migrations\n--\n\n\
                   COPY drizzle.__drizzle_migrations (id, hash, created_at) FROM stdin;\n\
                   1\tabc\t1796731501805\n2\tdef\t1796824188102\n\\.\n\n";
        assert_eq!(newest_in_copy(sql), Some(1796824188102));
        let empty = "COPY drizzle.__drizzle_migrations (id, hash, created_at) FROM stdin;\n\\.\n";
        assert_eq!(newest_in_copy(empty), None);
        assert_eq!(newest_in_copy("-- nothing\n"), None);
    }

    #[test]
    fn reads_the_newest_migration_a_payload_knows() {
        let tmp = super::super::test_dir("docker-journal");
        let meta = tmp.join("hub").join("drizzle").join("meta");
        std::fs::create_dir_all(&meta).unwrap();
        std::fs::write(
            meta.join("_journal.json"),
            r#"{"entries":[{"idx":0,"when":10},{"idx":1,"when":30},{"idx":2,"when":20}]}"#,
        )
        .unwrap();
        assert_eq!(newest_in_payload(&tmp), Some(30));
        assert_eq!(newest_in_payload(&tmp.join("none")), None);
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
