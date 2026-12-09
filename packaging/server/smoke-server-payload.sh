#!/usr/bin/env bash
# Runs a built server payload the way the desktop app will, on the machine it was built for, and fails on
# the first thing that does not work:
#
#   smoke-server-payload.sh --archive <server-*.tar.zst> | --tree <dir> [--offline]
#
# An archive is unpacked first with server-release.ts extract (needs Node 26 on PATH). Then: Node and
# Postgres report their versions; initdb, start and stop a cluster on loopback; `hub prestart` twice
# (create and migrate, then a no-op); pg_trgm and unaccent exist; `hub backup` writes a dump pg_restore reads;
# the hub answers /healthz on the fixed port and the web server forwards /api to it; with network, the
# bundled RSSHub reads a public route. Last, no secret it generated appears in any log.
# Postgres, hub and web listen on 127.0.0.1 only and are stopped on exit.
set -euo pipefail

die() {
  echo "smoke: $*" >&2
  exit 1
}
ok() { echo "ok: $*"; }

archive='' tree='' offline=0
while [ $# -gt 0 ]; do
  case "$1" in
    --archive) archive="${2:?}"; shift 2 ;;
    --tree) tree="${2:?}"; shift 2 ;;
    --offline) offline=1; shift ;;
    *) die "usage: smoke-server-payload.sh --archive <file> | --tree <dir> [--offline]" ;;
  esac
