use super::*;
use crate::server::diagnostic_facts::{AccountHealth, Accounts, FailedRead};
use crate::server::logs::{Level, Line};
use crate::server::{Health, Phase, Status, test_dir};
use std::collections::HashMap;
use std::io::Read;

const JOB: &str = "11111111-2222-4333-8444-555555555555";
const AT: &str = "2026-12-24T03:00:00Z";

fn agent_status(profiles: &[&str]) -> AgentStatus {
    serde_json::from_value(json!({
        "loggedIn": true,
        "version": "0.1.12",
        "profiles": profiles.iter().map(|p| json!({ "name": p, "chromeProfile": true })).collect::<Vec<_>>(),
    }))
    .unwrap()
}

fn doctor(checks: Value, profiles: Value) -> Doctor {
    serde_json::from_value(json!({ "checks": checks, "profiles": profiles })).unwrap()
}

fn server(logs: &Path) -> ServerFacts {
    ServerFacts {
        logs: logs.to_path_buf(),
        status: Status {
            phase: Phase::Running,
            postgres: Health::Up,
            hub: Health::Up,
            web: Health::Up,
            ..Status::default()
        },
        version: Some("0.1.12".into()),
        database: Facts {
            accounts: Ok(Accounts::default()),
            failed_reads: Ok(Vec::new()),
        },
    }
}

fn owner() -> Owner {
    Owner {
        home: Some("/Users/lan.tester".into()),
        names: vec!["lan.tester".into(), "may-cua-lan".into()],
    }
}

/// The bundle as someone who gets the file reads it: written to a zip, then unpacked.
fn unzip(contents: &Contents) -> HashMap<String, String> {
    let dir = test_dir("diagnostics-zip");
    let path = dir.join("bundle.zip");
    write_zip(&path, &contents.files, &jiff::Zoned::now()).unwrap();
    let mut zip = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
    let mut out = HashMap::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).unwrap();
        let mut text = String::new();
        entry.read_to_string(&mut text).unwrap();
        out.insert(entry.name().to_string(), text);
    }
    std::fs::remove_dir_all(dir).unwrap();
    out
}

fn manifest(files: &HashMap<String, String>) -> Value {
    serde_json::from_str(&files["manifest.json"]).unwrap()
}

fn log_line(at: &str, text: &str) -> String {
    format!("{at} {text}\n")
}

/// Every kind of data the bundle must not hold, each made up and written where it could turn up.
const FORBIDDEN: &[&str] = &[
    // Keys and passwords.
    "gfk_a1B2c3D4_Zz9yX8wV7uT6sR5qP4",
    "Zz9yX8wV7uT6sR5qP4",
    "sk-proj-abcdefghij0123456789",
    "enr_0123456789abcdefghijABCDEFGHIJ0123",
    "dev_0123456789abcdefghijABCDEFGHIJ0123456789xyz",
    "hunter2hunter2",
    "100000000000042",
    "c_user",
    // People and accounts.
    "lan.khach@shop.example.vn",
    "lan.khach",
    "Trần Thị Ổi",
    "Ổi",
    "lanshop",
    "Hội mua bán",
    "Sales Lan",
    "may-cua-lan",
    "lan.tester",
    "/Users/",
    // Addresses: a group, a post, a comment.
    "/groups/",
    "987654321",
    "comment_id",
    // What people wrote.
    "Cần mua máy lọc nước",
    "máy lọc",
    "0901234567",
];

