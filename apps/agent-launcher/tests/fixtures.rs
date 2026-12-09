//! Cross-checks against the fixtures the agent's vitest suite reads too
//! (`apps/agent/test/fixtures/release/`): protocol constants, semver order, path rules, per-user
//! directories, and the signed sample trees.
use agent_launcher::contract::*;
use agent_launcher::manifest::{
    INTEGRITY_CODES, MANIFEST_FILE, PLATFORMS, SIGNATURE_FILE, is_safe_relative_path,
    parse_key_list, verify_tree,
};
use agent_launcher::paths::{ENV_HOME_OVERRIDE, PathEnv, dirs_for};
use agent_launcher::semver::{VERSION_PATTERN, compare, is_agent_version};
use agent_launcher::state::LauncherState;
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../agent/test/fixtures/release")
}

fn load(name: &str) -> Value {
    let path = fixtures().join(name);
    let bytes =
        std::fs::read(&path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{} is not JSON: {e}", path.display()))
}

fn strs(v: &Value) -> Vec<&str> {
    v.as_array()
        .expect("array")
        .iter()
        .map(|s| s.as_str().expect("string"))
        .collect()
}

fn int(v: &Value) -> i64 {
    v.as_i64().expect("integer")
}

#[test]
fn protocol_constants_match_the_contract() {
    let c = load("contract.json");
    let codes = &c["exitCodes"];
    assert_eq!(int(&codes["stopped"]), i64::from(EXIT_OK));
    assert_eq!(
        int(&codes["restartForUpdate"]),
        i64::from(EXIT_RESTART_FOR_UPDATE)
    );
    assert_eq!(int(&codes["notReady"]), i64::from(EXIT_NOT_READY));
    assert_eq!(
        int(&codes["integrityFailed"]),
        i64::from(EXIT_INTEGRITY_FAILURE)
    );
    assert_eq!(
        int(&c["startupWindowSeconds"]),
        i64::try_from(BOOT_WINDOW.as_secs()).unwrap()
    );
    assert_eq!(int(&c["bootFailureLimit"]), i64::from(BOOT_FAILURE_LIMIT));
    assert_eq!(strs(&c["integrityCodes"]), INTEGRITY_CODES);
    assert_eq!(strs(&c["platforms"]), PLATFORMS);
    assert_eq!(c["versionPattern"], VERSION_PATTERN);

    let files = &c["updateFiles"];
    assert_eq!(files["current"], CURRENT_FILE);
    assert_eq!(files["previous"], PREVIOUS_FILE);
    assert_eq!(files["next"], NEXT_FILE);
    assert_eq!(files["launcherState"], STATE_FILE);
    assert_eq!(files["launcherLock"], LOCK_FILE);
    assert_eq!(files["versionsDir"], VERSIONS_DIR);
    assert_eq!(c["manifestFiles"]["manifest"], MANIFEST_FILE);
    assert_eq!(c["manifestFiles"]["signature"], SIGNATURE_FILE);
    assert_eq!(c["launcherEnv"]["installRoot"], ENV_INSTALL_ROOT);
    assert_eq!(c["launcherEnv"]["version"], ENV_VERSION);
    assert_eq!(c["launcherEnv"]["home"], ENV_HOME_OVERRIDE);
}

#[test]
fn launcher_state_example_round_trips() {
    let example = &load("contract.json")["launcherStateExample"];
    let state = LauncherState::from_json(example);
    assert_eq!(state.bad, ["1.2.4"]);
    assert_eq!(state.boot_failures.as_ref().map(|b| b.count), Some(3));
    assert_eq!(
        state.last_rollback.as_ref().map(|r| r.to.as_str()),
        Some("1.2.3")
    );
    assert_eq!(&state.to_json(), example);
}

#[test]
fn version_order_matches_compare_versions() {
    let f = load("version-order.json");
    let asc = strs(&f["ascending"]);
    for (i, a) in asc.iter().enumerate() {
        for (j, b) in asc.iter().enumerate() {
            assert_eq!(compare(a, b), Some(i.cmp(&j)), "{a} vs {b}");
        }
    }
    for pair in f["equal"].as_array().expect("equal") {
        let p = strs(pair);
        assert_eq!(compare(p[0], p[1]), Some(Ordering::Equal), "{p:?}");
    }
    for bad in strs(&f["unparseable"]) {
        assert_eq!(compare(bad, "1.0.0"), None, "{bad:?}");
        assert_eq!(compare("1.0.0", bad), None, "{bad:?}");
    }
    for ok in strs(&f["names"]["valid"]) {
        assert!(is_agent_version(ok), "{ok:?} should be a valid name");
    }
    for bad in strs(&f["names"]["invalid"]) {
        assert!(!is_agent_version(bad), "{bad:?} should be an invalid name");
    }
}

#[test]
fn manifest_path_rules_match() {
    let f = load("paths.json");
    for ok in strs(&f["manifestPaths"]["valid"]) {
        assert!(is_safe_relative_path(ok), "{ok:?} should be valid");
    }
    for bad in strs(&f["manifestPaths"]["invalid"]) {
        assert!(!is_safe_relative_path(bad), "{bad:?} should be invalid");
    }
}

#[test]
fn update_dirs_match_the_agent() {
    let f = load("paths.json");
    for case in f["updateDirs"].as_array().expect("updateDirs") {
        let name = case["name"].as_str().expect("name");
        let platform = case["platform"].as_str().expect("platform");
        let env: BTreeMap<String, String> = case["env"]
            .as_object()
            .expect("env")
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().expect("env value").to_owned()))
            .collect();
        let cwd = if platform == "win32" {
            "C:\\cwd"
        } else {
            "/cwd"
        };
        let dirs = dirs_for(&PathEnv {
            platform,
            home: case["home"].as_str().expect("home"),
            cwd,
            env: &env,
        });
        let expect = &case["expect"];
        assert_eq!(
            dirs.data_dir,
            expect["dataDir"].as_str().expect("dataDir"),
            "{name}: dataDir"
        );
        assert_eq!(
            dirs.local_dir,
            expect["localDir"].as_str().expect("localDir"),
            "{name}: localDir"
        );
        assert_eq!(
            dirs.updates_dir,
            expect["updatesDir"].as_str().expect("updatesDir"),
            "{name}: updatesDir"
        );
    }
}

