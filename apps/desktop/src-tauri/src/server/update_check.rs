//! `--update-check`: runs a server update, a failed update and a restore against real releases, without
//! a window, and checks the data each time. Release and CI checks run it on each platform.
//!
//! `--update-check <stage> <release N> [<release N+1> <broken release>] --keys <file> --data <folder>`:
//! - `full` (a new data folder): starts N and adds rows; backs up into a folder whose name has accents;
//!   updates to N+1 (whose migration adds a table), which must keep every row; updates to the broken
//!   release (whose migration fails), which must put N+1 and its data back; restores the backup from the
//!   accented folder alone, which must bring back the rows as they were then, with a dump of the data it
//!   replaced kept.
//! - `cut` (a new data folder): starts N, adds rows, and ends the app the hard way while N+1 migrates.
//! - `recover` (after `cut`): the next start must find N running with the rows as they were.
use super::backup::{self, Kind, Settings};
use super::postgres::Postgres;
use super::update::{Bundled, Keys, Marker, Target};
use super::{Paths, ServerError, Source, Step, Supervisor, payload, secrets};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub const ARG: &str = "--update-check";
/// The exit code of a `cut`, as a power loss would leave it.
pub const CUT_EXIT: i32 = 9;
/// A table only this check writes, and the table N+1's migration adds.
const ROWS: &str = "update_check_rows";
pub const MIGRATION_TABLE: &str = "update_check_migration";
/// What `cut` wrote, for `recover` to compare.
const COUNTS_FILE: &str = "update-check-counts.json";

struct Options {
    stage: String,
    releases: Vec<PathBuf>,
    keys: PathBuf,
    data: PathBuf,
}

fn parse(args: &[String]) -> Result<Options, String> {
    let mut positional = Vec::new();
    let (mut keys, mut data) = (None, None);
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let mut value = || {
            it.next()
                .map(PathBuf::from)
                .ok_or(format!("{arg} needs a value"))
        };
        match arg.as_str() {
            "--keys" => keys = Some(value()?),
            "--data" => data = Some(value()?),
            other if other.starts_with("--") => return Err(format!("unknown argument: {other}")),
            other => positional.push(other.to_string()),
        }
    }
    let stage = positional
        .first()
        .cloned()
        .ok_or("give a stage: full, cut or recover")?;
    let releases: Vec<PathBuf> = positional[1..].iter().map(PathBuf::from).collect();
    let wanted = match stage.as_str() {
        "full" => 3,
        "cut" => 2,
        "recover" => 1,
        other => return Err(format!("unknown stage: {other}")),
    };
    if releases.len() != wanted {
        return Err(format!("{stage} takes {wanted} release folders"));
    }
    Ok(Options {
        stage,
        releases,
        keys: keys.ok_or("--keys is required")?,
        data: data.ok_or("--data is required (a folder only this check uses)")?,
    })
}

pub fn run(args: &[String]) -> i32 {
    let options = match parse(args) {
        Ok(o) => o,
        Err(e) => {
            eprintln!(
                "{e}\nusage: {ARG} full|cut|recover <release N> [<release N+1> <broken release>] --keys <file> --data <folder>"
            );
            return 2;
        }
    };
    match check(&options) {
        Ok(()) => {
            println!("update check {} passed", options.stage);
            0
        }
        Err(e) => {
            eprintln!("update check {} failed: {e}", options.stage);
            1
        }
    }
}

fn fail(message: &str) -> ServerError {
    ServerError::new("CHECK", message)
}

fn ensure(ok: bool, message: &str) -> Result<(), ServerError> {
    if ok { Ok(()) } else { Err(fail(message)) }
}

