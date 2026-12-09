// Service entry of the packaged agent.
//   launcher                       supervise `node agent.mjs run` (what launchd / Task Scheduler start)
//   launcher verify [--version V]  verify a version tree only; exit 0 when it passes, 1 otherwise
//   launcher --version             print the launcher's own version
#![cfg_attr(windows, windows_subsystem = "windows")]

use agent_launcher::contract::EXIT_NOT_READY;
use agent_launcher::install::{self, Install};
use agent_launcher::log::log;
use agent_launcher::process::ChildOutput;
use agent_launcher::state::LauncherState;
use agent_launcher::supervise::{Supervisor, Timing};
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

const EXIT_USAGE: u8 = 64;
const USAGE: &str = "usage: launcher [verify [--version <version>] | --version]";

fn exit_code(code: i32) -> ExitCode {
    ExitCode::from(u8::try_from(code).unwrap_or(1))
}

fn main() -> ExitCode {
    // Non-UTF-8 arguments are a usage error rather than a panic.
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.into_string().unwrap_or_default())
        .collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        [] => service(),
        ["verify"] => verify(None),
        ["verify", "--version", v] => verify(Some(v)),
        ["--version"] => {
            attach_parent_console();
            println!("{}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => {
            attach_parent_console();
            eprintln!("{USAGE}");
            ExitCode::from(EXIT_USAGE)
        }
    }
}

fn service() -> ExitCode {
    let install = match install::from_environment() {
        Ok(i) => i,
        Err(e) => {
            log(&e);
            return exit_code(EXIT_NOT_READY);
        }
    };
    let stop = Arc::new(AtomicBool::new(false));
    if let Err(e) = register_stop_signals(&stop) {
        log(&format!("cannot install signal handlers: {e}"));
        return exit_code(EXIT_NOT_READY);
    }
    let output = service_output();
    log(&format!(
        "install root {}, updates dir {}, {} pinned key(s)",
        install.root.display(),
        install.updates.display(),
        install.keys.len()
    ));
    let code = Supervisor::new(install, Timing::default(), output, stop).run();
    exit_code(code)
}

/// `verify`: the given version, or the one the service would try first. Never writes anything.
fn verify(version: Option<&str>) -> ExitCode {
    attach_parent_console();
    let run = || -> Result<(), String> {
        let install: Install = install::from_environment()?;
        let target = match version {
            Some(v) => v.to_owned(),
            None => install.primary(&install.floor()?, &LauncherState::load(&install.updates)),
        };
        let ok = install
            .verify(&target)
            .map_err(|e| format!("{target}: {e}"))?;
        println!("ok {} in {}: {} files", ok.version, ok.origin, ok.files);
        Ok(())
    };
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("verify failed: {e}");
            ExitCode::from(1)
        }
    }
}

#[cfg(unix)]
fn register_stop_signals(stop: &Arc<AtomicBool>) -> std::io::Result<()> {
    for sig in [signal_hook::consts::SIGTERM, signal_hook::consts::SIGINT] {
        signal_hook::flag::register(sig, Arc::clone(stop))?;
    }
    Ok(())
}

/// Windows: Task Scheduler ends the task by terminating the process; the job object then kills the
/// agent. There is no signal to forward.
#[cfg(not(unix))]
fn register_stop_signals(_stop: &Arc<AtomicBool>) -> std::io::Result<()> {
    Ok(())
}

/// macOS: launchd collects stdout/stderr. Windows: no console, so the agent's output and the
/// launcher's own log go to `dataDir\logs\service.{out,err}.log`, rotated past 10 MB at startup.
#[cfg(not(windows))]
fn service_output() -> ChildOutput {
    ChildOutput::Inherit
}

#[cfg(windows)]
fn service_output() -> ChildOutput {
    use agent_launcher::process::rotate_if_larger;
    const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;
    let logs = match agent_launcher::paths::current_dirs() {
        Ok(d) => std::path::PathBuf::from(d.data_dir).join("logs"),
        Err(e) => {
            log(&format!("cannot resolve the logs directory: {e}"));
            return ChildOutput::Inherit;
        }
    };
    let out = logs.join("service.out.log");
    let err = logs.join("service.err.log");
    for p in [&out, &err] {
        if let Err(e) = rotate_if_larger(p, MAX_LOG_BYTES) {
            log(&format!("cannot rotate {}: {e}", p.display()));
        }
    }
    let opened = std::fs::create_dir_all(&logs).and_then(|()| {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&err)
    });
    match opened {
        Ok(f) => agent_launcher::log::set_sink(Box::new(f)),
        Err(e) => log(&format!("cannot open {}: {e}", err.display())),
    }
    ChildOutput::Files { out, err }
}

/// A GUI-subsystem binary has no console; attach to the caller's so `verify` output is visible.
#[cfg(windows)]
fn attach_parent_console() {
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    // SAFETY: plain Win32 call; failure (no parent console) leaves output discarded, as before.
    unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
}

#[cfg(not(windows))]
fn attach_parent_console() {}
