#!/usr/bin/env bash
# Nightly off-site copy of the hub's backups, run on the host next to the compose stack (cron or a
# systemd timer; see https://gomfeed.com/en/docs/self-host/backups#offsite-copies):
#   1. reads `last-success` from the stack's `backups` volume and takes the dump it names;
#   2. refuses (exit 1, Healthchecks.io /fail) when that dump is older than MAX_AGE_HOURS or was
#      already uploaded by an earlier run (STATE_DIR/last-uploaded), so a stalled `backup` service
#      cannot hide behind green nightly pings;
#   3. encrypts the dump and a gzipped tar of the `artifacts` volume with `age` to AGE_RECIPIENT (a
#      public key: the host can encrypt but never decrypt);
#   4. uploads both with `rclone copyto --immutable` under a new timestamped prefix of RCLONE_DEST.
#      It never deletes or overwrites anything: the bucket's lock and lifecycle rules expire old copies;
#   5. records the dump as uploaded and pings HC_PING_URL.
#
# Usage: offsite-backup.sh [--dry-run] [--env-file FILE]
#   --env-file FILE  configuration (default /etc/gomfeed/offsite-backup.env), kept outside the
#                    repository; variables are listed below
#   --dry-run        reads the volumes and checks everything, but writes plain copies to a
#                    temporary directory instead of encrypting, prints the upload and the ping
#                    instead of doing them, and records nothing; `age` and `rclone` need not exist
#
# Configuration (environment file):
#   AGE_RECIPIENT    required, age public key (age1...)
#   RCLONE_DEST      required, rclone remote and path, e.g. s3:<bucket>/hub
#   HC_PING_URL      required, Healthchecks.io ping URL (https://hc-ping.com/<uuid>, or your own
#                    Healthchecks instance)
#   COMPOSE_PROJECT  compose project of the hub (default social-collector-hub): volumes are
#                    <project>_backups and <project>_artifacts
#   STATE_DIR        where the last uploaded dump is recorded (default /var/lib/gomfeed-offsite-backup)
#   MAX_AGE_HOURS    newest dump must be younger than this (default 26)
#   HELPER_IMAGE     image that reads the volumes (default alpine:3.22)
#   RCLONE_CONFIG    rclone's own variable: its configuration file, holding the bucket's credentials
set -euo pipefail

dry_run=0
env_file=/etc/gomfeed/offsite-backup.env
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --env-file)
      [ $# -ge 2 ] || { echo "offsite-backup: --env-file needs a file" >&2; exit 2; }
      env_file="$2"
      shift
      ;;
    *) echo "offsite-backup: unknown argument: $1 (usage: $0 [--dry-run] [--env-file FILE])" >&2; exit 2 ;;
  esac
  shift
done

log() { printf 'offsite-backup: %s\n' "$*" >&2; }

[ -r "$env_file" ] || { log "cannot read ${env_file}"; exit 2; }
set -a
# shellcheck source=/dev/null
. "$env_file"
set +a

: "${AGE_RECIPIENT:?AGE_RECIPIENT is not set in ${env_file}}"
: "${RCLONE_DEST:?RCLONE_DEST is not set in ${env_file}}"
: "${HC_PING_URL:?HC_PING_URL is not set in ${env_file}}"
project="${COMPOSE_PROJECT:-social-collector-hub}"
state_dir="${STATE_DIR:-/var/lib/gomfeed-offsite-backup}"
max_age_hours="${MAX_AGE_HOURS:-26}"
helper_image="${HELPER_IMAGE:-alpine:3.22}"