fn check(o: &Options) -> Result<(), ServerError> {
    let keys = payload::parse_keys(
        &std::fs::read_to_string(&o.keys).map_err(|e| ServerError::io("read the keys", e))?,
    );
    let fresh = o.stage != "recover";
    let empty = std::fs::read_dir(&o.data).map_or(true, |mut d| d.next().is_none());
    ensure(!fresh || empty, "--data must be a new or empty folder")?;
    let paths = Paths::new(&o.data);
    let sup = Arc::new(Supervisor::new(paths.clone(), true)?);
    let release = |i: usize| Target::Release {
        dir: o.releases[i].clone(),
        keys: keys.clone(),
    };
    let result = match o.stage.as_str() {
        "full" => full(&sup, &o.releases[0], &keys, release(1), release(2)),
        "cut" => cut(&sup, &o.releases[0], &keys, release(1)),
        _ => recover(&sup),
    };
    sup.stop();
    result
}

fn print_step(step: Step) {
    if !matches!(step, Step::Download { .. }) {
        println!("  {step:?}");
    }
}

/// Starts release N in a new data folder and adds 100 rows of this check's own.
fn start_with_rows(
    sup: &Arc<Supervisor>,
    dir: &Path,
    keys: &[[u8; 32]],
) -> Result<String, ServerError> {
    sup.start(
        Source::Release {
            dir: dir.to_path_buf(),
            keys: keys.to_vec(),
        },
        &print_step,
    )?;
    let n = version(sup)?;
    sql(
        sup,
        &format!(
            "SET ROLE hub_owner; CREATE TABLE {ROWS} (id int PRIMARY KEY); \
             INSERT INTO {ROWS} SELECT generate_series(1, 100); GRANT SELECT ON {ROWS} TO hub_backup;"
        ),
    )?;
    println!("server {n} runs, with 100 rows added");
    Ok(n)
}

fn full(
    sup: &Arc<Supervisor>,
    first: &Path,
    keys: &[[u8; 32]],
    next: Target,
    broken: Target,
) -> Result<(), ServerError> {
    let paths = sup.paths().clone();
    let n = start_with_rows(sup, first, keys)?;

    let folder = paths
        .root
        .parent()
        .unwrap_or(&paths.root)
        .join("Bản sao lưu Ổ ngoài");
    std::fs::create_dir_all(&folder).map_err(|e| ServerError::io("create the backup folder", e))?;
    Settings {
        backup_folder: Some(folder.clone()),
        ..Settings::load(&paths)
    }
    .save(&paths)?;
    let at_backup = counts(sup)?;
    let dump = sup.back_up(Kind::Manual, &Bundled::default())?;
    let name = file_name(&dump);
    let copy = name.replace(".dump", ".gfbackup");
    ensure(
        folder.join(&copy).is_file(),
        "the backup was not copied to the chosen folder",
    )?;
    println!("backup {name} taken and copied to {}", folder.display());

    sql(
        sup,
        &format!("INSERT INTO {ROWS} SELECT generate_series(101, 150)"),
    )?;
    let before = counts(sup)?;

    sup.update(next, &print_step)?;
    let n1 = version(sup)?;
    ensure(
        payload::newer(&n1, &n),
        &format!("the update left {n1}, not a newer version than {n}"),
    )?;
    ensure(running(sup), "the server does not run after the update")?;
    let after = counts(sup)?;
    ensure(
        after.contains_key(MIGRATION_TABLE),
        "the migration of the new version did not run",
    )?;
    same_rows(&before, &after, "after the update")?;
    ensure(
        !paths.payload(&n).exists(),
        "the version before stayed installed after the update",
    )?;
    println!("updated {n} -> {n1}: the migration ran and every row is kept");

    let before = counts(sup)?;
    match sup.update(broken, &print_step) {
        Err(e) if e.code == "UPDATE_FAILED" => {
            println!("the broken release failed as expected: {e}")
        }
        Err(e) => {
            return Err(fail(&format!(
                "the broken release failed with {e}, not UPDATE_FAILED"
            )));
        }
        Ok(()) => return Err(fail("the broken release did not fail")),
    }
    ensure(
        version(sup)? == n1,
        "the failed update did not put the version before back",
    )?;
    ensure(
        running(sup),
        "the server does not run after the failed update",
    )?;
    ensure(
        sup.work().failure.is_some(),
        "the failed update is not shown",
    )?;
    ensure(
        matches!(Marker::load(&paths), Ok(None)),
        "the failed update left its marker",
    )?;
    same_rows(&before, &counts(sup)?, "after the failed update")?;
    // Folders only: the pointer to the version in use is a file beside them.
    let installed = std::fs::read_dir(paths.payloads())
        .map_or(0, |d| d.flatten().filter(|e| e.path().is_dir()).count());
    ensure(installed == 1, "the broken release stayed installed")?;
    println!("the failed update put {n1} and its data back");

    // The restore must read the copy in the accented folder: the one in the data folder goes.
    std::fs::remove_file(&dump).map_err(|e| ServerError::io("remove the data folder's copy", e))?;
    let listed: Vec<String> = backup::list(&paths, Some(&folder))
        .into_iter()
        .map(|b| b.name)
        .collect();
    let restored = sup.restore(&name, None, &print_step)?;
    ensure(
        restored.keys == Keys::Readable,
        "the keys do not read the restored data",
    )?;
    ensure(running(sup), "the server does not run after the restore")?;
    same_rows(&at_backup, &counts(sup)?, "after the restore")?;
    // The restore dumps the data it replaces with `hub backup`; the start after it dumps again.
    let replaced = backup::last_dump(&paths);
    ensure(
        replaced.as_ref().is_some_and(|r| {
            !listed.contains(r)
                && backup::list(&paths, Some(&folder))
                    .iter()
                    .any(|b| &b.name == r)
        }),
        "no dump of the replaced data was kept",
    )?;
    println!("restored {name} from the accented folder; the data it replaced was dumped first");
    Ok(())
}

