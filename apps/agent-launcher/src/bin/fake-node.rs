// Test double for `node`, built only with the `test-support` feature.
//
// Invoked by the launcher as `<version>/node <version>/agent.mjs <args...>` with AGENT_INSTALL_ROOT and
// AGENT_VERSION set. It reads `<install root>/../fake-plan.txt`, one step per line:
//   <version> <exit code> <delay ms> [next=<version>]
// The n-th run of a version takes that version's n-th step (no step left: exit 0 at once). Before
// exiting it may write `<install root>/../updates/next`. Every run appends
//   <version> <cwd> <install root> <args joined by space>
// to `<install root>/../fake-calls.log`.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

struct Step {
    code: i32,
    delay: Duration,
    next: Option<String>,
}

fn parse_step(line: &str) -> Option<(String, Step)> {
    let mut parts = line.split_whitespace();
    let version = parts.next()?.to_owned();
    let code = parts.next()?.parse().ok()?;
    let delay = Duration::from_millis(parts.next()?.parse().ok()?);
    let next = parts
        .next()
        .and_then(|p| p.strip_prefix("next="))
        .map(str::to_owned);
    Some((version, Step { code, delay, next }))
}

fn die(msg: &str) -> ! {
    eprintln!("fake-node: {msg}");
    std::process::exit(101);
}

fn main() {
    let root = std::env::var("AGENT_INSTALL_ROOT")
        .unwrap_or_else(|_| die("AGENT_INSTALL_ROOT is not set"));
    let version =
        std::env::var("AGENT_VERSION").unwrap_or_else(|_| die("AGENT_VERSION is not set"));
    let base: PathBuf = Path::new(&root)
        .parent()
        .unwrap_or_else(|| die("install root has no parent"))
        .to_path_buf();
    let calls_path = base.join("fake-calls.log");
    let previous_runs = fs::read_to_string(&calls_path)
        .unwrap_or_default()
        .lines()
        .filter(|l| l.split_whitespace().next() == Some(version.as_str()))
        .count();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let mut calls = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&calls_path)
        .unwrap_or_else(|e| die(&e.to_string()));
    writeln!(calls, "{version} {cwd} {root} {}", args.join(" "))
        .unwrap_or_else(|e| die(&e.to_string()));
    drop(calls);

    let plan = fs::read_to_string(base.join("fake-plan.txt")).unwrap_or_default();
    let step = plan
        .lines()
        .filter_map(parse_step)
        .filter(|(v, _)| *v == version)
        .nth(previous_runs)
        .map(|(_, s)| s);
    let Some(step) = step else {
        std::process::exit(0)
    };
    std::thread::sleep(step.delay);
    if let Some(next) = step.next {
        fs::write(base.join("updates").join("next"), format!("{next}\n"))
            .unwrap_or_else(|e| die(&e.to_string()));
    }
    std::process::exit(step.code);
}
