#!/usr/bin/env bash
# Smoke test of the self-hosted stack: builds the image, starts compose with throwaway secrets,
# then checks /healthz, that `migrate` is safe to run twice, and that the CLI starts inside the
# image. Leaves the stack running unless SMOKE_DOWN=1.
# Usage: scripts/compose-smoke.sh   (from the repository root; needs docker compose and openssl)
set -euo pipefail

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-hub-smoke}"
export HUB_PORT="${HUB_PORT:-3300}"
export BETTER_AUTH_URL="${BETTER_AUTH_URL:-http://localhost:${HUB_PORT}}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$(openssl rand -hex 16)}"
export HUB_OWNER_PASSWORD="${HUB_OWNER_PASSWORD:-$(openssl rand -hex 16)}"
export HUB_APP_PASSWORD="${HUB_APP_PASSWORD:-$(openssl rand -hex 16)}"
export HUB_SYSTEM_PASSWORD="${HUB_SYSTEM_PASSWORD:-$(openssl rand -hex 16)}"
export HUB_KEK="${HUB_KEK:-$(openssl rand -base64 32)}"
export BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"

# Compose interpolates compose.yaml on every command (restart, logs, down too), so later CI steps
# need the same values: hand them to GitHub Actions, masked in the logs.
if [ -n "${GITHUB_ENV:-}" ]; then
  for name in COMPOSE_PROJECT_NAME HUB_PORT BETTER_AUTH_URL POSTGRES_PASSWORD HUB_OWNER_PASSWORD \
    HUB_APP_PASSWORD HUB_SYSTEM_PASSWORD HUB_KEK BETTER_AUTH_SECRET; do
    case "$name" in *PASSWORD | HUB_KEK | *SECRET) echo "::add-mask::${!name}" ;; esac
    echo "${name}=${!name}" >> "$GITHUB_ENV"
  done
fi

compose() { docker compose --file compose.yaml "$@"; }

fail() {
  echo "smoke: $*" >&2
  compose ps -a >&2 || true
  compose logs --no-color --tail 80 >&2 || true
  exit 1
}

compose up --detach --build --wait hub || fail "stack did not become healthy"

base="http://localhost:${HUB_PORT}"
curl --fail --silent "${base}/healthz" | grep -q '"ok":true' || fail "/healthz is not ok"
echo "smoke: /healthz ok"

compose run --rm migrate || fail "second migrate run failed"
echo "smoke: migrate is idempotent"

compose run --rm --no-deps --entrypoint node hub apps/hub/dist/cli.js --help 2>&1 | grep -q 'Usage: hub <command>' \
  || fail "hub CLI help did not start in the image"
echo "smoke: CLI help ok"

if [ "${SMOKE_DOWN:-0}" = "1" ]; then
  compose down --volumes
fi
echo "smoke: ok (${base})"