fn write_forbidden_logs(agent_logs: &Path, server_logs: &Path) {
    let post = "Cần mua máy lọc nước, gọi 0901234567 gặp Ổi";
    let url = "https://www.facebook.com/groups/987654321/posts/987654321/?comment_id=987654321";
    let mut out = String::new();
    for text in [
        format!(
            "agent 0.1.12 ({JOB}) polling https://lan.khach.example.vn with profiles Sales Lan, Default; posting on"
        ),
        format!("job {JOB} attempt 1 read.feed facebook.group profile=Sales Lan"),
        format!("job {JOB} attempt 1 read.replies facebook {url} profile=Sales Lan"),
        format!(
            "job {JOB} attempt 2 write.comment facebook {url} key=lanshop-987654321 profile=Sales Lan"
        ),
        format!("job {JOB} attempt 1 failed UPSTREAM_BROKEN: the page said \"{post}\" at {url}"),
        format!("{post} {url} c_user=100000000000042"),
        "secret rotation failed, will retry: dev_0123456789abcdefghijABCDEFGHIJ0123456789xyz"
            .into(),
        "could not prepare the job folder /Users/lan.tester/x: lan.khach@shop.example.vn".into(),
    ] {
        out.push_str(&log_line("2026-12-24T02:00:00.000Z", &text));
    }
    out.push_str(&format!("    {post}\n"));
    std::fs::write(agent_logs.join("service.out.log"), out).unwrap();
    std::fs::write(
        agent_logs.join("service.err.log"),
        "NEED_LOGIN: Sales Lan is signed out of /Users/lan.tester\nLANSHOP: lanshop\nhint: use enr_0123456789abcdefghijABCDEFGHIJ0123\n\
             [launcher] 2026-12-24T02:00:01.000Z install root /Users/lan.tester/app, updates dir /Users/lan.tester/up, 1 pinned key(s)\n\
             [launcher] 2026-12-24T02:00:02.000Z cannot open /Users/lan.tester/x: denied\n",
    )
    .unwrap();

    let failed_query = format!(
        "Failed query: insert into \"items\" (\"text\") values ($1)\nparams: {post},lanshop,lan.khach@shop.example.vn"
    );
    let hub = [
        json!({"level":50,"time":1787536800000i64,"name":"hub","jobId":JOB,"job":"collect.run","msg":"job failed",
            "err":{"type":"DrizzleQueryError","message":failed_query,"stack":failed_query,"code":"23505","params":[post]}}),
        // pino names a line by its error when the code gives it no words.
        json!({"level":50,"time":1787536801000i64,"msg":failed_query,"err":{"type":"DatabaseError","message":failed_query,"code":"Ổi"}}),
        json!({"level":40,"time":1787536802000i64,"code":"RATE_LIMITED","msg":format!("classifier stopped: 429 for sk-proj-abcdefghij0123456789 on {post}")}),
        json!({"level":30,"time":1787536803000i64,"msg":"request","path":"/w/lanshop","headers":{"cookie":"c_user=100000000000042","authorization":"Bearer gfk_a1B2c3D4_Zz9yX8wV7uT6sR5qP4"}}),
        json!({"level":30,"time":1787536804000i64,"msg":post,"label":"Hội mua bán","email":"lan.khach@shop.example.vn"}),
    ];
    let mut text: String = hub.iter().map(|l| format!("{l}\n")).collect();
    text.push_str(&format!(
        "params: {post}\nSet-Cookie: c_user=100000000000042\n"
    ));
    std::fs::write(server_logs.join("hub.log"), text).unwrap();
    std::fs::write(
        server_logs.join("web.log"),
        format!("▲ Next.js 16.4.6\n ⨯ TypeError: cannot read lanshop of {post}\n    at x (/Users/lan.tester/a.js:1:2)\n{url}\n"),
    )
    .unwrap();
    std::fs::write(
        server_logs.join("postgres-Thu.log"),
        format!(
            "2026-12-24 02:00:00.000 UTC [10] ERROR:  duplicate key value violates unique constraint \"items_key\"\n\
             2026-12-24 02:00:00.000 UTC [10] DETAIL:  Key (handle)=(lanshop) already exists.\n\
             2026-12-24 02:00:00.000 UTC [10] CONTEXT:  JSON data, line 1: {post}\n\
             2026-12-24 02:00:00.000 UTC [10] STATEMENT:  insert into items values ('{post}',\n\
             \t'Hội mua bán', 'hunter2hunter2')\n\
             2026-12-24 02:00:01.000 UTC [10] ERROR:  invalid input syntax for type integer: \"lanshop\"\n\
             2026-12-24 02:00:02.000 UTC [10] FATAL:  role \"lan.khach\" does not exist\n"
        ),
    )
    .unwrap();
    std::fs::write(
        server_logs.join("supervisor.log"),
        "2026-12-24T02:00:00Z the server runs 0.1.12\n\
         2026-12-24T02:00:01Z backup /Users/lan.tester/Backups/lanshop.dump taken\n\
         2026-12-24T02:00:02Z the hub did not start: HUB_START: password=hunter2hunter2\n\
         2026-12-24T02:00:03Z sharing on at https://may-cua-lan.example.ts.net: restarting the hub\n",
    )
    .unwrap();
}