done
{ [ -n "$archive" ] && [ -z "$tree" ]; } || { [ -z "$archive" ] && [ -n "$tree" ]; } || die "give --archive or --tree"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exe=''
case "$(uname -s)" in MINGW* | MSYS*) exe=.exe ;; esac
# Git Bash converts paths in arguments and PATH for Windows programs, but not in other variables.
native() { if [ -n "$exe" ]; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

tmp="$(mktemp -d)"
pids=()
pg_started=0
cleanup() {
  local pid
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid" 2>/dev/null || true; done
  if [ "$pg_started" = 1 ]; then "$tree/postgres/bin/pg_ctl$exe" -D "$tmp/data" -m fast -w stop >/dev/null 2>&1 || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

if [ -n "$archive" ]; then
  node "$REPO/packaging/server/server-release.ts" extract --archive "$archive" --out "$tmp/payload"
  tree="$tmp/payload"
fi
tree="$(cd "$tree" && pwd)"
NODE="$tree/node/node$exe"
PG="$tree/postgres/bin"
version="$(cat "$tree/VERSION")"
hub_port="$(tr -d '[:space:]' < "$REPO/packaging/server/hub-port.txt")"
pg_port=55439
web_port=55440

for port in "$hub_port" "$pg_port" "$web_port"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then die "port $port is already in use on 127.0.0.1"; fi
done

[ "$("$NODE" --version)" = "v$(cat "$REPO/packaging/agent/node-version.txt")" ] || die "node is $("$NODE" --version)"
ok "node $("$NODE" --version)"
pg_version="$(awk '$1 == "version" { print $2 }' "$REPO/packaging/server/postgres-version.txt")"
"$PG/postgres$exe" --version | grep -q " ${pg_version%.0}" || die "postgres is $("$PG/postgres$exe" --version)"
ok "$("$PG/postgres$exe" --version)"

# Secrets the run generates; none of them may reach a log.
secret() { "$NODE" -e 'process.stdout.write(require("node:crypto").randomBytes(+process.argv[1]).toString(process.argv[2]))' "$1" "$2"; }
super_pw="$(secret 24 hex)" owner_pw="$(secret 24 hex)" app_pw="$(secret 24 hex)" system_pw="$(secret 24 hex)"
kek="$(secret 32 base64)" auth_secret="$(secret 48 base64)"

printf '%s\n' "$super_pw" >"$tmp/pw"
"$PG/initdb$exe" -D "$tmp/data" -U postgres -E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8 \
  --auth=scram-sha-256 --pwfile="$tmp/pw" >"$tmp/initdb.log" 2>&1 || { cat "$tmp/initdb.log"; die "initdb failed"; }
rm -f "$tmp/pw"
ok "initdb"
# Settings go in the cluster's configuration: pg_ctl -o hands quotes on literally on Windows. Loopback TCP
# only, no Unix socket.
printf '%s\n' "port = $pg_port" "listen_addresses = '127.0.0.1'" "unix_socket_directories = ''" \
  >>"$tmp/data/postgresql.conf"
# pg_ctl's output goes to a file: a pipe would be held open by the server it starts.
"$PG/pg_ctl$exe" -D "$tmp/data" -l "$tmp/postgres.log" -w -t 60 start >"$tmp/pg_ctl.log" 2>&1 ||
  { cat "$tmp/pg_ctl.log" "$tmp/postgres.log"; die "postgres did not start"; }
pg_started=1
ok "postgres on 127.0.0.1:$pg_port"

db="127.0.0.1:$pg_port/hub"
export PATH="$PG:$PATH"
prestart() {
  (cd "$tree/hub" && HUB_ADMIN_DATABASE_URL="postgres://postgres:$super_pw@$db" \
    MIGRATION_DATABASE_URL="postgres://hub_owner:$owner_pw@$db" \
    HUB_APP_PASSWORD="$app_pw" HUB_SYSTEM_PASSWORD="$system_pw" HUB_BACKUP_DIR="$(native "$tmp/backups")" \
    "$NODE" dist/cli.js prestart) >>"$tmp/prestart.log" 2>&1 || { tail -20 "$tmp/prestart.log"; die "hub prestart failed"; }
}
prestart
prestart
ok "hub prestart twice"

extensions="$(PGPASSWORD="$owner_pw" "$PG/psql$exe" -X -At -h 127.0.0.1 -p "$pg_port" -U hub_owner -d hub \
  -c "select string_agg(extname, ',' order by extname) from pg_extension where extname in ('pg_trgm', 'unaccent')")"
[ "$extensions" = pg_trgm,unaccent ] || die "extensions are '$extensions'"
ok "pg_trgm and unaccent"
# The hub's own backup: pg_dump from the payload, as hub_owner under --role=hub_backup.
(cd "$tree/hub" && MIGRATION_DATABASE_URL="postgres://hub_owner:$owner_pw@$db" HUB_BACKUP_DIR="$(native "$tmp/backups")" \
  "$NODE" dist/cli.js backup) >"$tmp/backup.log" 2>&1 || { tail -20 "$tmp/backup.log"; die "hub backup failed"; }
dump="$(find "$tmp/backups" -type f -name '*.dump' | sort | tail -1)"
[ -n "$dump" ] || die "hub backup wrote no dump"
tables="$("$PG/pg_restore$exe" --list "$dump" | grep -c ' TABLE ' || true)"
[ "$tables" -gt 0 ] || die "the dump lists no table"
ok "hub backup and pg_restore --list ($tables tables)"

(cd "$tree/hub" && DATABASE_URL="postgres://hub_app:$app_pw@$db" SYSTEM_DATABASE_URL="postgres://hub_system:$system_pw@$db" \
  HUB_KEK="$kek" BETTER_AUTH_SECRET="$auth_secret" BETTER_AUTH_URL="http://127.0.0.1:$web_port" \
  HUB_ARTIFACT_DIR="$(native "$tmp/artifacts")" HUB_TRUST_PROXY=loopback HOST=127.0.0.1 PORT="$hub_port" NODE_ENV=production \
  exec "$NODE" dist/main.js) >"$tmp/hub.log" 2>&1 &
pids+=($!)
(cd "$tree/web" && NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=127.0.0.1 PORT="$web_port" \
  exec "$NODE" apps/web/server.js) >"$tmp/web.log" 2>&1 &
pids+=($!)

wait_for() {
  local url="$1" log="$2" _
  for _ in $(seq 1 60); do
    curl -fsS -o /dev/null "$url" 2>/dev/null && return 0
    sleep 1
  done
  tail -20 "$log"
  die "$url did not answer in 60 s"
}
wait_for "http://127.0.0.1:$hub_port/healthz" "$tmp/hub.log"
ok "hub /healthz on 127.0.0.1:$hub_port"
wait_for "http://127.0.0.1:$web_port/icon.svg" "$tmp/web.log"
config="$(curl -fsS "http://127.0.0.1:$web_port/api/public-config")" || die "the web server does not forward /api to the hub"
case "$config" in *'"mail"'*) ;; *) die "unexpected /api/public-config answer: $config" ;; esac
ok "web on 127.0.0.1:$web_port forwards /api to the hub"

if [ "$offline" = 0 ]; then
  (cd "$tree/hub" && "$NODE" --input-type=module -e "
    const { createRsshubClient } = await import('./dist/modules/collect/adapters/rsshub-client.js');
    const r = await createRsshubClient().fetch('/hackernews/best', 5);
    if (!Array.isArray(r.items) || r.items.length === 0) throw new Error('RSSHub returned no item');
    console.log('rsshub items: ' + r.items.length);
    process.exit(0);
  ") >"$tmp/rsshub.log" 2>&1 || { tail -20 "$tmp/rsshub.log"; die "RSSHub failed"; }
  ok "$(tail -1 "$tmp/rsshub.log")"
fi

for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
pids=()
"$PG/pg_ctl$exe" -D "$tmp/data" -m fast -w stop >/dev/null
pg_started=0
ok "stopped"

leaks=0
for value in "$super_pw" "$owner_pw" "$app_pw" "$system_pw" "$kek" "$auth_secret"; do
  if grep -rqF -- "$value" "$tmp"/*.log 2>/dev/null; then leaks=$((leaks + 1)); fi
done
[ "$leaks" = 0 ] || die "$leaks generated secrets appear in the logs"
ok "no secret in the logs"
echo "smoke: server $version passed"