[[ "$AGE_RECIPIENT" =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || { log "AGE_RECIPIENT is not an age public key (age1...)"; exit 2; }
[[ "$RCLONE_DEST" =~ ^[A-Za-z0-9_-]+:[^[:space:]]+$ ]] || { log "RCLONE_DEST must be remote:bucket[/path]"; exit 2; }
[[ "$HC_PING_URL" =~ ^https://[^[:space:]]+$ ]] || { log "HC_PING_URL must be an https URL"; exit 2; }
[[ "$max_age_hours" =~ ^[1-9][0-9]*$ ]] || { log "MAX_AGE_HOURS must be a positive whole number"; exit 2; }
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { log "COMPOSE_PROJECT is not a compose project name"; exit 2; }
HC_PING_URL="${HC_PING_URL%/}"

# Pings Healthchecks.io; the body shows up in the check's event log.
ping_hc() {
  local url="$1" body="$2"
  if [ "$dry_run" = 1 ]; then
    case "$url" in */fail) log "dry run: would ping Healthchecks.io /fail: ${body}" ;; *) log "dry run: would ping Healthchecks.io: ${body}" ;; esac
    return 0
  fi
  curl --fail --silent --show-error --max-time 10 --retry 3 --data-raw "$body" "$url" >/dev/null \
    || log "could not ping Healthchecks.io"
}

work=""
finished=0
on_exit() {
  local status=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$finished" != 1 ]; then
    [ "$status" = 0 ] && status=1
    ping_hc "${HC_PING_URL}/fail" "offsite backup failed (exit ${status}): ${failure:-see the log on the host}"
  fi
  exit "$status"
}
failure=""
trap on_exit EXIT
fail() { failure="$*"; log "$*"; exit 1; }

command -v docker >/dev/null || fail "docker is not installed"
command -v curl >/dev/null || fail "curl is not installed"
if [ "$dry_run" = 0 ]; then
  command -v age >/dev/null || fail "age is not installed"
  command -v rclone >/dev/null || fail "rclone is not installed"
fi

backups_volume="${project}_backups"
artifacts_volume="${project}_artifacts"
docker volume inspect "$backups_volume" >/dev/null 2>&1 || fail "no volume ${backups_volume}"
docker volume inspect "$artifacts_volume" >/dev/null 2>&1 || fail "no volume ${artifacts_volume}"

# Runs the helper image with a volume mounted read-only at /src and no network.
in_volume() {
  local volume="$1"
  shift
  docker run --rm --network none --volume "${volume}:/src:ro" "$helper_image" "$@"
}

mkdir -p "$state_dir"
chmod 700 "$state_dir"
if command -v flock >/dev/null; then
  exec 9>"${state_dir}/lock"
  flock --nonblock 9 || fail "another run holds ${state_dir}/lock"
fi

# 1. The newest dump, as the backup service recorded it.
last_success="$(in_volume "$backups_volume" cat /src/last-success)" || fail "no last-success in ${backups_volume}"
dump="$(printf '%s' "$last_success" | sed -n 's/.*"file":"\([^"]*\)".*/\1/p')"
[[ "$dump" =~ ^hub-[0-9TZ-]+\.dump$ ]] || fail "last-success names no dump: ${last_success}"
dump_mtime="$(in_volume "$backups_volume" stat -c %Y "/src/${dump}")" || fail "${dump} is missing from ${backups_volume}"
[[ "$dump_mtime" =~ ^[0-9]+$ ]] || fail "cannot read the time of ${dump}"
age_seconds=$(( $(date +%s) - dump_mtime ))
(( age_seconds < max_age_hours * 3600 )) \
  || fail "newest dump ${dump} is $(( age_seconds / 3600 )) h old (limit ${max_age_hours} h): the backup service is not dumping"

# 2. Not the one uploaded last time.
last_uploaded="$(cat "${state_dir}/last-uploaded" 2>/dev/null || true)"
[ "$dump" != "$last_uploaded" ] || fail "newest dump ${dump} was already uploaded: no new dump since the last run"
log "newest dump ${dump}, $(( age_seconds / 60 )) min old"

# 3. Encrypted copies (plain ones in a dry run) in a private temporary directory.
umask 077
work="$(mktemp -d "${state_dir}/run.XXXXXX")"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
encrypt() {
  if [ "$dry_run" = 1 ]; then cat; else age --encrypt --recipient "$AGE_RECIPIENT"; fi
}
suffix=".age"
[ "$dry_run" = 1 ] && suffix=".plain"
dump_out="${work}/${dump}${suffix}"
artifacts_out="${work}/artifacts-${stamp}.tar.gz${suffix}"
in_volume "$backups_volume" cat "/src/${dump}" | encrypt >"$dump_out" || fail "could not read or encrypt ${dump}"
[ -s "$dump_out" ] || fail "${dump} came out empty"
in_volume "$artifacts_volume" tar -C /src -czf - . | encrypt >"$artifacts_out" || fail "could not archive or encrypt the artifacts"
[ -s "$artifacts_out" ] || fail "the artifacts archive came out empty"
size() { wc -c <"$1" | tr -d ' '; }
log "prepared ${dump}${suffix} ($(size "$dump_out") bytes) and $(basename "$artifacts_out") ($(size "$artifacts_out") bytes)"

# 4. Upload under a prefix no earlier run used. --immutable refuses to replace an object that exists;
#    --s3-no-check-bucket lets an object-scoped token upload without bucket rights.
dest="${RCLONE_DEST%/}/${stamp}"
upload() {
  local file="$1" name="$2"
  if [ "$dry_run" = 1 ]; then
    log "dry run: would upload $(basename "$file") as ${dest}/${name}"
    return 0
  fi
  rclone copyto --immutable --s3-no-check-bucket --retries 3 "$file" "${dest}/${name}"
}
upload "$dump_out" "${dump}.age" || fail "upload of ${dump} failed"
upload "$artifacts_out" "artifacts.tar.gz.age" || fail "upload of the artifacts failed"

# 5. Recorded, then reported.
if [ "$dry_run" = 0 ]; then
  printf '%s\n' "$dump" >"${state_dir}/last-uploaded.tmp"
  mv "${state_dir}/last-uploaded.tmp" "${state_dir}/last-uploaded"
fi
finished=1
ping_hc "$HC_PING_URL" "uploaded ${dump} and the artifacts to ${dest}"
log "done: ${dest}"
