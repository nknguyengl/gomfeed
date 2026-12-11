//! The hub and the web app: their environment, start, and stop. Both listen on loopback only; the
//! web app is the front door and forwards `/api` to the hub on the fixed port its build names.
use super::{Paths, ServerError, base_env, log};
use crate::process::{self, Job};
use crate::server::integrations::Integrations;
use crate::server::secrets::Secrets;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const EXE: &str = std::env::consts::EXE_SUFFIX;
/// The hub's port, written into the web build's `HUB_URL`: the hub must listen there and nowhere else.
const HUB_PORT_FILE: &str = include_str!("../../../../../packaging/server/hub-port.txt");

pub fn hub_port() -> u16 {
    HUB_PORT_FILE
        .trim()
        .parse()
        .expect("packaging/server/hub-port.txt holds a port")
}

/// The programs of an unpacked payload.
#[derive(Debug, Clone)]
pub struct Layout {
    pub node: PathBuf,
    pub hub: PathBuf,
    pub web: PathBuf,
    pub pg_bin: PathBuf,
}

impl Layout {
    pub fn new(payload: &Path) -> Self {
        Self {
            node: payload.join("node").join(format!("node{EXE}")),
            hub: payload.join("hub"),
            web: payload.join("web"),
            pg_bin: payload.join("postgres").join("bin"),
        }
    }
}

fn db_url(user: &str, password: &str, port: u16) -> String {
    format!("postgres://{user}:{password}@127.0.0.1:{port}/hub")
}

fn native(path: &Path) -> OsString {
    path.as_os_str().to_owned()
}

type Env = Vec<(OsString, OsString)>;

fn env(pairs: &[(&str, OsString)]) -> Env {
    pairs
        .iter()
        .map(|(k, v)| (OsString::from(k), v.clone()))
        .collect()
}

/// `hub prestart`: creates the database and roles, sets the role passwords, runs the migrations.
pub fn prestart_env(layout: &Layout, paths: &Paths, s: &Secrets, pg_port: u16) -> Env {
    let mut out = base_env(Some(&layout.pg_bin));
    out.extend(env(&[
        (
            "HUB_ADMIN_DATABASE_URL",
            db_url("postgres", &s.postgres, pg_port).into(),
        ),
        (
            "MIGRATION_DATABASE_URL",
            db_url("hub_owner", &s.hub_owner, pg_port).into(),
        ),
        ("HUB_APP_PASSWORD", s.hub_app.clone().into()),
        ("HUB_SYSTEM_PASSWORD", s.hub_system.clone().into()),
        ("HUB_BACKUP_DIR", native(&paths.backups())),
    ]));
    out
}

/// `hub backup`: dumps the database into the data folder's backups, as the hub's owner role.
pub fn backup_env(layout: &Layout, paths: &Paths, s: &Secrets, pg_port: u16) -> Env {
    let mut out = base_env(Some(&layout.pg_bin));
    out.extend(env(&[
        (
            "MIGRATION_DATABASE_URL",
            db_url("hub_owner", &s.hub_owner, pg_port).into(),
        ),
        ("HUB_BACKUP_DIR", native(&paths.backups())),
    ]));
    out
}

/// `hub system …` commands, as hub_system.
pub fn system_env(layout: &Layout, s: &Secrets, pg_port: u16) -> Env {
    let mut out = base_env(Some(&layout.pg_bin));
    out.push((
        "SYSTEM_DATABASE_URL".into(),
        db_url("hub_system", &s.hub_system, pg_port).into(),
    ));
    out
}

/// `hub system users reset-link`: hub_system, and the hub's auth secret and URL, so the token is
/// stored as the running hub expects it.
pub fn reset_link_env(layout: &Layout, s: &Secrets, pg_port: u16, auth_url: &str) -> Env {
    let mut out = system_env(layout, s, pg_port);
    out.extend(env(&[
        ("BETTER_AUTH_SECRET", s.auth_secret.clone().into()),
        ("BETTER_AUTH_URL", auth_url.into()),
    ]));
    out
}

