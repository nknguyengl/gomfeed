//! The background agent's recent log lines for its window, as the server's window shows the
//! server's: the tails of `service.out.log` and `service.err.log`, merged oldest first, filtered by
//! level, with anything shaped like a key masked.
//!
//! Both files are written by the launcher (`apps/agent-launcher`) with the same names on macOS and
//! Windows. The out file holds `<ISO> text` lines from the agent; a line without a time there belongs
//! to the line before it. The error file holds `[launcher] <ISO> text` lines from the launcher and the
//! agent's own error output, which has no time (`INTEGRITY: …`, `hint: …`): those lines are the
//! agent's errors, dated by the next line with a time (the launcher's "agent … ended with …"), or by
//! the file's last write when none follows.
//!
//! The agent writes sentences, not levels: what it prints to its error output is an error, a retry,
//! a crash or a refused update a warning, the rest information.
use crate::app::{self, App, UiError};
use crate::server::logs::{Level, Line, MAX_LINES, Mask, Source, naive_ms, tails_of};
use crate::wizard::blocking;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;

const OUT: &str = "service.out.log";
const ERR: &str = "service.err.log";

/// The newest `limit` lines of the agent's logs at `level` or worse, oldest first. Keys are masked
/// before they leave the app. No logs folder, or no files in it yet, is an empty list.
#[tauri::command]
pub async fn agent_logs(
    state: State<'_, Arc<App>>,
    level: Level,
    limit: u32,
) -> Result<Vec<Line>, UiError> {
    let app = state.inner().clone();
    blocking(move || {
        let status = app.last().and_then(|s| s.status);
        let limit = (limit as usize).clamp(1, MAX_LINES);
        Ok(app::agent_logs_dir(status.as_ref())
            .map(|dir| read(&dir, level, limit))
            .unwrap_or_default())
    })
    .await
}

/// The last `limit` lines at `min` or worse, oldest first, masked.
pub fn read(dir: &Path, min: Level, limit: usize) -> Vec<Line> {
    let mask = Mask::new([]);
    let (mut lines, _) = unmasked(dir);
    lines.retain(|l| l.level >= min);
    let skip = lines.len().saturating_sub(limit.min(MAX_LINES));
    lines
        .into_iter()
        .skip(skip)
        .map(|mut l| {
            l.text = mask.apply(&l.text);
            l
        })
        .collect()
}

/// Every line of the ends of both files, oldest first, as written, and whether a file is there that
/// could not be read. Not for the window: nothing is masked.
pub(crate) fn unmasked(dir: &Path) -> (Vec<Line>, bool) {
    let mut lines: Vec<Line> = Vec::new();
    let mut unreadable = false;
    for (name, errors) in [(OUT, false), (ERR, true)] {
        let tails = tails_of(&files(dir, name));
        unreadable |= tails.unreadable;
        for (text, modified) in &tails.texts {
            lines.extend(parse_text(text, errors, *modified));
        }
    }
    // Stable: lines of one file keep their order when they share a time.
    lines.sort_by_key(|l| l.at);
    (lines, unreadable)
}

/// The file rolled over on Windows (`<name>.1`) before the live one, those that exist.
fn files(dir: &Path, name: &str) -> Vec<PathBuf> {
    let mut out = vec![dir.join(format!("{name}.1")), dir.join(name)];
    out.retain(|p| p.is_file());
    out
}

/// Lines of one file. `errors` is the error file; `modified` the file's last write, the time of lines
/// no line with a time dates.
fn parse_text(text: &str, errors: bool, modified: i64) -> Vec<Line> {
    let mut stamped: Vec<(Option<i64>, Source, Level, String)> = Vec::new();
    for raw in text.lines() {
        let raw = raw.trim_end_matches('\r');
        if raw.trim().is_empty() {
            continue;
        }
        let (launcher, rest) = match raw.strip_prefix("[launcher] ") {
            Some(rest) => (true, rest),
            None => (false, raw),
        };
        let source = if launcher {
            Source::Launcher
        } else {
            Source::Agent
        };
        match split_stamp(rest) {
            Some((at, text)) => stamped.push((
                Some(at),
                source,
                level(text, errors && !launcher),
                text.to_string(),
            )),
            // The agent's error output, whatever line it follows.
            None if errors && !launcher => {
                stamped.push((None, Source::Agent, Level::Error, rest.to_string()))
            }
            // A continuation keeps the source and level of the line it follows.
            None => {
                let (source, level) = match stamped.last() {
                    Some((_, s, l, _)) if !launcher => (*s, *l),
                    _ => (source, level(rest, errors && !launcher)),
                };
                stamped.push((None, source, level, rest.to_string()));
            }
        }
    }
    if errors {
        // Dated by the next line with a time: the agent's error comes before the launcher says it ended.
        let mut next = modified;
        for entry in stamped.iter_mut().rev() {
            next = *entry.0.get_or_insert(next);
        }
    } else {
        let mut last = stamped.iter().find_map(|(at, ..)| *at).unwrap_or(modified);
        for entry in stamped.iter_mut() {
            last = *entry.0.get_or_insert(last);
        }
    }
    stamped
        .into_iter()
        .map(|(at, source, level, text)| Line {
            at: at.unwrap_or(modified),
            source,
            level,
            text,
        })
        .collect()
}

