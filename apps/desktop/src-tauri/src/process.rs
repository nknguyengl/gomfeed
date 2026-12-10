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

/// Long-lived children that must not outlive the app. On Windows they run in a job object that the
/// system closes, killing every process in it, when the app ends however it ends. On Unix each child
/// leads its own process group, which `kill_tree` and the server's watchdog stop.
pub struct Job {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// The job handle is only passed to thread-safe kernel calls.
#[cfg(windows)]
unsafe impl Send for Job {}
#[cfg(windows)]
unsafe impl Sync for Job {}

impl Job {
    #[cfg(unix)]
    pub fn new() -> std::io::Result<Self> {
        Ok(Self {})
    }

    #[cfg(windows)]
    pub fn new() -> std::io::Result<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = Self { handle };
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job.handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    /// Starts `cmd` inside the job. On Windows the child starts suspended and runs only once it is in
    /// the job, so nothing it starts can escape.
    pub fn spawn(&self, cmd: &mut Command) -> std::io::Result<Child> {
        #[cfg(unix)]
        {
            own_group(cmd);
            cmd.spawn()
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
            use windows_sys::Win32::System::Threading::CREATE_SUSPENDED;
            cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
            let mut child = cmd.spawn()?;
            let assigned = unsafe { AssignProcessToJobObject(self.handle, child.as_raw_handle()) };
            if assigned == 0 {
                let err = std::io::Error::last_os_error();
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
            resume_threads(child.id());
            Ok(child)
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle) };
    }
}

/// Resumes every thread of a process started with CREATE_SUSPENDED.
#[cfg(windows)]
fn resume_threads(pid: u32) {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        let mut more = Thread32First(snap, &mut entry) != 0;
        while more {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if !thread.is_null() {
                    ResumeThread(thread);
                    CloseHandle(thread);
                }
            }
            more = Thread32Next(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
    }
}

/// The program file process `pid` runs; None when no such process runs or it cannot be read.
pub fn exe_path(pid: u32) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let len =
            unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
        if len <= 0 {
            return None;
        }
        buf.truncate(len as usize);
        use std::os::unix::ffi::OsStringExt;
        Some(std::ffi::OsString::from_vec(buf).into())
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/{pid}/exe")).ok()
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        };
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = vec![0u16; 32_768];
            let mut len = buf.len() as u32;
            let ok =
                QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            (ok != 0).then(|| std::ffi::OsString::from_wide(&buf[..len as usize]).into())
        }
    }
}

/// Whether process `pid` runs a program stored under `dir`. This tells a process this app started
/// from an unrelated one that got its pid later. A program can change its title (the web app calls
/// itself `next-server`), not the file it runs.
pub fn runs_under(pid: u32, dir: &std::path::Path) -> bool {
    let Some(exe) = exe_path(pid) else {
        return false;
    };
    let dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    comparable(&exe).starts_with(comparable(&dir))
}

/// Whether process `pid` runs the program file `exe`: the app's tunnel is not under the data folder.
pub fn runs_program(pid: u32, exe: &std::path::Path) -> bool {
    let (Some(running), Ok(exe)) = (exe_path(pid), std::fs::canonicalize(exe)) else {
        return false;
    };
    let running = std::fs::canonicalize(&running).unwrap_or(running);
    comparable(&running) == comparable(&exe)
}

/// Windows paths compare without case and without the `\\?\` prefix `canonicalize` adds.
fn comparable(path: &std::path::Path) -> std::path::PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        text.strip_prefix(r"\\?\")
            .unwrap_or(&text)
            .to_lowercase()
            .into()
    }
    #[cfg(not(windows))]
    path.to_path_buf()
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

    #[test]
    fn a_process_is_known_by_its_program_file_not_its_title() {
        // Started under another name, as the web app renames itself.
        let mut child = command("/bin/bash")
            .args(["-c", "exec -a next-server /bin/sleep 30"])
            .spawn()
            .unwrap();
        let pid = child.id();
        let deadline = Instant::now() + Duration::from_secs(5);
        while exe_path(pid).is_none_or(|p| !p.ends_with("sleep")) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(runs_under(pid, std::path::Path::new("/bin")));
        assert!(!runs_under(pid, std::path::Path::new("/usr/local")));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!runs_under(pid, std::path::Path::new("/bin")));
    }
}
