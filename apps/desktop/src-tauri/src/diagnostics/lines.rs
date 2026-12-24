//! Log lines put together again for the diagnostic bundle. A line is matched against the sentences the
//! agent, its launcher, the hub, the website, Postgres and the supervisor are known to write; what comes
//! out holds this file's own words and the parts matched by a strict shape (a time, a version, a task id,
//! an error code). Nothing else of the line is copied: messages may quote a post, an address, a profile
//! or a value of a query. A line no sentence matches is counted, never written.
use crate::server::logs::{Level, Line, Source, plain_level, utc_stamp};
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::LazyLock;
use std::time::{Duration, UNIX_EPOCH};

/// The agent's Chrome profiles by a number: `profile-1` is the first the agent lists, and one it no
/// longer lists gets the next number when a line names it.
#[derive(Debug, Default)]
pub struct Profiles(Vec<String>);

impl Profiles {
    pub fn new(names: impl IntoIterator<Item = String>) -> Self {
        let mut out = Self::default();
        for name in names {
            out.alias(&name);
        }
        out
    }

    pub fn alias(&mut self, name: &str) -> String {
        let at = self.0.iter().position(|n| n == name).unwrap_or_else(|| {
            self.0.push(name.to_string());
            self.0.len() - 1
        });
        format!("profile-{}", at + 1)
    }

    /// Each name with what stands for it.
    pub fn stand_ins(&self) -> Vec<(String, String)> {
        self.0
            .iter()
            .enumerate()
            .map(|(i, name)| (name.clone(), format!("profile-{}", i + 1)))
            .collect()
    }
}

/// A known sentence and what is written for it: `$1`, `$2`, … are its parts, in order.
struct Shape {
    line: Regex,
    out: &'static str,
}