/// A command of the hub's CLI (`config check`, `system users list`, …) with `env` only.
pub fn hub_cli_command(layout: &Layout, env: Env, args: &[&str]) -> Command {
    let mut cmd = process::command(&layout.node);
    cmd.arg("dist/cli.js")
        .args(args)
        .current_dir(&layout.hub)
        .env_clear()
        .envs(env);
    cmd
}

pub fn backup_command(layout: &Layout, env: Env, keep_days: u32) -> Command {
    let mut cmd = process::command(&layout.node);
    cmd.arg("dist/cli.js")
        .args(["backup", "--keep-days", &keep_days.to_string()])
        .current_dir(&layout.hub)
        .env_clear()
        .envs(env);
    cmd
}

/// The SQL that creates the hub's roles and their grants on the database, as the payload ships it.
pub fn roles_sql(layout: &Layout) -> PathBuf {
    layout
        .hub
        .join("dist")
        .join("platform")
        .join("db")
        .join("roles.sql")
}

/// The hub's environment. `origin` is the web app on this computer; `public`, the public address while
/// sharing is on, becomes the hub's own origin (its cookies and the links it sends), with this
/// computer's address still allowed to call it. `integrations` adds the services the owner connected.
pub fn hub_env(
    layout: &Layout,
    paths: &Paths,
    s: &Secrets,
    integrations: &Integrations,
    pg_port: u16,
    origin: &str,
    public: Option<&str>,
) -> Env {
    let auth_url = auth_url(origin, public);
    let trusted = match public {
        Some(public) => format!("{public},{origin}"),
        None => origin.to_string(),
    };
    let mut out = base_env(Some(&layout.pg_bin));
    out.extend(env(&[
        (
            "DATABASE_URL",
            db_url("hub_app", &s.hub_app, pg_port).into(),
        ),
        (
            "SYSTEM_DATABASE_URL",
            db_url("hub_system", &s.hub_system, pg_port).into(),
        ),
        ("HUB_KEK", s.hub_kek.clone().into()),
        ("BETTER_AUTH_SECRET", s.auth_secret.clone().into()),
        ("BETTER_AUTH_URL", auth_url.into()),
        ("HUB_TRUSTED_ORIGINS", trusted.into()),
        ("HUB_ARTIFACT_DIR", native(&paths.artifacts())),
        ("HUB_TRUST_PROXY", "loopback".into()),
        ("HUB_WORKSPACE_LLM", "on".into()),
        ("HOST", "127.0.0.1".into()),
        ("PORT", hub_port().to_string().into()),
        ("NODE_ENV", "production".into()),
    ]));
    out.extend(integrations.env());
    out
}

/// Lets the hub take calls from one more origin, such as the web app's address on the local network.
pub fn trust_origin(env: &mut Env, origin: &str) {
    match env
        .iter_mut()
        .rev()
        .find(|(k, _)| k == "HUB_TRUSTED_ORIGINS")
    {
        Some((_, v)) => {
            let mut list = v.clone();
            list.push(",");
            list.push(origin);
            *v = list;
        }
        None => env.push(("HUB_TRUSTED_ORIGINS".into(), origin.into())),
    }
}

/// This computer's address on the local network: the one its default route leaves from. A UDP
/// `connect` only picks the route, nothing is sent. `None` offline.
pub fn lan_address() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// The hub's own origin: the public address while sharing is on, else the web app on this computer.
pub fn auth_url<'a>(origin: &'a str, public: Option<&'a str>) -> &'a str {
    public.unwrap_or(origin)
}

/// The web app's environment. `lan` makes it listen on every interface, so other computers on the
/// network reach it; otherwise only this computer does.
pub fn web_env(web_port: u16, lan: bool) -> Env {
    let mut out = base_env(None);
    out.extend(env(&[
        ("NODE_ENV", "production".into()),
        ("NEXT_TELEMETRY_DISABLED", "1".into()),
        ("HOSTNAME", if lan { "0.0.0.0" } else { "127.0.0.1" }.into()),
        ("PORT", web_port.to_string().into()),
        // The pages read it at run time; the build only bakes it into the `/api` rewrites.
        ("HUB_URL", format!("http://127.0.0.1:{}", hub_port()).into()),
    ]));
    out
}

