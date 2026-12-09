//! The Gomfeed address a member types: made into an origin the agent accepts, and checked to answer
//! as a Gomfeed before the login opens a browser on it.
use crate::cli::{CliError, is_loopback_http};
use std::time::Duration;

/// What the web app answers at every Gomfeed address, the hub's own reply passed through.
const PROBE_PATH: &str = "/api/public-config";
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// The origin of what the member typed: `https://` is added when no scheme is given, and a path is
/// dropped. Only `https`, or `http` on this computer, is accepted, as the agent requires.
pub fn normalize(input: &str) -> Result<String, CliError> {
    let typed = input.trim();
    let bad = || {
        CliError::new(
            "BAD_ADDRESS",
            format!("\"{typed}\" is not a Gomfeed address"),
        )
    };
    if typed.is_empty() || typed.contains(char::is_whitespace) {
        return Err(bad());
    }
    let full = if typed.contains("://") {
        typed.to_string()
    } else {
        format!("https://{typed}")
    };
    let origin = origin(&full).ok_or_else(bad)?;
    if origin.starts_with("https://") || is_loopback_http(&origin) {
        Ok(origin)
    } else {
        Err(bad())
    }
}

/// `scheme://host[:port]` of an http(s) URL, lower-cased; `None` without a host.
pub fn origin(url: &str) -> Option<String> {
    let lower = url.trim().to_ascii_lowercase();
    let (scheme, rest) = lower.split_once("://")?;
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    if host.is_empty() || host.contains('@') || host.starts_with(':') {
        return None;
    }
    Some(format!("{scheme}://{host}"))
}

/// Whether two addresses are the same Gomfeed: the same origin.
pub fn same_origin(a: &str, b: &str) -> bool {
    matches!((origin(a), origin(b)), (Some(x), Some(y)) if x == y)
}

/// Asks the address for Gomfeed's public settings: a Gomfeed answers 200 with JSON.
pub fn probe(origin: &str) -> Result<(), CliError> {
    let unreachable =
        |detail: String| CliError::new("UNREACHABLE", format!("{origin} did not answer: {detail}"));
    let reply = ureq::AgentBuilder::new()
        .timeout(PROBE_TIMEOUT)
        .redirects(0)
        .build()
        .get(&format!("{origin}{PROBE_PATH}"))
        .call()
        .map_err(|e| unreachable(e.to_string()))?;
    if reply.status() != 200 {
        return Err(unreachable(format!("HTTP {}", reply.status())));
    }
    let body = reply
        .into_string()
        .map_err(|e| unreachable(e.to_string()))?;
    serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .filter(serde_json::Value::is_object)
        .map(|_| ())
        .ok_or_else(|| unreachable("the answer is not Gomfeed's".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn a_typed_address_becomes_an_origin() {
        assert_eq!(
            normalize("gomfeed.tail1234.ts.net").unwrap(),
            "https://gomfeed.tail1234.ts.net"
        );
        assert_eq!(
            normalize(" https://Gomfeed.Tail1234.ts.net/dashboard?x=1 ").unwrap(),
            "https://gomfeed.tail1234.ts.net"
        );
        assert_eq!(
            normalize("http://127.0.0.1:3000/").unwrap(),
            "http://127.0.0.1:3000"
        );
        assert_eq!(
            normalize("http://localhost:3000").unwrap(),
            "http://localhost:3000"
        );
    }

    #[test]
    fn only_https_or_this_computer_is_accepted() {
        for bad in [
            "",
            "   ",
            "http://192.168.1.20:3000",
            "http://gomfeed.example.com",
            "ftp://gomfeed.example.com",
            "https://",
            "https://user@evil.example",
            "two words",
        ] {
            assert_eq!(normalize(bad).unwrap_err().code, "BAD_ADDRESS", "{bad}");
        }
    }

    #[test]
    fn the_same_gomfeed_is_the_same_origin() {
        assert!(same_origin(
            "http://127.0.0.1:51234",
            "http://127.0.0.1:51234/"
        ));
        assert!(same_origin("https://A.ts.net/x", "https://a.ts.net"));
        assert!(!same_origin(
            "http://127.0.0.1:51234",
            "http://127.0.0.1:51235"
        ));
        assert!(!same_origin("https://a.ts.net", "http://a.ts.net"));
        assert!(!same_origin("", ""));
    }

    /// Serves one request with `reply` on a free loopback port.
    fn serve_once(reply: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(reply.as_bytes());
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn a_gomfeed_answers_with_its_settings() {
        let ok = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        );
        assert!(probe(&ok).is_ok());
        let html = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>",
        );
        assert_eq!(probe(&html).unwrap_err().code, "UNREACHABLE");
        let missing =
            serve_once("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert_eq!(probe(&missing).unwrap_err().code, "UNREACHABLE");
    }

    #[test]
    fn nothing_listening_is_unreachable() {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let err = probe(&format!("http://127.0.0.1:{port}")).unwrap_err();
        assert_eq!(err.code, "UNREACHABLE");
    }
}
