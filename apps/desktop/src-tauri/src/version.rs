//! `MAJOR.MINOR.PATCH[-pre]` versions, compared the way the agent compares them: a pre-release sorts
//! before its release, and pre-release tags compare as plain strings.
use std::cmp::Ordering;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    core: [u64; 3],
    pre: Option<String>,
}

impl Version {
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let (core, pre) = match text.split_once('-') {
            Some((c, p)) if !p.is_empty() => (c, Some(p.to_string())),
            Some(_) => return None,
            None => (text, None),
        };
        let mut parts = core.split('.');
        let mut nums = [0u64; 3];
        for n in &mut nums {
            let part = parts.next()?;
            if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            *n = part.parse().ok()?;
        }
        if parts.next().is_some() {
            return None;
        }
        Some(Self { core: nums, pre })
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        self.core
            .cmp(&other.core)
            .then_with(|| match (&self.pre, &other.pre) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(b),
            })
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Whether `version` is below `floor`; an unreadable version counts as below.
pub fn is_below(version: &str, floor: &str) -> bool {
    match (Version::parse(version), Version::parse(floor)) {
        (Some(v), Some(f)) => v < f,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_releases_and_pre_releases() {
        assert!(is_below("0.1.1", "0.2.0"));
        assert!(!is_below("0.2.0", "0.2.0"));
        assert!(!is_below("0.10.0", "0.9.9"));
        assert!(is_below("0.2.0-test", "0.2.0"));
        assert!(!is_below("0.2.1-test", "0.2.0"));
        assert!(is_below("garbage", "0.2.0"));
        assert!(is_below("1.2", "0.0.1"));
        assert_eq!(Version::parse(" 1.2.3\n"), Version::parse("1.2.3"));
        assert_eq!(Version::parse("1.2.3-"), None);
    }
}