pub fn prestart_command(layout: &Layout, env: Env) -> Command {
    let mut cmd = process::command(&layout.node);
    cmd.arg("dist/cli.js")
        .arg("prestart")
        .current_dir(&layout.hub)
        .env_clear()
        .envs(env);
    cmd
}

pub fn hub_command(layout: &Layout, env: Env) -> Command {
    let mut cmd = process::command(&layout.node);
    cmd.arg("dist/main.js")
        .current_dir(&layout.hub)
        .env_clear()
        .envs(env);
    cmd
}

pub fn web_command(layout: &Layout, env: Env) -> Command {
    let mut cmd = process::command(&layout.node);
    cmd.arg(Path::new("apps").join("web").join("server.js"))
        .current_dir(&layout.web)
        .env_clear()
        .envs(env);
    cmd
}

/// A long-running child whose output goes to its own rotating log.
pub struct Service {
    child: Child,
    pub log: PathBuf,
}

impl Service {
    pub fn spawn(
        name: &'static str,
        mut cmd: Command,
        job: &Job,
        logs: &Path,
    ) -> Result<Self, ServerError> {
        let path = logs.join(format!("{name}.log"));
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = job
            .spawn(&mut cmd)
            .map_err(|e| ServerError::io(&format!("start the {name}"), e))?;
        let shared = log::shared(&path);
        if let Some(out) = child.stdout.take() {
            log::pump(out, shared.clone());
        }
        if let Some(err) = child.stderr.take() {
            log::pump(err, shared);
        }
        Ok(Self { child, log: path })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// The exit status, once the child has ended.
    pub fn exited(&mut self) -> Option<ExitStatus> {
        self.child.try_wait().ok().flatten()
    }

    /// Asks the child to end (SIGTERM to its group on Unix, which lets the hub drain), waits up to
    /// `grace`, then kills what is left.
    pub fn stop(mut self, grace: Duration) {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(self.child.id() as libc::pid_t), libc::SIGTERM);
        }
        let deadline = Instant::now() + grace;
        while cfg!(unix) && Instant::now() < deadline {
            if self.exited().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        process::kill_tree(self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secrets() -> Secrets {
        Secrets::generate().unwrap()
    }

    fn lookup<'a>(env: &'a Env, key: &str) -> Option<&'a str> {
        env.iter()
            .rev()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| v.to_str())
    }

    #[test]
    fn the_hub_port_is_the_one_the_web_build_names() {
        assert_eq!(hub_port(), 47821);
    }

    #[test]
    fn a_shared_hub_names_the_public_address_and_still_takes_this_computer() {
        let layout = Layout::new(Path::new("/p"));
        let paths = Paths::new("/data");
        let hub = hub_env(
            &layout,
            &paths,
            &secrets(),
            &Integrations::default(),
            5555,
            "http://127.0.0.1:4000",
            Some("https://mini.tail1.ts.net"),
        );
        assert_eq!(
            lookup(&hub, "BETTER_AUTH_URL"),
            Some("https://mini.tail1.ts.net")
        );
        assert_eq!(
            lookup(&hub, "HUB_TRUSTED_ORIGINS"),
            Some("https://mini.tail1.ts.net,http://127.0.0.1:4000")
        );
    }

    #[test]
    fn each_program_gets_only_its_own_credentials() {
        let layout = Layout::new(Path::new("/p"));
        let paths = Paths::new("/data");
        let s = secrets();
        let pre = prestart_env(&layout, &paths, &s, 5555);
        assert_eq!(
            lookup(&pre, "HUB_ADMIN_DATABASE_URL"),
            Some(format!("postgres://postgres:{}@127.0.0.1:5555/hub", s.postgres).as_str())
        );
        assert_eq!(lookup(&pre, "HUB_KEK"), None);

        let hub = hub_env(
            &layout,
            &paths,
            &s,
            &Integrations::default(),
            5555,
            "http://127.0.0.1:4000",
            None,
        );
        assert_eq!(lookup(&hub, "HOST"), Some("127.0.0.1"));
        assert_eq!(lookup(&hub, "PORT"), Some("47821"));
        assert_eq!(lookup(&hub, "HUB_TRUST_PROXY"), Some("loopback"));
        assert_eq!(
            lookup(&hub, "BETTER_AUTH_URL"),
            Some("http://127.0.0.1:4000")
        );
        assert_eq!(
            lookup(&hub, "HUB_TRUSTED_ORIGINS"),
            Some("http://127.0.0.1:4000")
        );
        assert_eq!(lookup(&hub, "HUB_ADMIN_DATABASE_URL"), None);
        assert!(
            !hub.iter()
                .any(|(_, v)| v.to_str() == Some(s.postgres.as_str()))
        );
        let path = lookup(&hub, "PATH").unwrap();
        assert!(path.starts_with(&*layout.pg_bin.to_string_lossy()));

        let web = web_env(4000, false);
        assert_eq!(lookup(&web, "HOSTNAME"), Some("127.0.0.1"));
        let lan = web_env(4000, true);
        assert_eq!(lookup(&lan, "HOSTNAME"), Some("0.0.0.0"));
        let hub_url = format!("http://127.0.0.1:{}", hub_port());
        assert_eq!(lookup(&web, "HUB_URL"), Some(hub_url.as_str()));
        for value in s.values() {
            assert!(!web.iter().any(|(_, v)| v.to_str() == Some(value)));
        }
    }

    #[test]
    fn the_hub_trusts_the_local_network_address_only_when_added() {
        let layout = Layout::new(Path::new("/p"));
        let paths = Paths::new("/data");
        let s = secrets();
        let origin = "http://127.0.0.1:4000";
        let mut hub = hub_env(
            &layout,
            &paths,
            &s,
            &Integrations::default(),
            5555,
            origin,
            None,
        );
        assert_eq!(lookup(&hub, "HUB_TRUSTED_ORIGINS"), Some(origin));
        trust_origin(&mut hub, "http://192.168.1.20:4000");
        assert_eq!(
            lookup(&hub, "HUB_TRUSTED_ORIGINS"),
            Some("http://127.0.0.1:4000,http://192.168.1.20:4000")
        );
        assert_eq!(lookup(&hub, "BETTER_AUTH_URL"), Some(origin));
        assert_eq!(lookup(&hub, "HOST"), Some("127.0.0.1"));
    }

    #[test]
    fn the_hub_gets_the_connected_services_and_the_cli_only_what_it_needs() {
        use crate::server::integrations::Field;
        let layout = Layout::new(Path::new("/p"));
        let paths = Paths::new("/data");
        let s = secrets();
        let mut integrations = Integrations::default();
        integrations
            .values
            .insert(Field::SerperKey, "serper-key".into());
        let origin = "http://127.0.0.1:4000";
        let hub = hub_env(&layout, &paths, &s, &integrations, 5555, origin, None);
        assert_eq!(lookup(&hub, "HUB_SERPER_API_KEY"), Some("serper-key"));
        assert_eq!(lookup(&hub, "HUB_YOUTUBE_API_KEY"), None);
        assert_eq!(lookup(&hub, "HUB_SYSTEM_ADMINS"), None);

        let system = system_env(&layout, &s, 5555);
        assert_eq!(
            lookup(&system, "SYSTEM_DATABASE_URL"),
            Some(format!("postgres://hub_system:{}@127.0.0.1:5555/hub", s.hub_system).as_str())
        );
        assert_eq!(lookup(&system, "BETTER_AUTH_SECRET"), None);
        assert_eq!(lookup(&system, "DATABASE_URL"), None);
        let reset = reset_link_env(&layout, &s, 5555, "https://mini.tail1.ts.net");
        assert_eq!(
            lookup(&reset, "BETTER_AUTH_SECRET"),
            Some(s.auth_secret.as_str())
        );
        assert_eq!(
            lookup(&reset, "BETTER_AUTH_URL"),
            Some("https://mini.tail1.ts.net")
        );
        assert_eq!(lookup(&reset, "HUB_KEK"), None);
        assert_eq!(auth_url(origin, None), origin);
        assert_eq!(auth_url(origin, Some("https://x")), "https://x");
    }
}