#[test]
fn signed_sample_trees_verify_as_expected() {
    let base = fixtures().join("manifests");
    let key_text = std::fs::read_to_string(base.join("test-public-key.txt")).expect("test key");
    let keys = parse_key_list(&key_text).expect("test key parses");
    assert_eq!(keys.len(), 1);
    let cases = load("manifests/cases.json");
    let cases = cases["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().expect("name");
        let dir = base.join(case["dir"].as_str().expect("dir"));
        let version = case["version"].as_str().expect("version");
        let platform = case["platform"].as_str().expect("platform");
        let result = verify_tree(&dir, version, platform, &keys);
        match case["expect"].as_str().expect("expect") {
            "OK" => {
                let files = result.unwrap_or_else(|e| panic!("{name}: expected OK, got {e}"));
                assert_eq!(
                    Some(files as u64),
                    case["files"].as_u64(),
                    "{name}: file count"
                );
            }
            code => {
                let err = result
                    .err()
                    .unwrap_or_else(|| panic!("{name}: expected {code}, got OK"));
                assert_eq!(err.code(), Some(code), "{name}: {err}");
            }
        }
    }
}

/// A release directory that is itself a symlink is refused, even when it points at a valid tree.
#[cfg(unix)]
#[test]
fn symlinked_release_directories_are_refused() {
    let base = fixtures().join("manifests");
    let key_text = std::fs::read_to_string(base.join("test-public-key.txt")).expect("test key");
    let keys = parse_key_list(&key_text).expect("test key parses");
    let doc = load("manifests/cases.json");
    let cases = doc["symlinkRoots"].as_array().expect("symlinkRoots");
    assert!(!cases.is_empty());
    let tmp = std::env::temp_dir().join(format!("launcher-symlink-roots-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    for case in cases {
        let name = case["name"].as_str().expect("name");
        let version = case["version"].as_str().expect("version");
        let target = base.join(case["target"].as_str().expect("target"));
        let link = tmp.join(version);
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let result = verify_tree(
            &link,
            version,
            case["platform"].as_str().expect("platform"),
            &keys,
        );
        let err = result
            .err()
            .unwrap_or_else(|| panic!("{name}: expected an error, got OK"));
        assert_eq!(err.code(), case["expect"].as_str(), "{name}: {err}");
        let path = case["path"].as_str().expect("path");
        assert!(
            matches!(&err, agent_launcher::manifest::VerifyError::NotRegular(p) if p == path),
            "{name}: {err:?}"
        );
        // Through the real directory the same tree passes, so the link alone caused the refusal.
        assert!(
            verify_tree(&target, version, case["platform"].as_str().unwrap(), &keys).is_ok(),
            "{name}"
        );
        std::fs::remove_file(&link).unwrap();
    }
    let _ = std::fs::remove_dir_all(&tmp);
}