/// `2026-12-12T09:31:27.566Z text` as the time in ms and the text. `None` without that stamp.
fn split_stamp(raw: &str) -> Option<(i64, &str)> {
    let (stamp, text) = raw.split_once(' ')?;
    let (date, time) = stamp.strip_suffix('Z')?.split_once('T')?;
    Some((naive_ms(date, time)?, text))
}

/// The agent's error output is an error; the launcher's "cannot …" too. A retry, a hub that could
/// not be reached, an update refused or rolled back, and an agent that crashed or will not start are
/// warnings.
fn level(text: &str, error_output: bool) -> Level {
    let t = text.to_ascii_lowercase();
    if error_output || t.starts_with("cannot ") {
        Level::Error
    } else if crashed(&t)
        || [
            "retrying",
            "unreachable",
            "failed",
            "failure",
            "could not",
            "refusing",
            "rejecting",
            "rolling back",
            "rolled back",
            "falling back",
            "dropped",
            "crashed",
            "pausing",
            "already running",
        ]
        .iter()
        .any(|w| t.contains(w))
    {
        Level::Warn
    } else {
        Level::Info
    }
}

/// The launcher's `agent <v> ended with exit <n> after <ms> ms` (`signal <n>` when killed, `spawn
/// failed`, as `Exit` in `apps/agent-launcher/src/process.rs` writes them) for any end but a clean
/// stop (0), a restart for an update (75) and an agent not set up yet (78): the codes
/// `apps/agent-launcher/src/contract.rs` names.
fn crashed(t: &str) -> bool {
    let Some((_, rest)) = t.split_once(" ended with ") else {
        return false;
    };
    let how = rest.split(" after ").next().unwrap_or(rest);
    let code = how.rsplit(' ').next().and_then(|n| n.parse::<i32>().ok());
    !(how.starts_with("exit") && matches!(code, Some(0 | 75 | 78)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEC_12_0931_UTC: i64 = 1_797_067_887_566;

    #[test]
    fn reads_agent_and_launcher_lines_with_their_level() {
        let out = concat!(
            "2026-12-12T09:31:27.566Z hub unreachable: fetch failed; retrying in 4.2s\n",
            "2026-12-12T09:33:15.213Z agent 0.1.10 (8a94) polling http://127.0.0.1:64786 with profiles Default; posting off\n",
            "2026-12-12T10:20:41.082Z hub answered 500; retrying in 0.7s\n",
        );
        let lines = parse_text(out, false, 0);
        assert_eq!(lines[0].at, DEC_12_0931_UTC);
        assert_eq!(
            lines[0].text,
            "hub unreachable: fetch failed; retrying in 4.2s"
        );
        let levels: Vec<Level> = lines.iter().map(|l| l.level).collect();
        assert_eq!(levels, [Level::Warn, Level::Info, Level::Warn]);
        assert!(lines.iter().all(|l| l.source == Source::Agent));

        let err = concat!(
            "[launcher] 2026-12-12T09:33:14.759Z started agent 0.1.10 (install dir) pid 47357\n",
            "[launcher] 2026-12-12T09:33:15.000Z cannot save launcher state: denied\n",
            "[launcher] 2026-12-12T09:33:16.000Z rejecting update: bad signature; keeping 0.1.10\n",
            "INTERNAL: boom\n",
            "hint: try again\n",
            "[launcher] 2026-12-12T09:33:17.000Z agent 0.1.10 ended with exit 70 after 12 ms\n",
        );
        let lines = parse_text(err, true, 0);
        let got: Vec<(Source, Level)> = lines.iter().map(|l| (l.source, l.level)).collect();
        assert_eq!(
            got,
            [
                (Source::Launcher, Level::Info),
                (Source::Launcher, Level::Error),
                (Source::Launcher, Level::Warn),
                (Source::Agent, Level::Error),
                (Source::Agent, Level::Error),
                (Source::Launcher, Level::Warn),
            ]
        );
        assert_eq!(
            lines[0].text,
            "started agent 0.1.10 (install dir) pid 47357"
        );
        // The agent's errors are dated by the launcher's next line, not by the start before them.
        assert_eq!(lines[3].at, lines[5].at);
        assert_eq!(lines[4].at, lines[5].at);
        assert!(lines[3].at > lines[2].at);
    }

    #[test]
    fn an_agent_error_after_a_launcher_line_is_the_agents_error() {
        let err = concat!(
            "[launcher] 2026-12-12T09:33:14.759Z started agent 0.1.10 (install dir) pid 1\n",
            "INTEGRITY: bundle changed; refusing to start\n",
        );
        let lines = parse_text(err, true, DEC_12_0931_UTC + 9_000_000);
        assert_eq!(lines[1].source, Source::Agent);
        assert_eq!(lines[1].level, Level::Error);
        assert_eq!(lines[1].at, DEC_12_0931_UTC + 9_000_000);
    }

    #[test]
    fn an_agent_that_ended_badly_is_a_warning() {
        for (text, want) in [
            (
                "agent 0.1.10 ended with exit 0 after 1906190 ms",
                Level::Info,
            ),
            ("agent 0.1.10 ended with exit 75 after 5 ms", Level::Info),
            ("agent 0.1.10 ended with exit 78 after 5 ms", Level::Info),
            ("agent 0.1.10 ended with exit 1 after 5 ms", Level::Warn),
            ("agent 0.1.10 ended with signal 9 after 5 ms", Level::Warn),
            (
                "agent 0.1.10 ended with spawn failed after 0 ms",
                Level::Warn,
            ),
            ("boot failure 1/3 for 0.1.10", Level::Warn),
            (
                "3 update restarts in a row without a usable version; pausing",
                Level::Warn,
            ),
            ("started agent 0.1.10 (install dir) pid 1", Level::Info),
        ] {
            assert_eq!(level(text, false), want, "{text}");
        }
    }

    #[test]
    fn dates_lines_before_the_first_time_by_the_file() {
        let lines = parse_text("INTEGRITY: refusing to start\n", true, 42);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].at, 42);
        assert_eq!(lines[0].level, Level::Error);
        assert_eq!(lines[0].source, Source::Agent);
    }

    #[test]
    fn merges_both_files_filters_and_masks_the_newest_lines() {
        let dir = crate::server::test_dir("agent-logs");
        std::fs::write(
            dir.join(OUT),
            concat!(
                "2026-12-12T09:00:01.000Z one\n",
                "2026-12-12T09:00:03.000Z hub unreachable: fetch failed; retrying in 1s\n",
                "2026-12-12T09:00:05.000Z sent with sk-ant-0123456789abcdef\n",
            ),
        )
        .unwrap();
        std::fs::write(
            dir.join(ERR),
            concat!(
                "[launcher] 2026-12-12T09:00:02.000Z started agent 0.1.10 (install dir) pid 1\n",
                "PROFILE_LOCKED: Chrome is open\n",
                "\tat stack line\n",
                "[launcher] 2026-12-12T09:00:04.000Z agent 0.1.10 ended with exit 1 after 2000 ms\n",
            ),
        )
        .unwrap();
        std::fs::write(
            dir.join(format!("{OUT}.1")),
            "2026-12-12T08:59:59.000Z older\n",
        )
        .unwrap();

        let all = read(&dir, Level::Info, 100);
        let texts: Vec<&str> = all.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "older",
                "one",
                "started agent 0.1.10 (install dir) pid 1",
                "hub unreachable: fetch failed; retrying in 1s",
                "PROFILE_LOCKED: Chrome is open",
                "\tat stack line",
                "agent 0.1.10 ended with exit 1 after 2000 ms",
                "sent with sk-••••",
            ]
        );
        let warnings = read(&dir, Level::Warn, 100);
        assert_eq!(warnings.len(), 4);
        let errors = read(&dir, Level::Error, 1);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].text, "\tat stack line");
        let last = read(&dir, Level::Info, 2);
        assert_eq!(last.len(), 2);
        assert_eq!(last[1].text, "sent with sk-••••");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn no_folder_is_no_lines() {
        let dir = crate::server::test_dir("agent-logs-none").join("missing");
        assert!(read(&dir, Level::Info, 100).is_empty());
    }
}