/// What each part of a sentence may be. Every capture group of a sentence comes from here or is a choice
/// between fixed words, so no part can carry free text.
const PARTS: &[(&str, &str)] = &[
    (
        "{V}",
        r"([0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}(?:-[0-9A-Za-z.\-]{1,20})?)",
    ),
    ("{ID}", r"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"),
    ("{N}", r"([0-9]{1,12})"),
    ("{CODE}", r"([A-Z][A-Z0-9_]{1,39})"),
    // A code between a sentence and its free message; without one the message is only dropped.
    ("{WHY}", r"(?:: ([A-Z][A-Z0-9_]{1,39}):)?"),
    ("{KIND}", r"([a-z]{1,20}\.[a-z]{1,20})"),
    ("{NETWORK}", r"(facebook|threads|reddit|x|instagram|tiktok)"),
    ("{PART}", r"(hub|web app|web|database)"),
    ("{CHAT}", r"(telegram|discord|zalo)"),
    ("{ERROR}", r"((?:[A-Z][A-Za-z]{0,40})?(?:Error|Exception))"),
    ("{NAME}", r#""([a-z][a-z0-9_]{0,62})""#),
];

fn shapes(list: &[(&str, &'static str)]) -> Vec<Shape> {
    list.iter()
        .map(|(line, out)| {
            let pattern = PARTS.iter().fold(format!("^{line}"), |p, (part, shape)| {
                p.replace(part, shape)
            });
            Shape {
                line: Regex::new(&pattern).expect("a known sentence compiles"),
                out,
            }
        })
        .collect()
}

/// The words for the first sentence `text` matches. A group named `profile` is written as its number.
fn rebuild(shapes: &[Shape], text: &str, profiles: &mut Profiles) -> Option<String> {
    let (shape, caps) = shapes
        .iter()
        .find_map(|s| s.line.captures(text).map(|caps| (s, caps)))?;
    let mut out = String::new();
    caps.expand(shape.out, &mut out);
    if let Some(name) = caps.name("profile") {
        out.push_str(&format!(" profile={}", profiles.alias(name.as_str())));
    }
    // A part that was not in the line leaves its spaces behind.
    let words: Vec<&str> = out.split_whitespace().collect();
    Some(words.join(" ").replace(" )", ")").replace(" ;", ";"))
}

/// `apps/agent/src`: poll-loop.ts, job-execution.ts, self-update.ts, command-runner.ts and cli/run.ts.
static AGENT: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (
            r"job {ID} attempt {N} read\.feed {KIND} profile=(?<profile>.+)$",
            "job $1 attempt $2 read.feed $3",
        ),
        (
            r"job {ID} attempt {N} {KIND} {NETWORK} .* profile=(?<profile>.+)$",
            "job $1 attempt $2 $3 $4",
        ),
        (
            r"job {ID} attempt {N} succeeded$",
            "job $1 attempt $2 succeeded",
        ),
        (
            r"job {ID} attempt {N} (failed|unknown) {CODE}:",
            "job $1 attempt $2 $3 $4",
        ),
        (
            r"job {ID} attempt {N} is already in the journal",
            "job $1 attempt $2 is already in the journal; not running it again",
        ),
        (
            r"job {ID} attempt {N}: lease lost, result dropped$",
            "job $1 attempt $2: lease lost, result dropped",
        ),
        (
            r"job {ID} attempt {N} \({KIND}\) was ([a-z]{1,20}) when the agent stopped",
            "job $1 attempt $2 ($3) was $4 when the agent stopped; reporting it",
        ),
        (
            r"job {ID} attempt {N}: screenshot ",
            "job $1 attempt $2: a screenshot was not uploaded",
        ),
        (
            r"job {ID} attempt {N}: key \S+ was already used by job {ID} attempt {N}$",
            "job $1 attempt $2: its key was already used by job $3 attempt $4",
        ),
        (
            r"job {ID} attempt {N}: could not remove ",
            "job $1 attempt $2: could not remove its screenshots",
        ),
        (
            r"could not prepare the job folder ",
            "could not prepare the job folder",
        ),
        (r"refused job {ID} kind={KIND}: ", "refused job $1 $2"),
        (r"refused job {ID} kind=", "refused job $1"),
        (
            r"refused job \(unreadable\)",
            "refused a job that cannot be read",
        ),
        (
            r"result for job {ID} attempt {N} dropped: (the lease is no longer ours|the hub no longer knows the job)$",
            "result for job $1 attempt $2 dropped: $3",
        ),
        (
            r"result for job {ID} attempt {N}: the hub also rejected the failure report",
            "result for job $1 attempt $2: the hub also rejected the failure report, dropped",
        ),
        (
            r"result for job {ID} attempt {N} rejected by the hub \(hub answered {N}(?: {CODE})?",
            "result for job $1 attempt $2 rejected by the hub ($3 $4)",
        ),
        (
            r"result for job {ID} attempt {N} rejected by the hub",
            "result for job $1 attempt $2 rejected by the hub",
        ),
        (
            r"result for job {ID} attempt {N} kept for later: ",
            "result for job $1 attempt $2 kept for later",
        ),
        (
            r"asked to finish \(daemon stop, restart or logout\)",
            "asked to finish; handing over results and exiting",
        ),
        (
            r"told the hub that {V} was rolled back$",
            "told the hub that $1 was rolled back",
        ),
        (r"device secret rotated$", "device secret rotated"),
        (
            r"secret rotation failed, will retry: ",
            "secret rotation failed, will retry",
        ),
        (
            r"the hub requires agent {V} or newer \(this is {V}\)",
            "the hub requires agent $1 or newer (this is $2)",
        ),
        (
            r"the hub rejected this agent ",
            "the hub rejected this agent",
        ),
        (
            r"the hub refused the hello with a rollback report ",
            "the hub refused the hello with a rollback report",
        ),
        (
            r"hub unreachable: .*; retrying in ([0-9]{1,6}(?:\.[0-9])?)s$",
            "hub unreachable; retrying in ${1}s",
        ),
        (
            r"hub answered {N}(?: {CODE}:.*| with a body that is not JSON)?; retrying in ([0-9]{1,6}(?:\.[0-9])?)s$",
            "hub answered $1 $2; retrying in ${3}s",
        ),
        (
            r".*; retrying in ([0-9]{1,6}(?:\.[0-9])?)s$",
            "the poll failed; retrying in ${1}s",
        ),
        (
            r"agent {V} \([^)]*\) polling .*; posting (on|off)$",
            "agent $1 polling; posting $2",
        ),
        (r"(SIG[A-Z]{2,6}): stopping$", "$1: stopping"),
        (
            r"stopped: (restarting into the staged version|this agent is no longer accepted by the hub|drained on request)$",
            "stopped: $1",
        ),
        (r"stopped$", "stopped"),
        (
            r"cannot read the posting switch, treating it as off",
            "cannot read the posting switch, treating it as off",
        ),
        (
            r"taskkill of the command host \(pid {N}\) failed",
            "taskkill of the command host (pid $1) failed",
        ),
        (
            r"agent {V} is staged; restarting to switch to it$",
            "agent $1 is staged; restarting to switch to it",
        ),
        (
            r"a previous download of {V} does not verify ",
            "a previous download of $1 does not verify; downloading it again",
        ),
        (
            r"downloading agent {V} \({N} MB\)$",
            "downloading agent $1 ($2 MB)",
        ),
        (
            r"self-update failed: the disk is full$",
            "self-update failed: the disk is full",
        ),
        (r"self-update failed: ", "self-update failed"),
        (
            r"self-update is off: this build (pins no release public key|has no release URL)",
            "self-update is off: this build $1",
        ),
        (
            r"this agent runs from source",
            "this agent runs from source",
        ),
        (
            r"release {V} has no build for ((?:darwin|win32|linux)-(?:arm64|x64))$",
            "release $1 has no build for $2",
        ),
        (
            r"release index offers {V}, older than this agent {V}",
            "release index offers $1, older than this agent $2",
        ),
        (
            r"no release newer than {V} is published yet$",
            "no release newer than $1 is published yet",
        ),
        (
            r"release {V} failed on this machine before",
            "release $1 failed on this machine before",
        ),
        (
            r"the newest release {V} is still below the hub's minimum {V}",
            "the newest release $1 is still below the hub's minimum $2",
        ),
        (
            r"removed {N} old download\(s\) from ",
            "removed $1 old download(s)",
        ),
        (
            r"could not remove .*: {CODE}$",
            "could not remove an old download: $1",
        ),
        (
            r"the launcher rolled back {V} -> {V} ",
            "the launcher rolled back $1 -> $2",
        ),
    ])
});

