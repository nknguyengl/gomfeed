//! Resident memory of the server's processes, read for their pids only: the machine's process list is
//! never scanned (Windows lists parents only through a snapshot of every process, which is cheap).
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// A process whose memory is wanted. `tree` adds its direct children: Postgres serves each
/// connection and background task from a child of the postmaster.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Probe {
    pub pid: u32,
    pub tree: bool,
}

/// Bytes resident for each probe, in order; `None` for a process that is gone.
pub fn resident(probes: &[Probe]) -> Vec<Option<u64>> {
    let groups: Vec<Vec<Pid>> = probes
        .iter()
        .map(|p| {
            let mut pids = vec![Pid::from_u32(p.pid)];
            if p.tree {
                pids.extend(children(p.pid).into_iter().map(Pid::from_u32));
            }
            pids
        })
        .collect();
    // Each pid once: sysinfo drops a pid it is asked to refresh twice as if it had died.
    let mut all: Vec<Pid> = groups.iter().flatten().copied().collect();
    all.sort_unstable();
    all.dedup();
    if all.is_empty() {
        return Vec::new();
    }
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&all),
        true,
        ProcessRefreshKind::nothing().with_memory(),
    );
    groups
        .iter()
        .map(|pids| {
            let first = sys.process(pids[0])?;
            Some(
                first.memory()
                    + pids[1..]
                        .iter()
                        .filter_map(|p| sys.process(*p))
                        .map(|p| p.memory())
                        .sum::<u64>(),
            )
        })
        .collect()
}

/// The direct children of `pid`.
#[cfg(target_os = "macos")]
fn children(pid: u32) -> Vec<u32> {
    let Ok(parent) = libc::pid_t::try_from(pid) else {
        return Vec::new();
    };
    // Postgres runs a dozen or so; a full buffer is asked again with room for more.
    let mut cap = 64usize;
    loop {
        let mut buf: Vec<libc::pid_t> = vec![0; cap];
        let bytes = (cap * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
        // SAFETY: the buffer holds `cap` pids and its size in bytes is passed along; the call
        // writes at most that many and returns how many it wrote.
        let n = unsafe { libc::proc_listchildpids(parent, buf.as_mut_ptr().cast(), bytes) };
        if n < 0 {
            return Vec::new();
        }
        let n = n as usize;
        if n < cap || cap >= 4096 {
            buf.truncate(n.min(cap));
            return buf
                .into_iter()
                .filter(|p| *p > 0)
                .map(|p| p as u32)
                .collect();
        }
        cap *= 4;
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn children(pid: u32) -> Vec<u32> {
    std::fs::read_to_string(format!("/proc/{pid}/task/{pid}/children"))
        .map(|text| {
            text.split_whitespace()
                .filter_map(|p| p.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(windows)]
fn children(pid: u32) -> Vec<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    // SAFETY: the snapshot handle is checked before use and closed once; the entry is zeroed with
    // its size set, as Process32FirstW requires.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut entry) != 0;
        while more {
            if entry.th32ParentProcessID == pid && entry.th32ProcessID != pid {
                out.push(entry.th32ProcessID);
            }
            more = Process32NextW(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_memory_of_a_process_and_its_children() {
        let mut child = crate::process::command(if cfg!(windows) { "ping" } else { "sleep" })
            .args(if cfg!(windows) {
                vec!["-n", "30", "127.0.0.1"]
            } else {
                vec!["30"]
            })
            .spawn()
            .unwrap();
        let me = std::process::id();
        assert!(children(me).contains(&child.id()));
        let got = resident(&[
            Probe {
                pid: me,
                tree: false,
            },
            Probe {
                pid: me,
                tree: true,
            },
            Probe {
                pid: u32::MAX - 7,
                tree: false,
            },
        ]);
        let _ = child.kill();
        let _ = child.wait();
        let alone = got[0].expect("this process has memory");
        assert!(alone > 0);
        assert!(got[1].expect("with children") > alone);
        assert_eq!(got[2], None);
        assert!(resident(&[]).is_empty());
    }
}
