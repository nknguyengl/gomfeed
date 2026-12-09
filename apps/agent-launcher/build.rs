// Pins the release public keys into the binary at compile time.
// Source of truth: `apps/agent/release/manifest-public-keys.txt` (one 64-char hex key per line,
// text after `#` and blank lines ignored, at most two keys for rotation). CI may point
// AGENT_LAUNCHER_KEYS_FILE at another file, e.g. a throwaway key for test-mode builds.
// A missing file pins no key: the launcher then runs only the installer's own version.
use std::path::PathBuf;
use std::{env, fs};

const MAX_KEYS: usize = 2;

fn main() {
    require_static_vcruntime();
    println!("cargo:rerun-if-env-changed=AGENT_LAUNCHER_KEYS_FILE");
    let manifest_dir =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let source = match env::var_os("AGENT_LAUNCHER_KEYS_FILE") {
        Some(p) => PathBuf::from(p),
        None => manifest_dir.join("../agent/release/manifest-public-keys.txt"),
    };
    println!("cargo:rerun-if-changed={}", source.display());

    let text = match fs::read_to_string(&source) {
        Ok(t) => t,
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && env::var_os("AGENT_LAUNCHER_KEYS_FILE").is_none() =>
        {
            println!(
                "cargo:warning=no pinned release key file at {}; building without keys",
                source.display()
            );
            String::new()
        }
        Err(e) => panic!("cannot read release key file {}: {e}", source.display()),
    };

    let mut keys = Vec::new();
    for (n, raw) in text.lines().enumerate() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.len() != 64 || !line.bytes().all(|b| b.is_ascii_hexdigit()) {
            panic!(
                "{}:{}: expected a 64-char hex ed25519 public key",
                source.display(),
                n + 1
            );
        }
        keys.push(line.to_ascii_lowercase());
    }
    if keys.is_empty() {
        println!(
            "cargo:warning=no release key pinned: the launcher built now refuses to run any version"
        );
    }
    if keys.len() > MAX_KEYS {
        panic!(
            "{}: at most {MAX_KEYS} pinned keys are allowed, found {}",
            source.display(),
            keys.len()
        );
    }

    let out =
        PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR")).join("pinned-keys.txt");
    fs::write(&out, keys.join("\n")).expect("write pinned key list");
}

// A Windows release build links the C runtime statically: a fresh Windows install has no Visual C++
// redistributable, and a dynamically linked gomfeed.exe stops there with "VCRUNTIME140.dll was not
// found" before it prints a word. Debug builds (tests) may link it dynamically.
fn require_static_vcruntime() {
    let msvc = env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|v| v == "msvc");
    let release = env::var("PROFILE").is_ok_and(|v| v == "release");
    let crt_static =
        env::var("CARGO_CFG_TARGET_FEATURE").is_ok_and(|v| v.split(',').any(|f| f == "crt-static"));
    if msvc && release && !crt_static {
        panic!(
            "a Windows release build must link the C runtime statically: \
             set RUSTFLAGS=\"-C target-feature=+crt-static\""
        );
    }
}
