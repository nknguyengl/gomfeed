//! When the automatic backup runs: daily or on one weekday, at a time of day in the computer's own
//! time zone. A run missed while the computer was off is taken at the first check after.
use jiff::{Timestamp, ToSpan, Zoned, civil::Weekday};
use serde::{Deserialize, Serialize};

/// How often the automatic backup runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Every {
    Daily,
    Weekly,
}

/// When the automatic backup runs, in the computer's own time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Schedule {
    pub enabled: bool,
    pub every: Every,
    /// For `Weekly`: 1 is Monday, 7 is Sunday.
    pub weekday: i8,
    /// `HH:MM`, 24-hour.
    pub at: String,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            enabled: true,
            every: Every::Daily,
            weekday: 1,
            at: "02:00".into(),
        }
    }
}

impl Schedule {
    /// The hour and minute of `at`, when it is a real time of day.
    pub fn time(&self) -> Option<(i8, i8)> {
        let (h, m) = self.at.split_once(':')?;
        if h.len() != 2 || m.len() != 2 {
            return None;
        }
        let (h, m) = (h.parse::<i8>().ok()?, m.parse::<i8>().ok()?);
        ((0..24).contains(&h) && (0..60).contains(&m)).then_some((h, m))
    }

    /// Whether the schedule can be saved as it is.
    pub fn valid(&self) -> bool {
        self.time().is_some() && (1..=7).contains(&self.weekday)
    }

    /// The runs on or near the day of `now`, nearest first in the direction asked for.
    fn slots(&self, now: &Zoned, forward: bool) -> impl Iterator<Item = Timestamp> + '_ {
        let time = self.time();
        let weekday = Weekday::from_monday_one_offset(self.weekday).ok();
        let today = now.date();
        let tz = now.time_zone().clone();
        (0..=8i64).filter_map(move |n| {
            let (h, m) = time?;
            let day = today
                .checked_add(if forward { n } else { -n }.days())
                .ok()?;
            if self.every == Every::Weekly && Some(day.weekday()) != weekday {
                return None;
            }
            // A time that a clock change skips runs just after it; a repeated one runs the first time.
            Some(day.at(h, m, 0, 0).to_zoned(tz.clone()).ok()?.timestamp())
        })
    }

    /// The last run time at or before `now`.
    pub fn previous(&self, now: &Zoned) -> Option<Timestamp> {
        self.slots(now, false).find(|t| *t <= now.timestamp())
    }

    /// The next run time after `now`, or none when the schedule is off.
    pub fn next(&self, now: &Zoned) -> Option<Timestamp> {
        if !self.enabled {
            return None;
        }
        self.slots(now, true).find(|t| *t > now.timestamp())
    }

    /// Whether a run is due at `now`, given when the last automatic backup was taken: one run time
    /// has passed since. A computer that was off at that time runs it at the first check after.
    pub fn due(&self, last: Option<Timestamp>, now: &Zoned) -> bool {
        self.enabled
            && self
                .previous(now)
                .is_some_and(|slot| last.is_none_or(|last| last < slot))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> Zoned {
        format!("{s}[Asia/Ho_Chi_Minh]").parse().unwrap()
    }

    fn ts(s: &str) -> Timestamp {
        at(s).timestamp()
    }

    fn daily(time: &str) -> Schedule {
        Schedule {
            at: time.into(),
            ..Schedule::default()
        }
    }

    #[test]
    fn reads_only_real_times() {
        assert_eq!(daily("02:00").time(), Some((2, 0)));
        assert_eq!(daily("23:59").time(), Some((23, 59)));
        for bad in ["24:00", "2:00", "02:60", "02-00", "", "ab:cd", "-1:00"] {
            assert!(!daily(bad).valid(), "{bad}");
        }
        assert!(
            !Schedule {
                weekday: 0,
                ..Schedule::default()
            }
            .valid()
        );
        assert!(
            !Schedule {
                weekday: 8,
                ..Schedule::default()
            }
            .valid()
        );
    }

    #[test]
    fn daily_runs_once_after_its_time_and_catches_up() {
        let s = daily("02:00");
        assert!(!s.due(Some(ts("2026-12-10T02:00:05")), &at("2026-12-10T10:00")));
        assert!(s.due(Some(ts("2026-12-09T02:00:05")), &at("2026-12-10T02:00")));
        assert!(!s.due(Some(ts("2026-12-09T02:00:05")), &at("2026-12-10T01:59")));
        // Off at 02:00 for three days: one run when it is back.
        assert!(s.due(Some(ts("2026-12-07T02:00:05")), &at("2026-12-10T09:00")));
        assert!(s.due(None, &at("2026-12-10T01:00")));
        assert_eq!(
            s.next(&at("2026-12-10T01:00")),
            Some(ts("2026-12-10T02:00"))
        );
        assert_eq!(
            s.next(&at("2026-12-10T02:00")),
            Some(ts("2026-12-11T02:00"))
        );
    }

    #[test]
    fn midnight_and_the_end_of_a_month() {
        let s = daily("00:00");
        assert_eq!(
            s.previous(&at("2026-12-31T23:59")),
            Some(ts("2026-12-31T00:00"))
        );
        assert_eq!(
            s.next(&at("2026-12-31T23:59")),
            Some(ts("2027-01-01T00:00"))
        );
        assert!(s.due(Some(ts("2026-12-31T00:00:30")), &at("2027-01-01T00:00")));
        let late = daily("23:30");
        assert_eq!(
            late.previous(&at("2027-01-01T00:10")),
            Some(ts("2026-12-31T23:30"))
        );
    }

    #[test]
    fn weekly_waits_for_its_day() {
        // 2026-12-10 is a Thursday.
        let s = Schedule {
            every: Every::Weekly,
            weekday: 1,
            ..daily("02:00")
        };
        assert_eq!(
            s.previous(&at("2026-12-10T12:00")),
            Some(ts("2026-12-07T02:00"))
        );
        assert_eq!(
            s.next(&at("2026-12-10T12:00")),
            Some(ts("2026-12-14T02:00"))
        );
        assert!(!s.due(Some(ts("2026-12-07T02:01")), &at("2026-12-13T23:00")));
        assert!(s.due(Some(ts("2026-12-07T02:01")), &at("2026-12-14T02:00")));
        let sunday = Schedule {
            weekday: 7,
            ..s.clone()
        };
        assert_eq!(
            sunday.next(&at("2026-12-13T02:00")),
            Some(ts("2026-12-20T02:00"))
        );
    }

    #[test]
    fn off_is_never_due() {
        let s = Schedule {
            enabled: false,
            ..Schedule::default()
        };
        assert!(!s.due(None, &at("2026-12-10T12:00")));
        assert_eq!(s.next(&at("2026-12-10T12:00")), None);
    }

    #[test]
    fn a_clock_change_moves_a_skipped_time_forward() {
        // 2027-03-14 02:30 does not exist in New York; the run happens at 03:30.
        let s = daily("02:30");
        let now: Zoned = "2027-03-14T12:00[America/New_York]".parse().unwrap();
        let slot: Zoned = "2027-03-14T03:30[America/New_York]".parse().unwrap();
        assert_eq!(s.previous(&now), Some(slot.timestamp()));
    }
}
