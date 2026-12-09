//! Stops the server when the app ends without stopping it (killed, crashed). On Windows the job object
//! does this; on Unix a small process of the app's own binary waits for the app to go and then stops
//! the hub, the web app and Postgres. The next start also clears whatever an earlier run left.
use super::{Paths, Saved, ServerError};
use crate::process;

pub const ARG: &str = "--server-watchdog";

/// Starts the watchdog for this app (Unix only; None elsewhere).
pub fn spawn(paths: &Paths) -> Result<Option<std::process::Child>, ServerError> {
    #[cfg(unix)]
    {
        let exe = std::env::current_exe().map_err(|e| ServerError::io("find the app", e))?;
        let mut cmd = process::command(exe);
        cmd.arg(ARG)
            .arg(std::process::id().to_string())
            .arg(&paths.root)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        // Its own group: a Ctrl-C to the app's terminal group must not take the watchdog with it.
        process::own_group(&mut cmd);
        cmd.spawn()
            .map(Some)
            .map_err(|e| ServerError::io("start the watchdog", e))
    }
    #[cfg(not(unix))]
    {
        let _ = paths;
        Ok(None)
    }
}

/// The watchdog's own run: `<app pid> <data folder>`. Returns once the server is stopped.
pub fn run(args: &[String]) -> i32 {
    let (Some(app), Some(root)) = (args.first(), args.get(1)) else {
        eprintln!("usage: {ARG} <app pid> <data folder>");
        return 2;
    };
    let Ok(app) = app.parse::<u32>() else {
        return 2;
    };
    #[cfg(unix)]
    {
        // Reparented away from the app: the app is gone.
        while unsafe { libc::getppid() } as u32 == app {
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        let paths = Paths::new(root);
        stop_children(&paths, &Saved::load(&paths));
        if let Some(payload) = super::payload::current(&paths) {
            let pg = super::postgres::Postgres::new(&payload, &paths);
            if pg.postmaster_pid().is_some() {
                pg.stop();
            }
        }
    }
    #[cfg(not(unix))]
    let _ = (app, root);
    0
}

/// Stops the hub and web app an earlier run recorded, if those pids still run a program from this data
/// folder (a pid can be reused by an unrelated program after a restart of the computer).
pub fn stop_children(paths: &Paths, saved: &Saved) {
    for pid in [saved.hub_pid, saved.web_pid].into_iter().flatten() {
        if process::runs_under(pid, &paths.root) {
            process::kill_tree(pid);
        }
    }
}