/// `CODE: message` on the agent's error output. These lines have no time to tell them from the rest of
/// a message, so only the codes the agent has are taken (`packages/contracts/src/errors.ts`, and the
/// checks of its own files in `integrity.ts`).
static AGENT_ERRORS: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[(
        concat!(
            "(NEED_SETUP|NEED_LOGIN|CHECKPOINT|RATE_LIMITED|UPSTREAM_BROKEN|TIMEOUT|NOT_FOUND|BAD_INPUT|",
            "BROWSER_OFFLINE|INTERRUPTED|WRITE_UNKNOWN|AGENT_OFFLINE|WRITES_OFF|LEASE_EXPIRED|",
            "VERSION_TOO_OLD|FORBIDDEN|CONFLICT|BUSY|INTERNAL|INTEGRITY): ",
        ),
        "$1",
    )])
});

/// `apps/agent-launcher/src`: supervise.rs, install.rs and main.rs.
static LAUNCHER: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (
            r"started agent {V} \((install dir|updates dir)\) pid {N}$",
            "started agent $1 ($2) pid $3",
        ),
        (
            r"agent {V} ended with (exit -?[0-9]{1,11}|signal [0-9]{1,3}|spawn failed) after {N} ms$",
            "agent $1 ended with $2 after $3 ms",
        ),
        (
            r"boot failure {N}/{N} for {V}$",
            "boot failure $1/$2 for $3",
        ),
        (
            r"{N} update restarts in a row without a usable version",
            "$1 update restarts in a row without a usable version; pausing",
        ),
        (r"switched {V} -> {V}$", "switched $1 -> $2"),
        (r"rolling back {V} -> {V}: ", "rolling back $1 -> $2"),
        (
            r"{V}: .*; no other version to roll back to$",
            "$1: no other version to roll back to",
        ),
        (
            r"falling back from {V} to {V}$",
            "falling back from $1 to $2",
        ),
        (
            r"verified {V} in (install dir|updates dir): {N} files in {N} ms$",
            "verified $1 in $2: $3 files in $4 ms",
        ),
        (
            r"refusing version {V}: (not installed|not a valid version name)$",
            "refusing version $1: $2",
        ),
        (r"refusing version {V}{WHY}", "refusing version $1 $2"),
        (
            r"rejecting update to {V}: .*; keeping {V}$",
            "rejecting update to $1; keeping $2",
        ),
        (
            r"rejecting update: .*; keeping {V}$",
            "rejecting update; keeping $1",
        ),
        (
            r"agent asked for an update but staged nothing; keeping {V}$",
            "agent asked for an update but staged nothing; keeping $1",
        ),
        (
            r"install root .*, {N} pinned key\(s\)$",
            "launcher started, $1 pinned key(s)",
        ),
        (
            r"installation is incomplete: ",
            "installation is incomplete",
        ),
        (
            r"no installed version passes verification ",
            "no installed version passes verification",
        ),
        (
            r"another launcher is already running for this user",
            "another launcher is already running for this user",
        ),
        (
            r"stop requested; forwarding to the agent",
            "stop requested; forwarding to the agent",
        ),
        (
            r"ignoring ",
            "ignoring a version pointer that cannot be read",
        ),
        (
            r"cannot (create the kill-on-close job object|save launcher state|poll the agent|signal the agent|restore previous|attach the agent to the job object|install signal handlers|resolve the logs directory)",
            "cannot $1",
        ),
        (r"cannot start node for {V}", "cannot start node for $1"),
        (r"cannot point current at {V}", "cannot point current at $1"),
        (
            r"cannot (create|open|lock|read|write|remove|rotate) ",
            "cannot $1 a file of the agent",
        ),
    ])
});

