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
        stop_children(&paths, &Saved::load(&paths), &super::remote::tunnel_exe());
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

/// Stops the hub, the web app and the tunnel an earlier run recorded, if those pids still run the
/// program they ran: one from this data folder, or `tunnel` (a pid can be reused by an unrelated
/// program after a restart of the computer).
pub fn stop_children(paths: &Paths, saved: &Saved, tunnel: &std::path::Path) {
    for pid in [saved.hub_pid, saved.web_pid].into_iter().flatten() {
        if process::runs_under(pid, &paths.root) {
            process::kill_tree(pid);
        }
    }
    if let Some(pid) = saved.tunnel_pid
        && process::runs_program(pid, tunnel)
    {
        process::kill_tree(pid);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn stops_a_tunnel_left_behind_only_when_its_pid_still_runs_the_tunnel() {
        let dir = super::super::test_dir("watchdog-tunnel");
        let paths = Paths::new(dir.join("data"));
        // System programs stand in for the tunnel and for an unrelated program: macOS kills a copy
        // of a system program at start, which would let the test pass without stopping anything.
        let tunnel = std::path::PathBuf::from("/bin/sleep");
        // Each leads its own process group, as the app starts the tunnel.
        let start = |program: &std::path::Path, arg: &str| {
            let mut cmd = std::process::Command::new(program);
            cmd.arg(arg)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null());
            process::own_group(&mut cmd);
            cmd.spawn().unwrap()
        };
        let mut ours = start(&tunnel, "30");
        // `cat` with an open stdin runs until it is stopped.
        let mut other = start(std::path::Path::new("/bin/cat"), "-");
        assert!(ours.try_wait().unwrap().is_none());
        let wait_gone = |child: &mut std::process::Child| {
            let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while std::time::Instant::now() < until {
                if child.try_wait().unwrap().is_some() {
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            false
        };
        let saved = |pid: u32| Saved {
            tunnel_pid: Some(pid),
            ..Saved::default()
        };
        // A pid reused by another program is left alone.
        stop_children(&paths, &saved(other.id()), &tunnel);
        assert!(other.try_wait().unwrap().is_none());
        stop_children(&paths, &saved(ours.id()), &tunnel);
        assert!(wait_gone(&mut ours));
        let _ = other.kill();
        let _ = other.wait();
        std::fs::remove_dir_all(&dir).ok();
    }
}