fn cut(
    sup: &Arc<Supervisor>,
    first: &Path,
    keys: &[[u8; 32]],
    next: Target,
) -> Result<(), ServerError> {
    let paths = sup.paths().clone();
    let n = start_with_rows(sup, first, keys)?;
    let before = counts(sup)?;
    let json = serde_json::to_vec(&(n, before)).expect("counts serialize");
    std::fs::write(paths.root.join(COUNTS_FILE), json)
        .map_err(|e| ServerError::io("write the counts", e))?;
    let updating = AtomicBool::new(false);
    sup.update(next, &|step| {
        print_step(step);
        if matches!(step, Step::Backup) {
            updating.store(true, Ordering::SeqCst);
        }
        if updating.load(Ordering::SeqCst) && matches!(step, Step::Migrate) {
            // The app ends the way a power loss ends it: no stop, no cleanup.
            println!(
                "ending the app while the new version migrates (pid {})",
                std::process::id()
            );
            std::process::exit(CUT_EXIT);
        }
    })?;
    Err(fail("the update finished before it could be cut"))
}

fn recover(sup: &Arc<Supervisor>) -> Result<(), ServerError> {
    let paths = sup.paths().clone();
    let bytes = std::fs::read(paths.root.join(COUNTS_FILE))
        .map_err(|e| ServerError::io("read the counts `cut` wrote", e))?;
    let (n, before): (String, BTreeMap<String, i64>) =
        serde_json::from_slice(&bytes).map_err(|e| fail(&e.to_string()))?;
    ensure(
        matches!(Marker::load(&paths), Ok(Some(_))),
        "the cut left no marker to recover from",
    )?;
    // Started as the app starts: from what is installed.
    sup.start(Source::Download, &print_step)?;
    ensure(
        matches!(Marker::load(&paths), Ok(None)),
        "the start did not finish the cut update",
    )?;
    ensure(
        version(sup)? == n,
        "the start after the cut did not go back to the version before",
    )?;
    ensure(running(sup), "the server does not run after the cut")?;
    same_rows(&before, &counts(sup)?, "after the cut")?;
    println!("the start after the cut runs {n} with every row");
    Ok(())
}

fn version(sup: &Supervisor) -> Result<String, ServerError> {
    payload::current_version(sup.paths()).ok_or_else(|| fail("no server version in use"))
}

