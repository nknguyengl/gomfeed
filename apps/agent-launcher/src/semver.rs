//! Semver precedence, a port of `compareVersions` in `apps/agent/src/version.ts`, and the
//! `AgentVersion` name check from `packages/contracts/src/agent-protocol.ts`.
use std::cmp::Ordering;

/// The `AgentVersion` regex that `is_agent_version` implements by hand.
pub const VERSION_PATTERN: &str = r"^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?$";

struct Parsed<'a> {
    core: [u64; 3],
    pre: Vec<&'a str>,
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '.' || c == '-'
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// Mirrors `/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/` on the trimmed input.
fn parse(v: &str) -> Option<Parsed<'_>> {
    let v = v.trim();
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) => {
            if p.is_empty() || !p.chars().all(is_ident_char) {
                return None;
            }
            (c, Some(p))
        }
        None => (v, None),
    };
    let mut parts = core.split('.');
    let mut nums = [0u64; 3];
    for n in &mut nums {
        let p = parts.next()?;
        if !digits(p) {
            return None;
        }
        *n = p.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(Parsed {
        core: nums,
        pre: pre.map(|p| p.split('.').collect()).unwrap_or_default(),
    })
}

/// Semver precedence; `None` when either side does not parse.
pub fn compare(a: &str, b: &str) -> Option<Ordering> {
    let va = parse(a)?;
    let vb = parse(b)?;
    let core = va.core.cmp(&vb.core);
    if core != Ordering::Equal {
        return Some(core);
    }
    // A release outranks its pre-releases (1.0.0 > 1.0.0-rc.1).
    if va.pre.is_empty() || vb.pre.is_empty() {
        return Some(vb.pre.len().cmp(&va.pre.len()));
    }
    for i in 0..va.pre.len().max(vb.pre.len()) {
        let (pa, pb) = match (va.pre.get(i), vb.pre.get(i)) {
            (None, _) => return Some(Ordering::Less),
            (_, None) => return Some(Ordering::Greater),
            (Some(a), Some(b)) => (*a, *b),
        };
        if pa == pb {
            continue;
        }
        let ord = match (digits(pa), digits(pb)) {
            // Numeric identifiers compare by value; JS compares them as Numbers.
            (true, true) => match (pa.parse::<u64>(), pb.parse::<u64>()) {
                (Ok(x), Ok(y)) => x.cmp(&y),
                _ => pa.len().cmp(&pb.len()).then_with(|| pa.cmp(pb)),
            },
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => pa.cmp(pb),
        };
        if ord != Ordering::Equal {
            return Some(ord);
        }
    }
    Some(Ordering::Equal)
}

/// True when `a` is strictly newer than `b`; unparseable never counts as newer (fail closed).
pub fn is_newer(a: &str, b: &str) -> bool {
    compare(a, b) == Some(Ordering::Greater)
}

/// True when `a` is strictly older than `b`; unparseable counts as older (fail closed).
pub fn is_older(a: &str, b: &str) -> bool {
    compare(a, b).is_none_or(|o| o == Ordering::Less)
}

/// `AgentVersion`: `^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?$`. Such a name is also a
/// single safe path segment (no separators), so pointer files cannot escape `versions/`.
pub fn is_agent_version(v: &str) -> bool {
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (v, None),
    };
    if let Some(p) = pre
        && (p.is_empty() || p.len() > 32 || !p.chars().all(is_ident_char))
    {
        return false;
    }
    let parts: Vec<&str> = core.split('.').collect();
    let limits = [4, 4, 6];
    parts.len() == 3
        && parts
            .iter()
            .zip(limits)
            .all(|(p, max)| digits(p) && p.len() <= max)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_like_semver() {
        let ordered = [
            "0.9.0",
            "1.0.0-alpha",
            "1.0.0-alpha.1",
            "1.0.0-alpha.beta",
            "1.0.0-beta",
            "1.0.0-beta.2",
            "1.0.0-beta.11",
            "1.0.0-rc.1",
            "1.0.0",
            "1.0.1",
            "1.10.0",
            "2.0.0",
        ];
        for (i, a) in ordered.iter().enumerate() {
            for (j, b) in ordered.iter().enumerate() {
                assert_eq!(compare(a, b), Some(i.cmp(&j)), "{a} vs {b}");
            }
        }
    }

    #[test]
    fn rejects_unparseable() {
        for bad in [
            "",
            "1.0",
            "v1.0.0",
            "1.0.0-",
            "1.0.0+build",
            "1.0.0.0",
            "a.b.c",
        ] {
            assert_eq!(compare(bad, "1.0.0"), None, "{bad:?}");
        }
        assert!(!is_newer("garbage", "1.0.0"));
        assert!(is_older("garbage", "1.0.0"));
    }

    #[test]
    fn agent_version_names() {
        for ok in [
            "0.0.1",
            "1.2.3",
            "9999.9999.999999",
            "1.0.0-rc.1",
            "1.0.0-a-b",
        ] {
            assert!(is_agent_version(ok), "{ok}");
        }
        for bad in [
            "",
            "1.0",
            "01.0.0.0",
            "10000.0.0",
            "1.0.0-",
            "../1.0.0",
            "1.0.0/x",
            "1.0.0\n",
            " 1.0.0",
            "1.0.0-x/y",
        ] {
            assert!(!is_agent_version(bad), "{bad:?}");
        }
        assert!(!is_agent_version(&format!("1.0.0-{}", "a".repeat(33))));
    }
}
