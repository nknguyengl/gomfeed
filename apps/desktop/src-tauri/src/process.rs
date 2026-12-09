//! Child processes: never a console window on Windows, a whole tree to stop on cancel, output read on
//! threads so a full pipe never stalls the child, and a deadline.
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// How long output may still arrive after the child exits.
const DRAIN_GRACE: Duration = Duration::from_secs(2);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A command with no console window on Windows. Every child the app starts goes through here.
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Puts the child in its own process group on Unix, so `kill_tree` reaches what it starts too.
pub fn own_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(not(unix))]
    let _ = cmd;
}

/// Stops a child started with `own_group` and everything under it (the login's loopback server included).
pub fn kill_tree(pid: u32) {
    #[cfg(unix)]
    unsafe {
        let group = -(pid as libc::pid_t);
        libc::kill(group, libc::SIGTERM);
        thread::sleep(Duration::from_millis(500));
        libc::kill(group, libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let system = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| "C:\\Windows".into());
        let _ = command(system.join("System32").join("taskkill.exe"))
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// The pid of the one long call (install or login) a cancel stops; empty when none runs or after a cancel.
pub type Slot = std::sync::Arc<std::sync::Mutex<Option<u32>>>;

/// Stops the call held in `slot`, if any. Returns whether there was one.
pub fn cancel(slot: &Slot) -> bool {
    match slot.lock().unwrap().take() {
        Some(pid) => {
            kill_tree(pid);
            true
        }
        None => false,
    }
}

pub struct Output {
    /// None when the child was killed for its deadline or by a cancel.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

/// Which stream a line came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    Out,
    Err,
}

/// Runs `cmd` to the end or the deadline, calling `on_line` for each output line as it comes.
/// `on_spawn` gets the pid, for a cancel from another thread.
pub fn run(
    mut cmd: Command,
    timeout: Duration,
    on_spawn: impl FnOnce(u32),
    mut on_line: impl FnMut(Stream, &str),
) -> std::io::Result<Output> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child: Child = cmd.spawn()?;
    let pid = child.id();
    on_spawn(pid);
    let (tx, rx) = mpsc::channel::<(Stream, String)>();
    let readers = [
        spawn_reader(
            child
                .stdout
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
            Stream::Out,
            tx.clone(),
        ),
        spawn_reader(
            child
                .stderr
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
            Stream::Err,
            tx,
        ),
    ];
    let deadline = Instant::now() + timeout;
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut timed_out = false;
    let status = loop {
        while let Ok((stream, line)) = rx.try_recv() {
            on_line(stream, &line);
            let buf = if stream == Stream::Out {
                &mut stdout
            } else {
                &mut stderr
            };
            buf.push_str(&line);
            buf.push('\n');
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            timed_out = true;
            kill_tree(pid);
            let _ = child.kill();
            break child.wait()?;
        }
        thread::sleep(Duration::from_millis(40));
    };
    // The readers end when every holder of the pipes closes them. A grandchild that kept them open
    // would hold them forever, so the rest of the output gets a short grace, then the readers are left
    // to finish on their own.
    let grace = Instant::now() + DRAIN_GRACE;
    loop {
        let left = grace.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok((stream, line)) => {
                on_line(stream, &line);
                let buf = if stream == Stream::Out {
                    &mut stdout
                } else {
                    &mut stderr
                };
                buf.push_str(&line);
                buf.push('\n');
            }
            Err(_) => break,
        }
    }
    drop(readers);
    Ok(Output {
        code: if timed_out { None } else { status.code() },
        stdout,
        stderr,
        timed_out,
    })
}

fn spawn_reader(
    src: Option<Box<dyn Read + Send>>,
    stream: Stream,
    tx: mpsc::Sender<(Stream, String)>,
) -> Option<thread::JoinHandle<()>> {
    let src = src?;
    Some(thread::spawn(move || {
        let mut reader = BufReader::new(src);
        let mut raw = Vec::new();
        loop {
            raw.clear();
            match reader.read_until(b'\n', &mut raw) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&raw);
                    let _ = tx.send((stream, line.trim_end_matches(['\r', '\n']).to_string()));
                }
            }
        }
    }))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn collects_both_streams_and_the_exit_code() {
        let mut cmd = command("/bin/sh");
        cmd.args(["-c", "echo one; echo two >&2; exit 3"]);
        let mut seen = Vec::new();
        let out = run(
            cmd,
            Duration::from_secs(10),
            |_| {},
            |s, l| seen.push((s, l.to_string())),
        )
        .unwrap();
        assert_eq!(out.code, Some(3));
        assert_eq!(out.stdout, "one\n");
        assert_eq!(out.stderr, "two\n");
        assert!(seen.contains(&(Stream::Out, "one".into())));
    }

    #[test]
    fn kills_the_whole_group_at_the_deadline() {
        let mut cmd = command("/bin/sh");
        cmd.args(["-c", "sleep 30 & sleep 30; wait"]);
        own_group(&mut cmd);
        let started = Instant::now();
        let out = run(cmd, Duration::from_millis(300), |_| {}, |_, _| {}).unwrap();
        assert!(out.timed_out);
        assert_eq!(out.code, None);
        // The background sleep held stdout open; the reader threads ended, so it is gone too.
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn returns_soon_after_exit_when_a_grandchild_keeps_the_output_open() {
        let mut cmd = command("/bin/sh");
        cmd.args(["-c", "sleep 20 & echo done"]);
        let started = Instant::now();
        let out = run(cmd, Duration::from_secs(60), |_| {}, |_, _| {}).unwrap();
        assert_eq!(out.code, Some(0));
        assert_eq!(out.stdout, "done\n");
        assert!(started.elapsed() < DRAIN_GRACE + Duration::from_secs(3));
    }
}