/// This app's own events: every `note` and `line` of `src/server`.
static SUPERVISOR: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (
            r"the {PART} is starting again, as asked$",
            "the $1 is starting again, as asked",
        ),
        (
            r"the {PART} did not start again{WHY}",
            "the $1 did not start again $2",
        ),
        (r"the {PART} did not start{WHY}", "the $1 did not start $2"),
        (
            r"the {PART} (ended|stopped answering): restarting it$",
            "the $1 $2: restarting it",
        ),
        (
            r"the computer woke up",
            "the computer woke up: checking every service now",
        ),
        (
            r"Postgres is not running: starting it again$",
            "Postgres is not running: starting it again",
        ),
        (r"Postgres did not start{WHY}", "Postgres did not start $1"),
        (
            r"putting back the database from .* with server {V}$",
            "putting back the database with server $1",
        ),
        (
            r"the maintenance marker (could not|still cannot) be removed",
            "the maintenance marker $1 be removed",
        ),
        (
            r"an earlier run stopped while moving from {V} to {V}$",
            "an earlier run stopped while moving from $1 to $2",
        ),
        (
            r"the version history was not written{WHY}",
            "the version history was not written $1",
        ),
        (
            r"updating the server from {V} to {V}$",
            "updating the server from $1 to $2",
        ),
        (r"the server runs {V}$", "the server runs $1"),
        (
            r"server {V} did not start{WHY}",
            "server $1 did not start $2",
        ),
        (
            r"backup .* deleted: more than {N} kept$",
            "a backup was deleted: more than $1 kept",
        ),
        (r"backup .* deleted$", "a backup was deleted"),
        (r"backup .* taken$", "a backup was taken"),
        (r"the backup failed{WHY}", "the backup failed $1"),
        (r"restoring ", "restoring a backup"),
        (
            r"after the restore the keys were (Readable|Unreadable|Unchecked)",
            "after the restore the keys were $1",
        ),
        (
            r"after the restore the keys were ",
            "after the restore the keys were not all readable",
        ),
        (
            r"checking the keys after the restore (failed|took too long)",
            "checking the keys after the restore $1",
        ),
        (
            r"looking for a server update failed{WHY}",
            "looking for a server update failed $1",
        ),
        (
            r"downloading the server update failed{WHY}",
            "downloading the server update failed $1",
        ),
        (
            r"the server update failed{WHY}",
            "the server update failed $1",
        ),
        (r"the tunnel (started|stopped)$", "the tunnel $1"),
        (
            r"sharing did not turn on{WHY}",
            "sharing did not turn on $1",
        ),
        (
            r"sharing starts off, as chosen$",
            "sharing starts off, as chosen",
        ),
        (
            r"sharing on at .*: restarting the hub$",
            "sharing on: restarting the hub",
        ),
        (
            r"sharing off: restarting the hub$",
            "sharing off: restarting the hub",
        ),
        (r"signed out of Tailscale$", "signed out of Tailscale"),
        (
            r"the tunnel did not sign out of Tailscale in time$",
            "the tunnel did not sign out of Tailscale in time",
        ),
        (
            r"the tunnel did not sign out of Tailscale ",
            "the tunnel did not sign out of Tailscale",
        ),
        (
            r"the tunnel's sign-out did not start",
            "the tunnel's sign-out did not start",
        ),
        (
            r"the public address does not work{WHY}",
            "the public address does not work $1",
        ),
        (
            r"the integrations changed: restarting the hub$",
            "the integrations changed: restarting the hub",
        ),
    ])
});

