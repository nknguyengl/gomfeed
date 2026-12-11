//! Per-service log files with a size cap: `hub.log` rolls over to `hub.log.1`, `.2`, … and the oldest
//! is dropped. The supervisor's own log, whose sentences carry no time, gets a UTC stamp per line.
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;

/// Bytes a log file reaches before it rolls over.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Rolled-over files kept beside the live one.
pub const KEEP: usize = 3;
/// The supervisor's event log: its lines are stamped, so the window can place them among the others.
pub const EVENTS: &str = "supervisor.log";

pub struct RotatingLog {
    path: PathBuf,
    max: u64,
    keep: usize,
    file: Option<File>,
    size: u64,
    stamped: bool,
}

impl RotatingLog {
    pub fn open(path: impl Into<PathBuf>) -> Self {
        Self::with_limits(path, MAX_BYTES, KEEP)
    }

    pub fn with_limits(path: impl Into<PathBuf>, max: u64, keep: usize) -> Self {
        let path = path.into();
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let stamped = path.file_name().is_some_and(|n| n == EVENTS);
        Self {
            path,
            max,
            keep,
            file: None,
            size,
            stamped,
        }
    }

    fn rolled(&self, n: usize) -> PathBuf {
        let mut name = self.path.clone().into_os_string();
        name.push(format!(".{n}"));
        name.into()
    }

    fn rotate(&mut self) {
        self.file = None;
        let _ = std::fs::remove_file(self.rolled(self.keep));
        for n in (1..self.keep).rev() {
            let _ = std::fs::rename(self.rolled(n), self.rolled(n + 1));
        }
        let _ = std::fs::rename(&self.path, self.rolled(1));
        self.size = 0;
    }

    /// Appends one line. Errors are dropped: a full disk must not stop the service it logs.
    pub fn line(&mut self, text: &str) {
        let text = if self.stamped {
            format!(
                "{} {text}",
                super::logs::utc_stamp(std::time::SystemTime::now())
            )
        } else {
            text.to_string()
        };
        let len = text.len() as u64 + 1;
        if self.size > 0 && self.size + len > self.max {
            self.rotate();
        }
        if self.file.is_none() {
            self.file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)
                .ok();
        }
        if let Some(file) = self.file.as_mut()
            && file.write_all(format!("{text}\n").as_bytes()).is_ok()
        {
            self.size += len;
        }
    }
}

pub type SharedLog = Arc<Mutex<RotatingLog>>;

pub fn shared(path: impl Into<PathBuf>) -> SharedLog {
    Arc::new(Mutex::new(RotatingLog::open(path)))
}

/// Copies `src` line by line into `log` on a thread of its own, until `src` closes.
pub fn pump(src: impl Read + Send + 'static, log: SharedLog) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(src);
        let mut raw = Vec::new();
        loop {
            raw.clear();
            match reader.read_until(b'\n', &mut raw) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = String::from_utf8_lossy(&raw);
                    log.lock()
                        .unwrap()
                        .line(text.trim_end_matches(['\r', '\n']));
                }
            }
        }
    })
}

/// The last `n` lines of a log, for an error message.
pub fn tail(path: &Path, n: usize) -> String {
    let text = std::fs::read(path)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolls_over_and_keeps_a_bounded_number_of_files() {
        let tmp = super::super::test_dir("log");
        let path = tmp.join("hub.log");
        let mut log = RotatingLog::with_limits(&path, 20, 2);
        for i in 0..10 {
            log.line(&format!("line {i:04}"));
        }
        drop(log);
        assert!(path.exists());
        assert!(tmp.join("hub.log.1").exists() && tmp.join("hub.log.2").exists());
        assert!(!tmp.join("hub.log.3").exists());
        for p in [&path, &tmp.join("hub.log.1")] {
            assert!(std::fs::metadata(p).unwrap().len() <= 20);
        }
        assert_eq!(tail(&path, 1), "line 0009");
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn stamps_only_the_supervisor_log() {
        let tmp = super::super::test_dir("log-stamp");
        RotatingLog::open(tmp.join(EVENTS)).line("the hub restarted");
        RotatingLog::open(tmp.join("hub.log")).line("plain");
        let events = tail(&tmp.join(EVENTS), 1);
        let (stamp, text) = events.split_once(' ').unwrap();
        assert!(stamp.len() == 20 && stamp.ends_with('Z'), "{stamp}");
        assert_eq!(text, "the hub restarted");
        assert_eq!(tail(&tmp.join("hub.log"), 1), "plain");
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn pumps_a_stream_into_the_log() {
        let tmp = super::super::test_dir("log-pump");
        let log = shared(tmp.join("web.log"));
        pump(&b"one\r\ntwo\n"[..], log.clone()).join().unwrap();
        assert_eq!(tail(&tmp.join("web.log"), 5), "one\ntwo");
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
