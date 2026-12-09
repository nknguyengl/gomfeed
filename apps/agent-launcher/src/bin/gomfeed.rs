// CLI front of the packaged agent (`gomfeed setup`, `gomfeed doctor`, ...). Picks the version the service
// would run without changing any state, verifies its tree, then runs `node agent.mjs <args>` with the
// caller's stdio and working directory and returns the agent's exit code.
use agent_launcher::contract::EXIT_NOT_READY;
use agent_launcher::install::{self, Mode};
use agent_launcher::process::agent_command;
use agent_launcher::state::LauncherState;

fn fail(msg: &str) -> ! {
    eprintln!("gomfeed: {msg}");
    std::process::exit(EXIT_NOT_READY);
}

fn main() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let install = install::from_environment().unwrap_or_else(|e| fail(&e));
    let mut state = LauncherState::load(&install.updates);
    let selection = install
        .select(&mut state, Mode::ReadOnly)
        .unwrap_or_else(|e| fail(&e));
    let verified = selection.verified;
    if let Some(r) = selection.fell_back {
        eprintln!("gomfeed: {} failed verification, using {}", r.from, r.to);
    }
    let cmd = agent_command(&install.root, &verified.dir, &verified.version, &args);
    std::process::exit(run(cmd));
}

/// Unix: replace this process, so signals and job control reach node directly.
#[cfg(unix)]
fn run(mut cmd: std::process::Command) -> i32 {
    use std::os::unix::process::CommandExt;
    let err = cmd.exec();
    fail(&format!("cannot start node: {err}"));
}

/// Windows: no exec; wait and forward the exit code. Ctrl+C reaches node through the shared console,
/// so this process swallows it and lets node decide how to stop. A registered handler, unlike the
/// "ignore" flag set by a null handler, is not inherited, so node still receives the event.
#[cfg(windows)]
fn run(mut cmd: std::process::Command) -> i32 {
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
    use windows_sys::core::BOOL;

    unsafe extern "system" fn swallow(_ctrl_type: u32) -> BOOL {
        1
    }
    // SAFETY: `swallow` is a plain function valid for the life of the process and touches no state.
    unsafe { SetConsoleCtrlHandler(Some(swallow), 1) };
    match cmd.status() {
        Ok(status) => status.code().unwrap_or(1),
        Err(e) => fail(&format!("cannot start node: {e}")),
    }
}