/// What Postgres says of itself and of a failed query, without the values it quotes. The names kept in
/// quotes are the hub's own constraints.
static POSTGRES: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (
            r"LOG: +starting PostgreSQL ([0-9]{1,3}(?:\.[0-9]{1,3})?)",
            "LOG: starting PostgreSQL $1",
        ),
        (
            r"LOG: +listening on IPv4 address .*, port {N}$",
            "LOG: listening on port $1",
        ),
        (
            r"LOG: +database system is (ready to accept connections|shut down)$",
            "LOG: database system is $1",
        ),
        (
            r"LOG: +database system was (shut down|interrupted|not properly shut down)",
            "LOG: database system was $1",
        ),
        (
            r"LOG: +received (fast|immediate|smart) shutdown request$",
            "LOG: received $1 shutdown request",
        ),
        (
            r"LOG: +(aborting any active transactions|shutting down|redo starts|redo done|redo is not required)",
            "LOG: $1",
        ),
        (
            r"LOG: +checkpoint (starting|complete)",
            "LOG: checkpoint $1",
        ),
        (
            r"LOG: +server process \(PID {N}\) (?:was terminated by signal|exited with exit code|was terminated by exception) ([0-9A-Fx]{1,10})",
            "LOG: server process $1 ended with $2",
        ),
        (
            r"LOG: +background worker .* exited with exit code {N}$",
            "LOG: a background worker exited with exit code $1",
        ),
        (
            r"LOG: +(terminating any other active server processes|all server processes terminated; reinitializing)",
            "LOG: $1",
        ),
        (
            r"LOG: +could not (bind|receive data from client|send data to client|accept new connection)",
            "LOG: could not $1",
        ),
        (
            r"LOG: +unexpected EOF on client connection",
            "LOG: unexpected EOF on client connection",
        ),
        (
            r"(ERROR|FATAL): +(password authentication failed|the database system is (?:starting up|shutting down|in recovery mode)|sorry, too many clients already|remaining connection slots are reserved)",
            "$1: $2",
        ),
        (
            r"(ERROR|FATAL): +(terminating connection due to (?:administrator command|idle-in-transaction timeout|conflict with recovery)|canceling statement due to (?:statement timeout|lock timeout|user request)|deadlock detected|current transaction is aborted|out of (?:memory|shared memory)|could not serialize access)",
            "$1: $2",
        ),
        (
            r"(ERROR|FATAL|PANIC): +(could not (?:write|extend|open|read|fsync|access|create|locate)[a-z ]{0,30})",
            "$1: $2",
        ),
        (
            r"ERROR: +duplicate key value violates unique constraint {NAME}$",
            "ERROR: duplicate key value violates unique constraint $1",
        ),
        (
            r#"ERROR: +(?:insert or update|update or delete) on table "[^"]*" violates foreign key constraint {NAME}"#,
            "ERROR: violates foreign key constraint $1",
        ),
        (
            r#"ERROR: +new row for relation "[^"]*" violates check constraint {NAME}$"#,
            "ERROR: violates check constraint $1",
        ),
        (
            r#"ERROR: +null value in column {NAME} of relation {NAME} violates not-null constraint$"#,
            "ERROR: null value in $2.$1",
        ),
        (
            r"ERROR: +new row violates row-level security policy",
            "ERROR: new row violates row-level security policy",
        ),
        (
            r"ERROR: +permission denied for (table|schema|sequence|function|database|view)",
            "ERROR: permission denied for a $1",
        ),
        (
            r"(ERROR|FATAL): +(relation|column|function|type|schema|role|database) .* does not exist$",
            "$1: a $2 does not exist",
        ),
        (
            r"ERROR: +invalid input syntax for type ([a-z ]{1,30})",
            "ERROR: invalid input syntax for type $1",
        ),
        (
            r"ERROR: +(invalid byte sequence for encoding|unsupported Unicode escape sequence|syntax error|value too long for type|division by zero)",
            "ERROR: $1",
        ),
        // Another message at these levels: that it happened, and when, is known.
        (r"(WARNING|ERROR|FATAL|PANIC): ", "$1 (message left out)"),
    ])
});

