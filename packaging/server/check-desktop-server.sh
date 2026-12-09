#!/usr/bin/env bash
# Runs a signed server release the way the desktop app does, with the app's own binary, in its default
# data folder (or in --data, to keep a local run out of the real one):
#
#   check-desktop-server.sh --app <gomfeed-desktop binary> --release <dir> --keys <public keys file>
#                           [--data <dir>]
#
# 1. `--server-check`: two starts and stops; in the first the hub is killed and the app must start it
#    again. Nothing may be left running and no secret may reach a log.
# 2. While the server runs, the sign-in page must load through the web app. Then the app is killed
#    hard (kill -9; taskkill /F on Windows): Postgres, the hub and the web app must end with it (the
#    watchdog on macOS, the job object on Windows).
# 3. `--server-check` again: the next start comes up on the same cluster and ports.
# Needs Node on PATH to read the app's state file.
set -euo pipefail

die() {
  echo "check-desktop-server: $*" >&2
  exit 1
}

app='' release='' keys='' data_arg=()
while [ $# -gt 0 ]; do
  case "$1" in
    --app) app="${2:?}"; shift 2 ;;
    --release) release="${2:?}"; shift 2 ;;
    --keys) keys="${2:?}"; shift 2 ;;
    --data) data_arg=(--data "${2:?}"); shift 2 ;;
    *) die "usage: check-desktop-server.sh --app <binary> --release <dir> --keys <file> [--data <dir>]" ;;
  esac
done
[ -n "$app" ] && [ -n "$release" ] && [ -n "$keys" ] || die "give --app, --release and --keys"

windows=0
case "$(uname -s)" in MINGW* | MSYS*) windows=1 ;; esac
# Git Bash converts paths in arguments for Windows programs, but not inside other text.
native() { if [ "$windows" = 1 ]; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
alive() {
  if [ "$windows" = 1 ]; then
    tasklist //FI "PID eq $1" //NH 2>/dev/null | grep -qw "$1"
  else
    kill -0 "$1" 2>/dev/null
  fi
}
hard_kill() {
  if [ "$windows" = 1 ]; then taskkill //F //PID "$1" >/dev/null; else kill -9 "$1"; fi
}

check=("$app" --server-check "$(native "$release")" --keys "$(native "$keys")" ${data_arg[@]+"${data_arg[@]}"})
out="$(mktemp -d)"
held=''
cleanup() {
  [ -z "$held" ] || ! kill -0 "$held" 2>/dev/null || kill "$held" 2>/dev/null || true
  rm -rf "$out"
}
trap cleanup EXIT

echo "== the server check"
"${check[@]}" | tee "$out/first.log"
data="$(sed -n 's/^data folder: //p' "$out/first.log" | tr -d '\r')"
[ -n "$data" ] || die "the check printed no data folder"

echo "== a hard kill of the app while the server runs"
"${check[@]}" --hold 600 >"$out/held.log" 2>&1 &
held=$!
for _ in $(seq 1 600); do
  grep -q "round 1: holding" "$out/held.log" && break
  kill -0 "$held" 2>/dev/null || { cat "$out/held.log"; die "the app ended before the server was up"; }
  sleep 0.5
done
cat "$out/held.log"
app_pid="$(sed -n 's/.*(app pid \([0-9]*\)).*/\1/p' "$out/held.log" | tr -d '\r')"
[ -n "$app_pid" ] || die "the app did not hold the server up"
read -r hub_pid web_pid pg_pid web_port < <(node -e '
  const fs = require("fs"), path = require("path");
  const state = JSON.parse(fs.readFileSync(path.join(process.argv[1], "state.json"), "utf8"));
  const pg = fs.readFileSync(path.join(process.argv[1], "pgdata", "postmaster.pid"), "utf8").split("\n")[0];
  console.log(state.hubPid, state.webPid, pg.trim(), state.webPort);
' "$data")
echo "app $app_pid, postgres $pg_pid, hub $hub_pid, web $web_pid"
for pid in "$app_pid" "$pg_pid" "$hub_pid" "$web_pid"; do alive "$pid" || die "pid $pid is not running before the kill"; done
# The sign-in page asks the hub from the web's server side, apart from the `/api` rewrites.
login="$(curl -s -m 30 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$web_port/login")"
[ "$login" = 200 ] || die "the sign-in page answered $login"
echo "the sign-in page loads"
hard_kill "$app_pid"
wait "$held" 2>/dev/null || true
held=''
left=()
for _ in $(seq 1 60); do
  left=()
  for pid in "$pg_pid" "$hub_pid" "$web_pid"; do alive "$pid" && left+=("$pid"); done
  [ ${#left[@]} -eq 0 ] && break
  sleep 0.5
done
[ ${#left[@]} -eq 0 ] || die "still running 30 s after the app was killed: ${left[*]}"
echo "postgres, hub and web ended with the app"

echo "== the server check after the kill"
"${check[@]}"
