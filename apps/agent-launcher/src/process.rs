//! Spawning `node agent.mjs`, waiting for it, and stopping it.
use crate::contract::{AGENT_ENTRY, ENV_INSTALL_ROOT, ENV_VERSION, NODE_BIN};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};

/// How an agent run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Code(i32),
    /// Killed by a signal (Unix), or the status carried no code.
    Signal(i32),
    /// `node` could not be started at all.
    SpawnFailed,
}

impl Exit {
    pub fn from_status(status: ExitStatus) -> Self {
        if let Some(code) = status.code() {
            return Self::Code(code);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            if let Some(sig) = status.signal() {
                return Self::Signal(sig);
            }
        }
        Self::Signal(0)
    }

    pub fn code(self) -> Option<i32> {
        match self {
            Self::Code(c) => Some(c),
            _ => None,
        }
    }
}

impl std::fmt::Display for Exit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Code(c) => write!(f, "exit {c}"),
            Self::Signal(s) => write!(f, "signal {s}"),
            Self::SpawnFailed => f.write_str("spawn failed"),
        }
    }
}

/// Where the child's stdout and stderr go.
#[derive(Debug, Clone)]
pub enum ChildOutput {
    Inherit,
    /// Appended to these files (the Windows service has no console to inherit).
    Files {
        out: PathBuf,
        err: PathBuf,
    },
}

/// Node variables that would load code or modules from outside the verified tree before the agent's
/// own integrity check. `NODE_EXTRA_CA_CERTS` stays: corporate proxies need it and it loads no code.
pub const STRIPPED_NODE_ENV: [&str; 3] = ["NODE_OPTIONS", "NODE_PATH", "NODE_REPL_EXTERNAL_MODULE"];

/// `node agent.mjs <args>` for a verified version directory, with the launcher environment.
pub fn agent_command(
    install_root: &Path,
    version_dir: &Path,
    version: &str,
    args: &[OsString],
) -> Command {
    let mut cmd = Command::new(version_dir.join(NODE_BIN));
    cmd.arg(version_dir.join(AGENT_ENTRY)).args(args);
    for name in STRIPPED_NODE_ENV {
        cmd.env_remove(name);
    }
    cmd.env(ENV_INSTALL_ROOT, install_root);
    cmd.env(ENV_VERSION, version);
    cmd
}

fn append(path: &Path) -> io::Result<File> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    OpenOptions::new().create(true).append(true).open(path)
}

/// Spawns the service child: cwd = install root (never a version dir: anything written relative to
/// cwd would break that version's manifest), stdin closed, no console window on Windows.
pub fn spawn_service_child(
    mut cmd: Command,
    cwd: &Path,
    output: &ChildOutput,
) -> io::Result<Child> {
    cmd.current_dir(cwd).stdin(Stdio::null());
    match output {
        ChildOutput::Inherit => {}
        ChildOutput::Files { out, err } => {
            cmd.stdout(append(out)?).stderr(append(err)?);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

/// Asks the child to stop: SIGTERM on Unix so the agent can flush; Windows has no such signal for a
/// windowless process, so it is terminated (the agent drains through its file-based request instead).
pub fn request_stop(child: &mut Child) -> io::Result<()> {
    #[cfg(unix)]
    {
        let pid = libc::pid_t::try_from(child.id()).map_err(io::Error::other)?;
        // SAFETY: kill(2) on a pid we spawned and have not reaped yet; no memory is touched.
        if unsafe { libc::kill(pid, libc::SIGTERM) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
    #[cfg(not(unix))]
    {
        child.kill()
    }
}

/// Renames `path` to `path.1` when it is larger than `max_bytes`; called once at startup.
pub fn rotate_if_larger(path: &Path, max_bytes: u64) -> io::Result<()> {
    match fs::metadata(path) {
        Ok(m) if m.len() > max_bytes => {
            let mut rotated = path.as_os_str().to_owned();
            rotated.push(".1");
            fs::rename(path, PathBuf::from(rotated))
        }
        Ok(_) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(windows)]
pub use job::KillOnCloseJob;

/// Windows Job Object with KILL_ON_JOB_CLOSE: when the launcher dies (for example `schtasks /End`),
/// the OS closes the handle and terminates `node.exe` and its descendants instead of orphaning them.
/// Only type-checked on the macOS development machine; verify on real Windows.
#[cfg(windows)]
mod job {
    use std::io;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    pub struct KillOnCloseJob(HANDLE);

    // SAFETY: a job handle is a kernel object handle, usable from any thread.
    unsafe impl Send for KillOnCloseJob {}

    impl KillOnCloseJob {
        pub fn new() -> io::Result<Self> {
            // SAFETY: null attributes and name create an anonymous job; the handle is checked below.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self(handle);
            // SAFETY: all-zero is a valid value for this plain C struct.
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                .map_err(io::Error::other)?;
            // SAFETY: `info` outlives the call and `size` is its exact size.
            let ok = unsafe {
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast(),
                    size,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        pub fn assign(&self, child: &Child) -> io::Result<()> {
            // SAFETY: both handles are valid for the duration of the call.
            let ok = unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE) };
            if ok == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }
    }

    impl Drop for KillOnCloseJob {
        fn drop(&mut self) {
            // SAFETY: the handle came from CreateJobObjectW and is closed exactly once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn agent_command_strips_code_loading_node_variables() {
        let cmd = agent_command(
            Path::new("/s"),
            Path::new("/s/versions/1.0.0"),
            "1.0.0",
            &["run".into()],
        );
        let envs: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        for name in STRIPPED_NODE_ENV {
            assert!(
                envs.contains(&(OsStr::new(name), None)),
                "{name} must be removed"
            );
        }
        assert!(
            !envs.iter().any(|(k, _)| *k == "NODE_EXTRA_CA_CERTS"),
            "proxy CA certificates pass through untouched"
        );
        assert!(envs.contains(&(OsStr::new(ENV_VERSION), Some(OsStr::new("1.0.0")))));
        let args: Vec<&OsStr> = cmd.get_args().collect();
        assert_eq!(args.last(), Some(&OsStr::new("run")));
    }
}