/// Plain output of the hub and the website: Next.js, a crash of Node, an error printed with its fields.
static PLAIN: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (r"\s*▲ Next\.js {V}", "Next.js $1"),
        (r"\s*✓ (Starting|Ready)\b", "$1"),
        (
            r"\s*(?:⨯ )?(?:\[?Uncaught )?\[?{ERROR}: (?:connect|listen|getaddrinfo|read|write) (E[A-Z]{3,20})\b",
            "error=$1 code=$2",
        ),
        (
            r"\s*(?:⨯ )?(?:\[?Uncaught )?\[?{ERROR}(?: \[{CODE}\])?:",
            "error=$1 $2",
        ),
        (r"\s*code: '{CODE}',?$", "code=$1"),
        (r"\s*digest: '([0-9]{1,20})',?$", "digest=$1"),
        (r"\s*Node\.js v{V}$", "Node.js $1 stopped"),
    ])
});

/// The names of the hub's lines that are fixed words.
static HUB_LABELS: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    include_str!("hub-labels.txt")
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect()
});

/// Those with a part filled in at run time, or with a message after them.
static HUB_LABELS_WITH_PARTS: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    shapes(&[
        (r"(pool classifier|classifier) stopped: ", "$1 stopped"),
        (
            r"lead (classify|detect|score|draft) stopped: ",
            "lead $1 stopped",
        ),
        (
            r"industry suggestion failed: ",
            "industry suggestion failed",
        ),
        (
            r"{CHAT} (action failed|button with a bad signature)$",
            "$1 $2",
        ),
        (
            r"{CHAT}: (card|lead notice|reply notice) sync failed$",
            "$1: $2 sync failed",
        ),
        (r"{CHAT}: .* sync failed$", "$1: sync failed"),
        (
            r"{CHAT} leader:? (connection failed|loop ended unexpectedly|lock attempt failed|lock released|lock taken|stopping the bots failed|stopping timed out)$",
            "$1 leader: $2",
        ),
    ])
});

static ERROR_TYPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[A-Z][A-Za-z]{0,40})?(?:Error|Exception)$").unwrap());
/// A SQLSTATE (`23505`), a system error (`ECONNREFUSED`) or a code of Gomfeed (`RATE_LIMITED`).
static ERROR_CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[0-9A-Z]{5}|[A-Z][0-9A-Z_]{2,39})$").unwrap());
static JOB_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9.\-]{0,59}$").unwrap());
static JOB_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$").unwrap());

/// Whether `text` is shaped like an error code, which a sentence or an ordinary name is not.
pub fn is_error_code(text: &str) -> bool {
    ERROR_CODE.is_match(text)
}

