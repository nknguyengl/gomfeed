//! Line logger. stderr by default (launchd collects it on macOS); the Windows service redirects it
//! to the service log file because a GUI-subsystem process has no console.
use std::io::Write;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static SINK: Mutex<Option<Box<dyn Write + Send>>> = Mutex::new(None);

pub fn set_sink(sink: Box<dyn Write + Send>) {
    if let Ok(mut guard) = SINK.lock() {
        *guard = Some(sink);
    }
}

pub fn log(msg: &str) {
    let line = format!("[launcher] {} {msg}\n", utc_now_iso());
    let mut guard = match SINK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    match guard.as_mut() {
        Some(sink) => {
            // Logging must never take the supervisor down; a failed write is dropped.
            let _ = sink.write_all(line.as_bytes()).and_then(|()| sink.flush());
        }
        None => eprint!("{line}"),
    }
}

/// Current UTC time as `YYYY-MM-DDTHH:MM:SS.mmmZ`, the format of JavaScript's `toISOString`.
pub fn utc_now_iso() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    iso_from_unix_millis(u64::try_from(ms).unwrap_or(u64::MAX))
}

pub fn iso_from_unix_millis(ms: u64) -> String {
    let secs = ms / 1_000;
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rem = secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600,
        rem % 3_600 / 60,
        rem % 60,
        ms % 1_000
    )
}

#[cfg(test)]
mod tests {
    use super::iso_from_unix_millis;

    #[test]
    fn formats_like_to_iso_string() {
        assert_eq!(iso_from_unix_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso_from_unix_millis(951_782_400_000),
            "2000-02-29T00:00:00.000Z"
        );
        assert_eq!(
            iso_from_unix_millis(1_795_741_445_007),
            "2026-11-27T01:04:05.007Z"
        );
    }
}
