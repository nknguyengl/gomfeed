#!/usr/bin/env bash
# Restore drill: brings a hub backup up on a throwaway stack and proves it is usable.
#   1. compose project `hub-restore` (hub on 127.0.0.1:3400) with random passwords;
#   2. postgres → db-init (roles) → pg_restore --clean --if-exists --exit-on-error as superuser →
#      migrate (no-op, or only migrations newer than the dump) → hub;
#   3. /healthz, then `hub system check-secrets`: every stored secret must decrypt with the KEK;
#   4. down --volumes, unless KEEP=1.
# Prints how long each step took (the measured restore time).
#
# Usage (repository root): HUB_KEK=<base64 KEK> scripts/hub-restore-drill.sh <dump file>
#   HUB_KEK_FILE=<file>  read the KEK from a file instead
#   HUB_IMAGE=<image>    hub image to run (default social-collector-hub:local, built if missing)
#   KEEP=1               leave the stack running (the KEK stays only in the hub container's
#                        environment until the stack is removed)
# The KEK never comes from the repository's env file: give the one kept apart from the backups.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() { echo "usage: HUB_KEK=<base64 KEK> $0 <dump file>" >&2; exit 2; }
[ $# -eq 1 ] || usage
dump="$1"
[ -f "$dump" ] && [ -r "$dump" ] || { echo "drill: cannot read dump ${dump}" >&2; exit 2; }
if [ -n "${HUB_KEK_FILE:-}" ]; then
  [ -z "${HUB_KEK:-}" ] || { echo "drill: set HUB_KEK or HUB_KEK_FILE, not both" >&2; exit 2; }
  HUB_KEK="$(tr -d '[:space:]' < "$HUB_KEK_FILE")"
fi
[ -n "${HUB_KEK:-}" ] || usage

project="${DRILL_PROJECT:-hub-restore}"
port="${DRILL_PORT:-3400}"
image="${HUB_IMAGE:-social-collector-hub:local}"

work="$(mktemp -d "${TMPDIR:-/tmp}/hub-restore-drill.XXXXXX")"
chmod 700 "$work"
vars="$work/stack.vars"
(
  umask 077
  cat > "$vars" <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 16)
HUB_OWNER_PASSWORD=$(openssl rand -hex 16)
HUB_APP_PASSWORD=$(openssl rand -hex 16)
HUB_SYSTEM_PASSWORD=$(openssl rand -hex 16)
HUB_KEK=${HUB_KEK}
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
BETTER_AUTH_URL=http://localhost:${port}
HUB_IMAGE=${image}
HUB_PORT=${port}
HUB_BIND_ADDRESS=127.0.0.1
EOF
)

# Values come only from the generated file: the caller's environment would override it in compose's
# interpolation (a HUB_KEK_FILE there would even stop the hub), so those names are dropped.
unset_args=()
while IFS= read -r name; do unset_args+=(-u "$name"); done < <(grep -ohE '\$\{[A-Z_][A-Z0-9_]*' compose.yaml | cut -c3- | sort -u)
compose() { env "${unset_args[@]}" docker compose --project-name "$project" --env-file "$vars" --file compose.yaml "$@"; }

# The hub reads the KEK once, when its container is created; afterwards the file keeps no copy, so
# a stack left running (KEEP=1) leaves no KEK on disk. Later compose commands need no KEK.
forget_kek() {
  [ -f "$vars" ] || return 0
  (umask 077 && grep -v '^HUB_KEK=' "$vars" > "$vars.next" || true) && mv "$vars.next" "$vars"
}

finish() {
  local code=$?
  if [ "${KEEP:-0}" = "1" ]; then
    forget_kek
    echo "drill: stack left running on http://localhost:${port}; stop it with:"
    echo "  docker compose --project-name $project --env-file $vars --file compose.yaml down --volumes && rm -rf $work"
    echo "drill: the hub container holds the KEK in its environment until it is removed: run the command above when done"
  else
    compose down --volumes --remove-orphans >/dev/null 2>&1 || echo "drill: could not remove the $project stack" >&2
    rm -rf "$work"
  fi
  exit "$code"
}
trap finish EXIT

fail() {
  echo "drill: FAILED: $*" >&2
  compose ps -a >&2 || true
  compose logs --no-color --tail 60 >&2 || true
  exit 1
}

total_started=$SECONDS
step_started=$SECONDS
step() { echo "drill: $1 ($((SECONDS - step_started)) s)"; step_started=$SECONDS; }

compose up --detach --wait postgres || fail "postgres did not become healthy"
step "postgres healthy"
compose up --no-deps db-init --exit-code-from db-init >/dev/null || fail "db-init failed"
step "roles created"
# Custom-format dumps restore from stdin; objects are owned by the roles db-init just created.
compose exec -T postgres pg_restore --username=postgres --dbname=hub --clean --if-exists --exit-on-error --no-password < "$dump" \
  || fail "pg_restore failed"
step "pg_restore of $(basename "$dump")"
compose up --no-deps migrate --exit-code-from migrate || fail "migrate failed"
step "migrate"
compose up --detach --wait --no-deps hub || fail "hub did not become healthy"
forget_kek
curl --fail --silent "http://localhost:${port}/healthz" | grep -q '"ok":true' || fail "/healthz is not ok"
step "hub healthy"
compose exec -T hub node apps/hub/dist/cli.js system check-secrets --actor restore-drill || fail "some secrets do not decrypt with this KEK"
step "check-secrets"
echo "drill: ok, restored and verified in $((SECONDS - total_started)) s"