static VERSION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!("^{}$", PARTS[0].1)).unwrap());

pub fn is_version(text: &str) -> bool {
    VERSION.is_match(text)
}

/// A network as the agent's checks name it.
pub fn is_network(text: &str) -> bool {
    ["Facebook", "Threads", "Reddit", "X", "Instagram", "TikTok"].contains(&text)
}

/// A line of the agent, its launcher, Postgres or the supervisor. `None` when no sentence matches; the
/// `STATEMENT`, `DETAIL` and `CONTEXT` lines of Postgres, and what continues them, match none.
pub fn known(line: &Line, profiles: &mut Profiles) -> Option<String> {
    let text = line.text.as_str();
    let words = match line.source {
        Source::Agent => {
            rebuild(&AGENT, text, profiles).or_else(|| rebuild(&AGENT_ERRORS, text, profiles))
        }
        Source::Launcher => rebuild(&LAUNCHER, text, profiles),
        Source::Supervisor => rebuild(&SUPERVISOR, text, profiles),
        Source::Postgres => rebuild(&POSTGRES, text, profiles),
        Source::Hub | Source::Web => None,
    }?;
    Some(format!("{} {} {words}", stamp(line.at), name(line.level)))
}

/// A line of the hub or the website as they write it: JSON, or plain text without a time.
pub fn service(raw: &str) -> Option<String> {
    let start = raw.trim_start();
    if start.starts_with('{')
        && let Ok(Value::Object(line)) = serde_json::from_str::<Value>(start)
    {
        return structured(&line);
    }
    let words = rebuild(&PLAIN, raw, &mut Profiles::default())?;
    Some(format!("(no time) {} {words}", name(plain_level(raw))))
}

fn structured(line: &serde_json::Map<String, Value>) -> Option<String> {
    let at = line.get("time")?.as_i64()?;
    let level = match line.get("level")?.as_u64()? {
        0..=39 => Level::Info,
        40..=49 => Level::Warn,
        _ => Level::Error,
    };
    let label = line.get("msg").and_then(Value::as_str).unwrap_or_default();
    let label = match HUB_LABELS.get(label) {
        Some(known) => Some(known.to_string()),
        None => rebuild(&HUB_LABELS_WITH_PARTS, label, &mut Profiles::default()),
    };
    let err = line.get("err");
    let shaped = |value: Option<&Value>, shape: &Regex| {
        value
            .and_then(Value::as_str)
            .filter(|v| shape.is_match(v))
            .map(str::to_string)
    };
    let of = |value: Option<&Value>, key: &str| value.and_then(|v| v.get(key)).cloned();
    let code = shaped(line.get("code"), &ERROR_CODE)
        .or_else(|| shaped(of(err, "code").as_ref(), &ERROR_CODE))
        // The query's own error, inside the one of the library that ran it.
        .or_else(|| shaped(of(of(err, "cause").as_ref(), "code").as_ref(), &ERROR_CODE));
    let status = line
        .get("status")
        .and_then(Value::as_u64)
        .filter(|s| (100..600).contains(s))
        .map(|s| s.to_string());
    let error = shaped(of(err, "type").as_ref(), &ERROR_TYPE);
    // Under a name not known here, only a failure with its type or code says anything.
    let label = match label {
        Some(label) => label,
        None if error.is_some() || code.is_some() => "(message left out)".into(),
        None => return None,
    };
    let mut out = format!("{} {} {label}", stamp(at), name(level));
    for (key, value) in [
        ("job", shaped(line.get("job"), &JOB_NAME)),
        ("jobId", shaped(line.get("jobId"), &JOB_ID)),
        ("status", status),
        ("error", error),
        ("code", code),
    ] {
        if let Some(value) = value {
            out.push_str(&format!(" {key}={value}"));
        }
    }
    Some(out)
}

fn stamp(ms: i64) -> String {
    utc_stamp(UNIX_EPOCH + Duration::from_millis(ms.max(0) as u64))
}

fn name(level: Level) -> &'static str {
    match level {
        Level::Info => "info",
        Level::Warn => "warn",
        Level::Error => "error",
    }
}