fn forbidden_doctor() -> Doctor {
    doctor(
        json!([
            {"name": "config", "status": "ok", "detail": format!("agent {JOB}, workspace {JOB}, hub https://hub.example.vn/w/lanshop")},
            {"name": "credentials", "status": "fail", "detail": "fetch failed for lan.khach@shop.example.vn: Bearer gfk_a1B2c3D4_Zz9yX8wV7uT6sR5qP4; Cookie: c_user=100000000000042"},
            {"name": "profile Sales Lan", "status": "warn", "detail": "no Chrome profile at /Users/lan.tester/Library/Sales Lan: run `gomfeed open \"Sales Lan\"` on may-cua-lan as lan.tester"},
            {"name": "profile Sales Lan login", "status": "ok", "detail": "logged in to Facebook as Trần Thị Ổi (@lanshop), member of Hội mua bán"},
            {"name": "Hội mua bán", "status": "ok", "detail": ""},
        ]),
        json!([{"name": "Sales Lan", "windowOpen": true, "networks": ["Facebook", "Hội mua bán"]}]),
    )
}

#[test]
fn nothing_private_is_in_a_server_bundle() {
    let (agent_logs, server_logs) = (
        test_dir("diagnostics-agent"),
        test_dir("diagnostics-server"),
    );
    write_forbidden_logs(&agent_logs, &server_logs);
    // Each of them is in what the bundle is made from, or its absence below would say nothing.
    let mut given = serde_json::to_string(&forbidden_doctor()).unwrap();
    for dir in [&agent_logs, &server_logs] {
        for file in std::fs::read_dir(dir).unwrap() {
            given.push_str(&std::fs::read_to_string(file.unwrap().path()).unwrap());
        }
    }
    for secret in FORBIDDEN {
        assert!(given.contains(secret), "{secret} is written nowhere");
    }
    let agent = AgentFacts {
        status: Ok(agent_status(&["Default", "Sales Lan"])),
        doctor: Ok(forbidden_doctor()),
        logs: Some(agent_logs.clone()),
    };
    let names = [
        "lanshop",
        "Hội mua bán",
        "Trần Thị Ổi",
        "Ổi",
        "lan.khach@shop.example.vn",
    ];
    let server = ServerFacts {
        database: Facts {
            accounts: Ok(Accounts {
                accounts: ["facebook", "x", "facebook"]
                    .map(|platform| AccountHealth {
                        platform: platform.into(),
                        locked_until: None,
                        strikes: 1,
                        last_error_code: Some("CHECKPOINT".into()),
                        last_error_at: Some(AT.into()),
                    })
                    .to_vec(),
                names: names.map(str::to_string).to_vec(),
            }),
            failed_reads: Ok(vec![FailedRead {
                channel: "facebook".into(),
                error_code: "TIMEOUT".into(),
                finished_at: AT.into(),
            }]),
        },
        ..server(&server_logs)
    };
    let made = contents(
        "0.1.12",
        AT,
        owner(),
        Mask::new(["hunter2hunter2".to_string()]),
        Some(&agent),
        Some(&server),
    );
    assert_eq!(made.missing, []);
    let files = unzip(&made);
    let mut listed: Vec<&str> = files.keys().map(String::as_str).collect();
    listed.sort();
    assert_eq!(
        listed,
        [
            "doctor.json",
            "logs/agent.txt",
            "logs/hub.txt",
            "logs/postgres.txt",
            "logs/supervisor.txt",
            "logs/web.txt",
            "manifest.json",
            "server/accounts.json",
            "server/failed-reads.json",
            "server/services.json",
        ]
    );
    for (name, text) in &files {
        for secret in FORBIDDEN {
            assert!(
                !text.to_lowercase().contains(&secret.to_lowercase()),
                "{secret} is in {name}:\n{text}"
            );
        }
    }

    // What support needs is still there.
    assert_eq!(
        files["logs/agent.txt"].lines().collect::<Vec<_>>(),
        [
            "2026-12-24T02:00:00Z info agent 0.1.12 polling; posting on [agent]",
            "2026-12-24T02:00:00Z info job 11111111-2222-4333-8444-555555555555 attempt 1 read.feed facebook.group profile=profile-2 [agent]",
            "2026-12-24T02:00:00Z info job 11111111-2222-4333-8444-555555555555 attempt 1 read.replies facebook profile=profile-2 [agent]",
            "2026-12-24T02:00:00Z info job 11111111-2222-4333-8444-555555555555 attempt 2 write.comment facebook profile=profile-2 [agent]",
            "2026-12-24T02:00:00Z warn job 11111111-2222-4333-8444-555555555555 attempt 1 failed UPSTREAM_BROKEN [agent]",
            "2026-12-24T02:00:00Z warn secret rotation failed, will retry [agent]",
            "2026-12-24T02:00:00Z warn could not prepare the job folder [agent]",
            "2026-12-24T02:00:01Z error NEED_LOGIN [agent]",
            "2026-12-24T02:00:01Z info launcher started, 1 pinned key(s) [launcher]",
            "2026-12-24T02:00:02Z error cannot open a file of the agent [launcher]",
        ]
    );
    assert_eq!(
        files["logs/hub.txt"].lines().collect::<Vec<_>>(),
        [
            "2026-08-24T02:00:00Z error job failed job=collect.run jobId=11111111-2222-4333-8444-555555555555 error=DrizzleQueryError code=23505",
            "2026-08-24T02:00:01Z error (message left out) error=DatabaseError",
            "2026-08-24T02:00:02Z warn classifier stopped code=RATE_LIMITED",
            "2026-08-24T02:00:03Z info request",
        ]
    );
    assert_eq!(
        files["logs/web.txt"],
        "(no time) info Next.js 16.4.6\n(no time) error error=TypeError\n"
    );
    let postgres = &files["logs/postgres.txt"];
    assert_eq!(postgres.lines().count(), 3, "{postgres}");
    assert!(postgres.contains("unique constraint items_key"));
    assert!(postgres.contains("invalid input syntax for type integer"));
    assert!(postgres.contains("FATAL: a role does not exist"));
    assert!(files["logs/supervisor.txt"].contains("the hub did not start HUB_START"));

    let accounts: Value = serde_json::from_str(&files["server/accounts.json"]).unwrap();
    let aliases: Vec<&str> = accounts
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["account"].as_str().unwrap())
        .collect();
    assert_eq!(aliases, ["facebook-1", "x-1", "facebook-2"]);
    let doctor: Value = serde_json::from_str(&files["doctor.json"]).unwrap();
    assert_eq!(doctor["checks"][2]["name"], "profile-2");
    assert_eq!(doctor["checks"][3]["name"], "profile-2 login");
    assert_eq!(doctor["profiles"][0]["networks"], json!(["Facebook"]));
    let manifest = manifest(&files);
    assert_eq!(manifest["names_unavailable"], false);
    assert_eq!(
        manifest["dropped_lines"],
        json!({"agent": 4, "hub": 3, "postgres": 4, "supervisor": 0, "web": 2})
    );
    for dir in [agent_logs, server_logs] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn logs_hold_nothing_private_when_no_name_is_known() {
    let (agent_logs, server_logs) = (
        test_dir("diagnostics-agent"),
        test_dir("diagnostics-server"),
    );
    write_forbidden_logs(&agent_logs, &server_logs);
    let server = ServerFacts {
        status: Status::default(),
        database: Facts {
            accounts: Err("NOT_RUNNING"),
            failed_reads: Err("NOT_RUNNING"),
        },
        ..server(&server_logs)
    };
    // Neither the owner, the profiles, the keys nor the accounts: the lines alone must be safe.
    let agent = AgentFacts {
        status: Err(CliError::new("BAD_OUTPUT", "lanshop")),
        doctor: Err(CliError::new("TIMEOUT", "lanshop")),
        logs: Some(agent_logs.clone()),
    };
    let made = contents(
        "0.1.12",
        AT,
        Owner::default(),
        Mask::new([]),
        Some(&agent),
        Some(&server),
    );
    let files = unzip(&made);
    for (name, text) in &files {
        for secret in FORBIDDEN {
            assert!(
                !text.to_lowercase().contains(&secret.to_lowercase()),
                "{secret} is in {name}:\n{text}"
            );
        }
    }
    let manifest = manifest(&files);
    assert_eq!(manifest["names_unavailable"], true);
    assert_eq!(
        manifest["missing"],
        json!([
            {"part": "agentStatus", "reason": "BAD_OUTPUT"},
            {"part": "doctor", "reason": "TIMEOUT"},
            {"part": "accounts", "reason": "NOT_RUNNING"},
            {"part": "failedReads", "reason": "NOT_RUNNING"},
        ])
    );
    let services: Value = serde_json::from_str(&files["server/services.json"]).unwrap();
    assert_eq!(services["postgres"], "stopped");
    for dir in [agent_logs, server_logs] {
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn an_agent_logged_out_with_no_log_yet_still_makes_a_bundle() {
    let dir = test_dir("diagnostics-empty");
    let mut status = agent_status(&[]);
    status.logged_in = false;
    let agent = AgentFacts {
        status: Ok(status),
        doctor: Ok(doctor(
            json!([{"name": "config", "status": "fail", "detail": "NEED_SETUP: no config at /Users/lan.tester/x; run `gomfeed login`"}]),
            json!([]),
        )),
        logs: Some(dir.clone()),
    };
    let made = contents("0.1.12", AT, owner(), Mask::new([]), Some(&agent), None);
    let files = unzip(&made);
    assert_eq!(files.len(), 2, "{:?}", files.keys());
    assert!(files["doctor.json"].contains("NEED_SETUP: no config at ~/x; run `gomfeed login`"));
    let manifest = manifest(&files);
    assert_eq!(manifest["kind"], "agent");
    assert_eq!(manifest["agent_version"], "0.1.12");
    assert_eq!(
        manifest["missing"],
        json!([{"part": "agentLog", "reason": "NO_LOG"}])
    );
    std::fs::remove_dir_all(dir).unwrap();
}

/// Doctor says what is wrong with an agent that is logged out, and why it said nothing itself.
#[cfg(unix)]
#[test]
fn asks_the_agents_own_checks_even_when_it_is_logged_out() {
    use std::os::unix::fs::PermissionsExt;
    let dir = test_dir("diagnostics-cli");
    let exe = dir.join("gomfeed");
    let script = |doctor: &str| {
        let status = json!({"loggedIn": false, "version": "0.1.12", "logsDir": dir});
        let text = format!(
            "#!/bin/sh\ncase \"$1\" in\n  status) echo '{status}' ;;\n  doctor) {doctor} ;;\nesac\n"
        );
        std::fs::write(&exe, text).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    let cli = Cli::new(exe.clone(), Default::default());
    script(
        r#"echo '{"checks":[{"name":"config","status":"fail","detail":"x"}],"profiles":[]}'; exit 1"#,
    );
    let facts = ask(&cli);
    assert_eq!(facts.logs.as_deref(), Some(dir.as_path()));
    assert!(facts.doctor.unwrap().failed());

    script("echo 'NEED_SETUP: no config of lanshop' >&2; exit 2");
    let made = contents("0.1.12", AT, owner(), Mask::new([]), Some(&ask(&cli)), None);
    assert_eq!(
        manifest(&unzip(&made))["missing"],
        json!([
            {"part": "agentLog", "reason": "NO_LOG"},
            {"part": "doctor", "reason": "NEED_SETUP"},
        ])
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_server_without_an_agent_or_a_log_names_only_what_is_missing() {
    let dir = test_dir("diagnostics-empty");
    let made = contents(
        "0.1.12",
        AT,
        owner(),
        Mask::new([]),
        None,
        Some(&server(&dir)),
    );
    let parts: Vec<Part> = made.missing.iter().map(|m| m.part).collect();
    assert_eq!(
        parts,
        [
            Part::HubLog,
            Part::WebLog,
            Part::PostgresLog,
            Part::SupervisorLog
        ]
    );
    assert_eq!(manifest(&unzip(&made))["agent_installed"], false);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn keeps_the_newest_lines_of_a_long_log() {
    let dir = test_dir("diagnostics-long");
    let line = |n: usize| format!("{{\"level\":30,\"time\":{n}000,\"msg\":\"request\"}}\n");
    let text: String = (1..=MAX_LINES + 5).map(line).collect();
    std::fs::write(dir.join("hub.log"), text).unwrap();
    let made = contents(
        "0.1.12",
        AT,
        owner(),
        Mask::new([]),
        None,
        Some(&server(&dir)),
    );
    let hub = &unzip(&made)["logs/hub.txt"];
    assert_eq!(hub.lines().count(), MAX_LINES);
    assert!(hub.starts_with("1970-01-01T00:00:06Z info request\n"));
    std::fs::remove_dir_all(dir).unwrap();
}

/// The time, the level and the words of one line of `source`.
fn known(source: Source, text: &str, profiles: &mut Profiles) -> Option<String> {
    let line = Line {
        at: 0,
        source,
        level: Level::Info,
        text: text.into(),
    };
    lines::known(&line, profiles).map(|l| {
        l.strip_prefix("1970-01-01T00:00:00Z info ")
            .expect("starts with the time and the level")
            .to_string()
    })
}

#[test]
fn knows_the_sentences_the_agent_and_its_launcher_write() {
    let mut profiles = Profiles::default();
    for (source, line, want) in [
        (Source::Agent, format!("job {JOB} attempt 1 succeeded"), format!("job {JOB} attempt 1 succeeded")),
        (Source::Agent, format!("job {JOB} attempt 3 verify.comment x https://x.com/a/status/1 key=k profile=Work 1"), format!("job {JOB} attempt 3 verify.comment x profile=profile-1")),
        (Source::Agent, format!("job {JOB} attempt 1 unknown WRITE_UNKNOWN: it may be posted"), format!("job {JOB} attempt 1 unknown WRITE_UNKNOWN")),
        (Source::Agent, format!("result for job {JOB} attempt 1 rejected by the hub (hub answered 400 BAD_INPUT: rows); reporting it as failed instead"), format!("result for job {JOB} attempt 1 rejected by the hub (400 BAD_INPUT)")),
        (Source::Agent, format!("result for job {JOB} attempt 1 rejected by the hub (hub answered 500); reporting it as failed instead"), format!("result for job {JOB} attempt 1 rejected by the hub (500)")),
        (Source::Agent, "hub unreachable: fetch failed; retrying in 2.5s".into(), "hub unreachable; retrying in 2.5s".into()),
        (Source::Agent, "hub answered 502 with a body that is not JSON; retrying in 60s".into(), "hub answered 502; retrying in 60s".into()),
        (Source::Agent, "refused job (unreadable) kind=?: x".into(), "refused a job that cannot be read".into()),
        (Source::Agent, "the hub requires agent 0.2.0 or newer (this is 0.1.12); no jobs until the agent is updated".into(), "the hub requires agent 0.2.0 or newer (this is 0.1.12)".into()),
        (Source::Agent, "stopped: drained on request".into(), "stopped: drained on request".into()),
        (Source::Agent, "INTEGRITY: /x/0.1.12 does not match its signed manifest (y); refusing to start".into(), "INTEGRITY".into()),
        (Source::Launcher, "started agent 0.1.12 (updates dir) pid 4242".into(), "started agent 0.1.12 (updates dir) pid 4242".into()),
        (Source::Launcher, "agent 0.1.12 ended with exit 70 after 1532 ms".into(), "agent 0.1.12 ended with exit 70 after 1532 ms".into()),
        (Source::Launcher, "agent 0.1.12 ended with signal 9 after 1 ms".into(), "agent 0.1.12 ended with signal 9 after 1 ms".into()),
        (Source::Launcher, "refusing version 0.1.12: HASH_MISMATCH: /Users/x/y".into(), "refusing version 0.1.12 HASH_MISMATCH".into()),
        (Source::Launcher, "rolling back 0.1.12 -> 0.1.11: it did not start".into(), "rolling back 0.1.12 -> 0.1.11".into()),
    ] {
        assert_eq!(known(source, &line, &mut profiles), Some(want), "{line}");
    }
    for line in [
        "SALE: máy lọc nước",
        "hint: run it as Lan",
        "    at stack (x.ts:1)",
        "agent polling",
    ] {
        assert_eq!(known(Source::Agent, line, &mut profiles), None, "{line}");
    }
}

#[test]
fn knows_every_event_of_the_supervisor_and_what_postgres_says() {
    let mut profiles = Profiles::default();
    for (source, line, want) in [
        (
            Source::Supervisor,
            "the web app stopped answering: restarting it",
            "the web app stopped answering: restarting it",
        ),
        (
            Source::Supervisor,
            "Postgres did not start: PORT_IN_USE: 5432 is taken",
            "Postgres did not start PORT_IN_USE",
        ),
        (
            Source::Supervisor,
            "updating the server from 0.1.11 to 0.1.12",
            "updating the server from 0.1.11 to 0.1.12",
        ),
        (
            Source::Supervisor,
            "after the restore the keys were Unreadable",
            "after the restore the keys were Unreadable",
        ),
        (
            Source::Postgres,
            "LOG:  database system is ready to accept connections",
            "LOG: database system is ready to accept connections",
        ),
        (
            Source::Postgres,
            "ERROR:  canceling statement due to statement timeout",
            "ERROR: canceling statement due to statement timeout",
        ),
        (
            Source::Postgres,
            "ERROR:  could not find Lan",
            "ERROR (message left out)",
        ),
        (
            Source::Postgres,
            "FATAL:  password authentication failed for user \"lan\"",
            "FATAL: password authentication failed",
        ),
    ] {
        assert_eq!(
            known(source, line, &mut profiles).as_deref(),
            Some(want),
            "{line}"
        );
    }
    for line in [
        "STATEMENT:  select 'Lan'",
        "DETAIL:  Lan",
        "CONTEXT:  Lan",
        "\tERROR:  Lan",
        "LOG:  Lan",
    ] {
        assert_eq!(known(Source::Postgres, line, &mut profiles), None, "{line}");
    }
}

#[test]
fn names_a_line_of_the_hub_only_by_words_the_hub_has() {
    let line = |msg: &str| json!({"level": 40, "time": 0, "msg": msg}).to_string();
    for (msg, want) in [
        ("job failed", Some("job failed")),
        (
            "telegram: card sync failed",
            Some("telegram: card sync failed"),
        ),
        (
            "discord leader: lock taken",
            Some("discord leader: lock taken"),
        ),
        ("lead score stopped: Lan", Some("lead score stopped")),
        ("Lan", None),
        ("job failed for Lan", None),
        ("", None),
    ] {
        let want = want.map(|w| format!("1970-01-01T00:00:00Z warn {w}"));
        assert_eq!(lines::service(&line(msg)), want, "{msg}");
    }
}

#[test]
fn a_folder_that_cannot_be_written_leaves_nothing_behind() {
    let dir = test_dir("diagnostics-write");
    let files = [("manifest.json", b"{}".to_vec())];
    let now = jiff::Zoned::now();
    assert!(write_zip(&dir.join("absent").join("a.zip"), &files, &now).is_err());

    // The name is taken by a folder: the zip is written, then cannot get its name.
    let taken = dir.join("taken.zip");
    std::fs::create_dir_all(taken.join("full")).unwrap();
    assert!(write_zip(&taken, &files, &now).is_err());
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);

    // An older bundle is replaced whole.
    let old = dir.join("old.zip");
    std::fs::write(&old, "older").unwrap();
    write_zip(&old, &files, &now).unwrap();
    let mut zip = zip::ZipArchive::new(std::fs::File::open(&old).unwrap()).unwrap();
    let entry = zip.by_name("manifest.json").unwrap();
    assert_eq!(entry.last_modified().unwrap().year(), now.year() as u16);
    drop(entry);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        let refused = write_zip(&dir.join("b.zip"), &files, &now);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(refused.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn suggests_a_file_name_with_the_day() {
    let now: jiff::Zoned = "2026-12-24T01:00:00+07:00[Asia/Ho_Chi_Minh]"
        .parse()
        .unwrap();
    assert_eq!(file_name(&now), "gomfeed-chan-doan-2026-12-24.zip");
}