fn running(sup: &Supervisor) -> bool {
    let Some(url) = sup.status().url else {
        return false;
    };
    super::health::ok(&format!("{url}/api/public-config"), Duration::from_secs(10))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Every table of the hub's schema with its row count, read as the superuser (no row security).
fn counts(sup: &Supervisor) -> Result<BTreeMap<String, i64>, ServerError> {
    let out = sql(
        sup,
        "SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', \
         table_name), false, true, '')))[1]::text FROM information_schema.tables \
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
    )?;
    let mut map = BTreeMap::new();
    for line in out.lines().filter(|l| !l.is_empty()) {
        let (table, count) = line
            .split_once('|')
            .ok_or_else(|| fail(&format!("unexpected psql line: {line}")))?;
        let count = count
            .trim()
            .parse()
            .map_err(|_| fail(&format!("unexpected count: {line}")))?;
        map.insert(table.to_string(), count);
    }
    ensure(
        map.get(ROWS).is_some_and(|c| *c > 0),
        "this check's rows are missing",
    )?;
    Ok(map)
}

/// No table in `before` lost a row in `after`, and this check's own table holds exactly as many.
/// Other tables may gain rows: the running hub writes on its own (alerts it opens, their audit).
fn same_rows(
    before: &BTreeMap<String, i64>,
    after: &BTreeMap<String, i64>,
    when: &str,
) -> Result<(), ServerError> {
    let changed: Vec<String> = before
        .iter()
        .filter(|(table, n)| match after.get(*table) {
            Some(m) if table.as_str() == ROWS => m != *n,
            Some(m) => m < *n,
            None => true,
        })
        .map(|(table, n)| format!("{table}: {n} -> {:?}", after.get(table)))
        .collect();
    ensure(
        changed.is_empty(),
        &format!("rows were lost {when}: {}", changed.join(", ")),
    )?;
    println!(
        "  {} tables, {} rows, all kept {when}",
        before.len(),
        before.values().sum::<i64>()
    );
    Ok(())
}

/// Runs `query` on the hub database as the superuser; returns psql's unaligned output.
fn sql(sup: &Supervisor, query: &str) -> Result<String, ServerError> {
    let port = {
        let guard = sup.running.lock().unwrap();
        guard
            .as_ref()
            .ok_or_else(|| fail("the server is not running"))?
            .pg_port
    };
    let payload_dir = payload::current(sup.paths()).ok_or_else(|| fail("no server installed"))?;
    let secrets = secrets::load_or_create(&sup.paths().secrets())?;
    let pg = Postgres::new(&payload_dir, sup.paths());
    let mut cmd = backup::psql(&pg, &secrets, port, "hub");
    cmd.args(["-At", "-c", query]);
    let out = crate::process::run(cmd, Duration::from_secs(120), |_| {}, |_, _| {})
        .map_err(|e| ServerError::io("run psql", e))?;
    ensure(
        out.code == Some(0),
        &format!("psql failed: {}", out.stderr.trim()),
    )?;
    Ok(out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_its_arguments() {
        let o = parse(&args(&[
            "full", "a", "b", "c", "--keys", "k", "--data", "d",
        ]))
        .unwrap();
        assert_eq!(o.stage, "full");
        assert_eq!(o.releases.len(), 3);
        assert!(parse(&args(&["full", "a", "--keys", "k", "--data", "d"])).is_err());
        assert!(parse(&args(&["cut", "a", "b", "--keys", "k"])).is_err());
        assert!(parse(&args(&["recover", "a", "--keys", "k", "--data", "d"])).is_ok());
        assert!(parse(&args(&["later", "a", "--keys", "k", "--data", "d"])).is_err());
        assert!(parse(&args(&[])).is_err());
    }

    #[test]
    fn compares_row_counts() {
        let before = BTreeMap::from([("a".to_string(), 3), ("b".to_string(), 0)]);
        let mut after = before.clone();
        after.insert(MIGRATION_TABLE.into(), 0);
        assert!(same_rows(&before, &after, "now").is_ok());
        after.insert("b".into(), 1);
        assert!(same_rows(&before, &after, "now").is_ok());
        after.insert("a".into(), 2);
        assert!(same_rows(&before, &after, "now").is_err());
        let mut own = BTreeMap::from([(ROWS.to_string(), 150)]);
        let kept = own.clone();
        own.insert(ROWS.into(), 151);
        assert!(same_rows(&kept, &own, "now").is_err());
    }
}
