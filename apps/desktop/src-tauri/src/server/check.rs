//! `--server-check`: starts the whole server without a window, asks the web app for a page through to
//! the hub, kills the hub and waits for the app to start it again, connects a test key and has a bad
//! one refused, stops it all, then checks nothing is left running and no secret, a key included,
//! reached a log. Twice, to check a second start reuses the cluster and the
//! ports. Release and CI checks run it on each platform.
//!
//! `--server-check [<release folder>] [--data <folder>] [--keys <file>] [--hold <seconds>]`: without a
//! release folder it downloads the release this app was built for; `--keys` trusts other signing keys
//! than the pinned ones (a locally signed test release); `--hold` keeps the first start running that
//! long, so a test can kill the app while all three programs run.
use super::integrations::{Applied, Change, Field, Integrations, Issue, Reason};
use super::{Paths, Saved, ServerError, Source, Step, Supervisor, payload, secrets};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const ARG: &str = "--server-check";

struct Options {
    release: Option<PathBuf>,
    data: Option<PathBuf>,
    keys: Option<PathBuf>,
    hold: Duration,
}

fn parse(args: &[String]) -> Result<Options, String> {
    let mut out = Options {
        release: None,
        data: None,
        keys: None,
        hold: Duration::ZERO,
    };
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let mut value = || {
            it.next()
                .map(PathBuf::from)
                .ok_or(format!("{arg} needs a value"))
        };
        match arg.as_str() {
            "--data" => out.data = Some(value()?),
            "--keys" => out.keys = Some(value()?),
            "--hold" => {
                let secs = value()?;
                let secs = secs.to_str().and_then(|s| s.parse().ok());
                out.hold = Duration::from_secs(secs.ok_or("--hold needs a number of seconds")?);
            }
            other if !other.starts_with("--") && out.release.is_none() => {
                out.release = Some(other.into())
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(out)
}

pub fn run(args: &[String]) -> i32 {
    let options = match parse(args) {
        Ok(o) => o,
        Err(e) => {
            eprintln!(
                "{e}\nusage: {ARG} [<release folder>] [--data <folder>] [--keys <file>] [--hold <seconds>]"
            );
            return 2;
        }
    };
    match check(&options) {
        Ok(()) => {
            println!("server check passed");
            0
        }
        Err(e) => {
            eprintln!("server check failed: {e}");
            1
        }
    }
}

fn fail(message: &str) -> ServerError {
    ServerError::new("CHECK", message)
}

fn check(options: &Options) -> Result<(), ServerError> {
    let root = match &options.data {
        Some(dir) => dir.clone(),
        None => super::paths::default_root()?,
    };
    let keys = match &options.keys {
        Some(file) => payload::parse_keys(
            &std::fs::read_to_string(file).map_err(|e| ServerError::io("read the keys", e))?,
        ),
        None => payload::pinned_keys(),
    };
    println!("data folder: {}", root.display());
    let paths = Paths::new(root);
    let mut first: Option<Saved> = None;
    for round in 1..=2 {
        let source = match &options.release {
            Some(dir) => Source::Release {
                dir: dir.clone(),
                keys: keys.clone(),
            },
            None => Source::Download,
        };
        let sup = Arc::new(Supervisor::new(paths.clone(), true)?);
        let started = Instant::now();
        sup.start(source, &|step| print_step(round, step))?;
        println!(
            "round {round}: up in {:.1} s",
            started.elapsed().as_secs_f64()
        );
        let pids = sup.pids();
        let url = sup
            .status()
            .url
            .ok_or_else(|| fail("no address while running"))?;
        let config = format!("{url}/api/public-config");
        if !super::health::ok(&config, Duration::from_secs(10)) {
            sup.stop();
            return Err(fail(&format!("{config} did not answer 200")));
        }
        println!("round {round}: {config} answered through the web app to the hub");
        if round == 1
            && let Err(e) = restarts_a_killed_hub(&sup, &config)
        {
            sup.stop();
            return Err(e);
        }
        if round == 1
            && let Err(e) = connects_a_key(&sup, &paths, &config)
        {
            sup.stop();
            return Err(e);
        }
        if round == 1 && !options.hold.is_zero() {
            // The pid lets a test kill this app the way the platform's task manager does.
            println!(
                "round 1: holding for {} s (app pid {})",
                options.hold.as_secs(),
                std::process::id()
            );
            std::thread::sleep(options.hold);
        }
        sup.stop();
        let saved = Saved::load(&paths);
        if saved.hub_pid.is_some() || saved.web_pid.is_some() {
            return Err(fail("the stop left pids recorded"));
        }
        if paths.pgdata().join("postmaster.pid").exists() {
            return Err(fail("Postgres is still running after the stop"));
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut left: Vec<_> = pids.clone();
        while !left.is_empty() && Instant::now() < deadline {
            left.retain(|(_, pid)| crate::process::runs_under(*pid, &paths.root));
            std::thread::sleep(Duration::from_millis(200));
        }
        if !left.is_empty() {
            return Err(fail(&format!("still running after the stop: {left:?}")));
        }
        println!(
            "round {round}: stopped, nothing left running ({} processes)",
            pids.len()
        );
        match &first {
            None => first = Some(saved),
            Some(before) => {
                if (before.pg_port, before.web_port) != (saved.pg_port, saved.web_port) {
                    return Err(fail("the second start took other ports"));
                }
                println!("round {round}: same cluster and ports as the first start");
            }
        }
    }
    let secrets = secrets::load_or_create(&paths.secrets())?;
    let integrations = Integrations::load(&paths.integrations())?;
    let mut needles = secrets.values().to_vec();
    needles.extend(integrations.secret_values());
    needles.push(TEST_KEY);
    let leaks = files_containing(&paths.logs(), &needles);
    if !leaks.is_empty() {
        return Err(fail(&format!("a secret is written in {leaks:?}")));
    }
    println!("no secret in the logs");
    Ok(())
}

/// A YouTube key of the right shape that opens nothing.
const TEST_KEY: &str = "AIzaGomfeedServerCheck00000000000000000";

/// Has a malformed key refused with the hub left as it runs, then connects `TEST_KEY` and waits for
/// the hub to run with it. The settings saved before are put back for the next start.
fn connects_a_key(sup: &Supervisor, paths: &Paths, config: &str) -> Result<(), ServerError> {
    let hub = |sup: &Supervisor| sup.pids().into_iter().find(|(name, _)| *name == "hub");
    let path = paths.integrations();
    let before = Integrations::load(&path)?;
    let saved = std::fs::read(&path).ok();
    let key = |value: &str| Change {
        values: [(Field::YoutubeKey, value.to_string())].into(),
        ..Change::default()
    };
    let (_, pid) = hub(sup).ok_or_else(|| fail("no hub running"))?;
    let refused = sup.apply_integrations(&key("not-a-youtube-key"))?;
    let expected = Applied::Refused(vec![Issue {
        field: "youtubeKey".into(),
        reason: Reason::Invalid,
    }]);
    if refused != expected {
        return Err(fail(&format!("a malformed key came to {refused:?}")));
    }
    if std::fs::read(&path).ok() != saved || hub(sup).map(|(_, p)| p) != Some(pid) {
        return Err(fail(
            "a refused key changed the settings or restarted the hub",
        ));
    }
    println!("round 1: a malformed key was refused, nothing changed");
    let result = sup.apply_integrations(&key(TEST_KEY)).and_then(|applied| {
        if applied != Applied::Saved {
            return Err(fail(&format!("the test key came to {applied:?}")));
        }
        if hub(sup).map(|(_, p)| p) == Some(pid)
            || !super::health::ok(config, Duration::from_secs(10))
        {
            return Err(fail("the hub did not come back with the test key"));
        }
        Ok(())
    });
    // Back as it was, file only: the next start reads it.
    before.save(&path)?;
    if saved.is_none() {
        let _ = std::fs::remove_file(&path);
    }
    result?;
    println!("round 1: the hub restarted with a test key");
    Ok(())
}

/// Kills the hub and waits for the monitor to start it again and the web app to reach it.
fn restarts_a_killed_hub(sup: &Supervisor, config: &str) -> Result<(), ServerError> {
    let hub = |sup: &Supervisor| sup.pids().into_iter().find(|(name, _)| *name == "hub");
    let (_, old) = hub(sup).ok_or_else(|| fail("no hub running"))?;
    crate::process::kill_tree(old);
    let killed = Instant::now();
    while killed.elapsed() < Duration::from_secs(120) {
        std::thread::sleep(Duration::from_secs(1));
        let restarted = hub(sup).is_some_and(|(_, pid)| pid != old);
        if restarted && super::health::ok(config, Duration::from_secs(5)) {
            println!(
                "round 1: killed the hub, the app started it again in {:.0} s",
                killed.elapsed().as_secs_f64()
            );
            return Ok(());
        }
    }
    Err(fail(
        "the app did not start the hub again after it was killed",
    ))
}

fn print_step(round: u32, step: Step) {
    match step {
        // One line per 10% is enough for a CI log.
        Step::Download { got, total } => {
            let tenth = total.max(1) / 10;
            if tenth > 0 && got % tenth < 65_536 {
                println!("round {round}: download {}%", got * 100 / total.max(1));
            }
        }
        other => println!("round {round}: {other:?}"),
    }
}

/// The files under `dir` that contain any of `needles`.
fn files_containing(dir: &Path, needles: &[&str]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(files_containing(&path, needles));
        } else if let Ok(bytes) = std::fs::read(&path) {
            let text = String::from_utf8_lossy(&bytes);
            if needles.iter().any(|n| text.contains(n)) {
                out.push(path);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_its_arguments() {
        let o = parse(&args(&[
            "rel", "--data", "d", "--keys", "k", "--hold", "30",
        ]))
        .unwrap();
        assert_eq!(o.release, Some("rel".into()));
        assert_eq!(o.hold, Duration::from_secs(30));
        assert!(parse(&args(&["--hold", "soon"])).is_err());
        assert_eq!(o.data, Some("d".into()));
        assert_eq!(o.keys, Some("k".into()));
        assert!(parse(&args(&[])).unwrap().release.is_none());
        assert!(parse(&args(&["--data"])).is_err());
        assert!(parse(&args(&["a", "b"])).is_err());
    }

    #[test]
    fn finds_a_secret_in_a_log() {
        let tmp = super::super::test_dir("leaks");
        std::fs::create_dir_all(tmp.join("sub")).unwrap();
        std::fs::write(tmp.join("a.log"), "nothing here").unwrap();
        std::fs::write(tmp.join("sub").join("b.log"), "url with s3cret inside").unwrap();
        assert_eq!(
            files_containing(&tmp, &["s3cret"]),
            vec![tmp.join("sub").join("b.log")]
        );
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
