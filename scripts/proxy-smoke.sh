#!/usr/bin/env bash
# Smoke test of the hub and the web app behind Caddy (compose.yaml + compose.proxy.yaml) on
# https://localhost:8443 with Caddy's internal CA, in its own compose project with throwaway secrets.
# Checks that:
#   - the proxy answers over HTTP/2;
#   - `/healthz`, `/api` and `/agent` reach the hub, every other path the web app, which publishes
#     no port either;
#   - a server-rendered workspace page, through the web image, shows the member's data read from
#     the hub (HUB_URL at run time, the session cookie forwarded);
#   - an event stream through the proxy is HTTP/2, uncompressed, and delivers the 25 s ping in time;
#   - the setup wizard's suggestion stream through the proxy is HTTP/2, uncompressed, and ends;
#   - hub and web start with error reporting on (a Sentry DSN that resolves nowhere);
#   - the backup service becomes healthy, writes 0600 dumps, and a dump never contains the KEK;
#   - /agent-releases/ serves files from the mounted directory, the index with a short cache,
#     and lists nothing;
#   - the hub publishes no port, believes only Caddy (a HUB_TRUST_PROXY from the env file is
#     overridden), and better-auth sees the client's address: a forged X-Forwarded-For neither
#     lands in the session nor escapes the sign-in rate limit;
#   - with HUB_SUPPORT_URL, /api/public-config says so; a signup needs no code and comes back
#     signed in.
# A workspace with one stored secret (a fake LLM API key) exists before the last dump, so the dump
# can feed scripts/hub-restore-drill.sh.
#
# Usage (repository root): scripts/proxy-smoke.sh
#   SMOKE_DUMP_TO=<file>  copy the last dump there, and the KEK that opens it to <file>.kek
#   KEEP=1                leave the stack running (prints how to stop it)
#   SMOKE_NO_BUILD=1      reuse existing HUB_IMAGE and WEB_IMAGE instead of building them
# Needs docker compose, curl with HTTP/2, openssl and node. Never reads the repository's own env file:
# every value comes from a generated one.
set -euo pipefail
cd "$(dirname "$0")/.."

project="${SMOKE_PROJECT:-hub-proxy-smoke}"
https_port="${SMOKE_HTTPS_PORT:-8443}"
http_port="${SMOKE_HTTP_PORT:-8088}"
image="${HUB_IMAGE:-social-collector-hub:proxy-smoke}"
web_image="${WEB_IMAGE:-social-collector-web:proxy-smoke}"
# A well-formed DSN on a reserved name: Sentry starts, and every report it tries goes nowhere.
sentry_dsn="https://0123456789abcdef0123456789abcdef@sentry.invalid/1"
base="https://localhost:${https_port}"
# Ping every 25 s (events-controller.ts); one second of slack for the proxy and the clock.
ping_deadline=26

work="$(mktemp -d "${TMPDIR:-/tmp}/hub-proxy-smoke.XXXXXX")"
chmod 700 "$work"
vars="$work/stack.vars"
releases="$work/releases"
mkdir -p "$releases"
printf '{"sample":true}\n' > "$releases/index.json"
printf 'sample-signature\n' > "$releases/index.json.sig"
openssl rand -out "$releases/agent-sample.tar.gz" 4096
printf 'hidden\n' > "$releases/.hidden"
chmod -R a+rX "$releases"
kek="$(openssl rand -base64 32)"
support_url="mailto:help@example.test"
(
  umask 077
  cat > "$vars" <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 16)
HUB_OWNER_PASSWORD=$(openssl rand -hex 16)
HUB_APP_PASSWORD=$(openssl rand -hex 16)
HUB_SYSTEM_PASSWORD=$(openssl rand -hex 16)
HUB_KEK=${kek}
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
BETTER_AUTH_URL=${base}
HUB_IMAGE=${image}
WEB_IMAGE=${web_image}
HUB_SENTRY_DSN=${sentry_dsn}
NEXT_PUBLIC_SENTRY_DSN=${sentry_dsn}
HUB_TRUST_PROXY=uniquelocal
# Reaches the hub only through compose.yaml's env list; public-config must show it.
HUB_SUPPORT_URL=${support_url}
# The stored-secret step below adds a workspace provider, a route that exists only with this on.
HUB_WORKSPACE_LLM=on
HUB_DOMAIN=localhost
HUB_TLS=internal
HUB_HTTP_PORT=${http_port}
HUB_HTTPS_PORT=${https_port}
HUB_BACKUP_INTERVAL_SECONDS=3600
HUB_AGENT_RELEASES_DIR=${releases}
EOF
)

# Values come only from the generated file: the caller's environment would override it in compose's
# interpolation (a HUB_KEK_FILE there would even stop the hub), so those names are dropped.
unset_args=()
while IFS= read -r name; do unset_args+=(-u "$name"); done < <(grep -ohE '\$\{[A-Z_][A-Z0-9_]*' compose.yaml compose.proxy.yaml | cut -c3- | sort -u)
compose() { env "${unset_args[@]}" docker compose --project-name "$project" --env-file "$vars" --file compose.yaml --file compose.proxy.yaml "$@"; }

finish() {
  local code=$?
  if [ "${KEEP:-0}" = "1" ]; then
    echo "smoke: stack left running; stop it with:"
    echo "  docker compose --project-name $project --env-file $vars --file compose.yaml --file compose.proxy.yaml down --volumes"
  else
    compose down --volumes --remove-orphans >/dev/null 2>&1 || echo "smoke: could not remove the $project stack" >&2
    rm -rf "$work"
  fi
  exit "$code"
}
trap finish EXIT

fail() {
  echo "smoke: $*" >&2
  compose ps -a >&2 || true
  compose logs --no-color --tail 60 >&2 || true
  exit 1
}

step_started=$SECONDS
step() { echo "smoke: $1 ($((SECONDS - step_started)) s)"; step_started=$SECONDS; }

if [ "${SMOKE_NO_BUILD:-0}" != "1" ]; then
  compose build hub web || fail "image build failed"
  step "built ${image} and ${web_image}"
fi
compose up --detach --wait caddy backup || fail "stack did not become healthy"
step "stack healthy"

# HTTP/2 through the proxy.
status_line="$(curl --http2 --silent --show-error --insecure --head "${base}/healthz" | head -n 1 | awk '{ print $1, $2 }')"
[ "$status_line" = "HTTP/2 200" ] || fail "expected 'HTTP/2 200' from ${base}/healthz, got '${status_line}'"
step "HTTP/2 200 through the proxy"

# The split: the hub answers /healthz, /api and /agent with JSON; every other path is the web app.
hub_health="$(curl --http2 --fail --silent --insecure "${base}/healthz")" || fail "GET /healthz failed"
case "$hub_health" in *'"ok":true'*) ;; *) fail "/healthz did not come from the hub: ${hub_health}" ;; esac
agent_code="$(curl --http2 --silent --insecure --output "$work/agent.json" --write-out '%{http_code}' "${base}/agent/v1/jobs/next")"
grep -q '"error":{"code":' "$work/agent.json" || fail "/agent/v1 answered ${agent_code} without the hub's error body: $(head -c 300 "$work/agent.json")"
# The root opens the app: the front page lives on gomfeed.com, not in a self-hosted install.
root_headers="$(curl --http2 --silent --insecure --output /dev/null --dump-header - "${base}/" | tr -d '\r')" || fail "GET / failed"
printf '%s\n' "$root_headers" | head -n 1 | grep -qE '^HTTP/2 30[78] *$' || fail "/ did not redirect: $(printf '%s\n' "$root_headers" | head -n 1)"
printf '%s\n' "$root_headers" | grep -qix 'location: /app' || fail "/ did not redirect to /app: $(printf '%s\n' "$root_headers" | grep -i '^location:')"
for path in /login /sign-up; do
  curl --http2 --silent --insecure --output "$work/page.html" --dump-header "$work/page.headers" "${base}${path}" \
    || fail "GET ${path} failed"
  grep -qi '^content-type: text/html' "$work/page.headers" || fail "${path} is not an HTML page: $(head -n 1 "$work/page.headers")"
  grep -qi '^x-powered-by: Next.js' "$work/page.headers" || fail "${path} did not come from the web app"
done
icon_code="$(curl --http2 --silent --insecure --output /dev/null --write-out '%{http_code}' "${base}/icon.svg")"
[ "$icon_code" = "200" ] || fail "the web app's /icon.svg answered ${icon_code}"
published_web="$(compose port web 3200 2>/dev/null || true)"
case "$published_web" in "" | ":0") ;; *) fail "the web app publishes port 3200 (${published_web}) next to the proxy" ;; esac
step "routing: /healthz, /api and /agent to the hub, pages to the web app, / to /app"

# Both started with error reporting on.
compose logs --no-color hub >"$work/hub.log" 2>&1 || fail "could not read the hub's log"
grep -q '"errorReporting":"sentry"' "$work/hub.log" || fail "the hub did not turn error reporting on"
compose exec -T web grep -rqF sentry.invalid apps/web/.next/static || fail "the web build does not carry NEXT_PUBLIC_SENTRY_DSN"
step "error reporting on in hub and web"

# Agent releases: files as published, a short cache on the index, no listing, no hidden files.
rel="${base}/agent-releases"
curl --http2 --fail --silent --insecure --dump-header "$work/index.headers" --output "$work/index.json" "${rel}/index.json" \
  || fail "GET ${rel}/index.json failed"
cmp -s "$work/index.json" "$releases/index.json" || fail "index.json differs from the published file"
grep -qi '^cache-control: public, max-age=60' "$work/index.headers" || fail "index.json lacks the short Cache-Control"
curl --http2 --fail --silent --insecure --dump-header "$work/sig.headers" --output /dev/null "${rel}/index.json.sig" \
  || fail "GET ${rel}/index.json.sig failed"
grep -qi '^cache-control: public, max-age=60' "$work/sig.headers" || fail "index.json.sig lacks the short Cache-Control"
curl --http2 --fail --silent --insecure --output "$work/package" "${rel}/agent-sample.tar.gz" || fail "GET of a package failed"
cmp -s "$work/package" "$releases/agent-sample.tar.gz" || fail "the package differs from the published file"
for path in / /.hidden; do
  code="$(curl --http2 --silent --insecure --output /dev/null --write-out '%{http_code}' "${rel}${path}")"
  [ "$code" = "404" ] || fail "${rel}${path} answered ${code}, expected 404"
done
step "agent releases served read-only, index cached briefly, no listing"

# A member with a workspace, as the web app creates them (better-auth checks the Origin).
jar="$work/cookies"
api() {
  local path="$1" body="$2"
  curl --http2 --fail-with-body --silent --show-error --insecure --cookie "$jar" --cookie-jar "$jar" \
    --header "origin: ${base}" --header 'content-type: application/json' --data "$body" "${base}${path}"
}
run_id="$(openssl rand -hex 4)"
signup_body="{\"name\":\"Proxy Smoke\",\"email\":\"proxy-${run_id}@example.test\",\"password\":\"$(openssl rand -hex 12)\"}"

# Open signup: the public config gives the support link, and a new account is signed in at once.
public_config="$(curl --http2 --fail --silent --insecure "${base}/api/public-config")" || fail "GET /api/public-config failed"
# No OAuth client is given, so no social sign-in provider is offered.
expected_config="{\"mail\":false,\"supportUrl\":\"${support_url}\",\"socialProviders\":[]}"
[ "$public_config" = "$expected_config" ] || fail "public config answered '${public_config}', expected '${expected_config}'"
api /api/auth/sign-up/email "$signup_body" >/dev/null || fail "sign-up through the proxy failed"
grep -q 'session_token' "$jar" || fail "sign-up set no session cookie"
step "open signup: no code, signed in at once"
ws="$(api /api/auth/organization/create "{\"name\":\"Proxy ${run_id}\",\"slug\":\"proxy-${run_id}\",\"metadata\":{\"timezone\":\"Asia/Ho_Chi_Minh\"}}" \
  | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).id ?? ""))')"
[ -n "$ws" ] || fail "could not create a workspace"
# One stored secret, so a restore drill has something to decrypt; creating it calls no provider.
api "/api/w/${ws}/llm/providers" '{"kind":"anthropic","name":"Smoke","model":"smoke-model","apiKey":"smoke-not-a-real-key"}' >/dev/null \
  || fail "could not store a provider key"
step "member, workspace ${ws} and one secret"

# A workspace page rendered on the server: the web image reads the hub with the member's cookie, so
# the page holds the workspace and the member's email (without a session it redirects to sign-in).
page_code="$(curl --http2 --silent --insecure --cookie "$jar" --output "$work/leads.html" --write-out '%{http_code}' \
  "${base}/w/${ws}/leads")"
[ "$page_code" = "200" ] || fail "GET /w/${ws}/leads through the web app answered ${page_code}"
grep -qF "Proxy ${run_id}" "$work/leads.html" || fail "the server-rendered leads page lacks the workspace name"
grep -qF "proxy-${run_id}@example.test" "$work/leads.html" || fail "the server-rendered leads page lacks the member read from the hub"
anon="$(curl --http2 --silent --insecure --output /dev/null --write-out '%{http_code} %{redirect_url}' "${base}/w/${ws}/leads")"
case "$anon" in "307 ${base}/login"*) ;; *) fail "the leads page without a session answered '${anon}', expected a redirect to /login" ;; esac
step "server-rendered leads page through the web image: workspace and member from the hub"

# The wizard's suggestion stream, in a workspace and before one: unbuffered and uncompressed like
# /events. With no LLM on this hub the suggestion fails, so each stream carries one error event and ends.
for suggest_path in "/api/w/${ws}/industries/suggest/stream" /api/me/industries/suggest/stream; do
  suggest_headers="$work/suggest.headers"
  curl --http2 --silent --insecure --no-buffer --max-time 30 --cookie "$jar" --header "origin: ${base}" \
    --header 'content-type: application/json' --header 'accept-encoding: gzip, zstd' --dump-header "$suggest_headers" \
    --data '{"description":"A bakery in Saigon that delivers bread to offices"}' --output "$work/suggest.out" \
    "${base}${suggest_path}" || fail "the suggestion stream ${suggest_path} through the proxy failed"
  [ "$(head -n 1 "$suggest_headers" | awk '{ print $1, $2 }')" = "HTTP/2 200" ] \
    || fail "suggestion stream ${suggest_path} is not HTTP/2 200: $(head -n 1 "$suggest_headers") $(head -c 300 "$work/suggest.out")"
  grep -qi '^content-type: text/event-stream' "$suggest_headers" || fail "suggestion stream ${suggest_path} has the wrong content type"
  if grep -qi '^content-encoding:' "$suggest_headers"; then fail "the proxy compressed the suggestion stream ${suggest_path}"; fi
  grep -qE '^data: \{"type":"(done|error)"' "$work/suggest.out" \
    || fail "the suggestion stream ${suggest_path} did not end with done or error: $(head -c 300 "$work/suggest.out")"
done
step "suggestion streams (workspace and account): HTTP/2, uncompressed, ended"

# Only Caddy reaches the hub, and better-auth records the client's address, not Caddy's.
caddy_ip="172.31.254.2"
published="$(compose port hub 3000 2>/dev/null || true)"
case "$published" in "" | ":0") ;; *) fail "the hub publishes port 3000 (${published}) next to the proxy" ;; esac
trust="$(compose exec -T hub printenv HUB_TRUST_PROXY)"
[ "$trust" = "$caddy_ip" ] || fail "the hub trusts '${trust}', expected only Caddy at ${caddy_ip}"
session_ip="$(compose exec -T postgres psql --username=postgres --dbname=hub --tuples-only --no-align \
  --command "select s.ip_address from session s join \"user\" u on u.id = s.user_id where u.email = 'proxy-${run_id}@example.test'")"
[ -n "$session_ip" ] || fail "the session records no client address"
[ "$session_ip" != "$caddy_ip" ] || fail "better-auth recorded Caddy's address as the client's"
# better-auth allows 3 sign-in attempts per 10 s from one address; each forged header is new.
codes=""
for i in 1 2 3 4; do
  codes+="$(curl --http2 --silent --insecure --output /dev/null --write-out '%{http_code}' \
    --header "origin: ${base}" --header 'content-type: application/json' --header "x-forwarded-for: 203.0.113.${i}" \
    --data '{"email":"nobody@example.test","password":"not-the-password"}' "${base}/api/auth/sign-in/email") "
done
[ "$codes" = "401 401 401 429 " ] || fail "sign-in attempts with forged X-Forwarded-For answered ${codes}, expected 401 401 401 429"
step "hub reachable only through Caddy; client address ${session_ip} seen by better-auth, forged headers ignored"

# The event stream: headers first, then the time until the first ping.
headers="$work/events.headers"
set +o pipefail
started=$SECONDS
ping_after="$(
  { curl --http2 --silent --insecure --no-buffer --max-time $((ping_deadline + 1)) --cookie "$jar" \
      --header 'accept-encoding: gzip, zstd' --dump-header "$headers" "${base}/api/w/${ws}/events" || true; } \
    | while IFS= read -r line; do
        if [ "${line%$'\r'}" = "event: ping" ]; then
          echo $((SECONDS - started))
          break
        fi
      done
)"
set -o pipefail
[ "$(head -n 1 "$headers" | awk '{ print $1, $2 }')" = "HTTP/2 200" ] || fail "event stream is not HTTP/2 200: $(head -n 1 "$headers")"
grep -qi '^content-type: text/event-stream' "$headers" || fail "event stream has the wrong content type"
if grep -qi '^content-encoding:' "$headers"; then fail "the proxy compressed the event stream"; fi
[ -n "$ping_after" ] || fail "no ping on the event stream within $((ping_deadline + 1)) s"
[ "$ping_after" -le "$ping_deadline" ] || fail "first ping took ${ping_after} s (limit ${ping_deadline} s)"
step "event stream: HTTP/2, uncompressed, first ping after ${ping_after} s"

# A dump taken now holds the workspace and its secret; the backup service's own run proved health.
compose exec -T backup sh -c 'umask 077 && node apps/hub/dist/cli.js backup' >/dev/null || fail "on-demand backup failed"
dump="$(compose exec -T backup cat /backups/last-success | sed -n 's/.*"file":"\([^"]*\)".*/\1/p')"
[ -n "$dump" ] || fail "last-success names no dump"
mode="$(compose exec -T backup stat -c %a "/backups/${dump}")"
[ "$mode" = "600" ] || fail "dump ${dump} has mode ${mode}, expected 600"
compose cp "backup:/backups/${dump}" "$work/${dump}" >/dev/null || fail "could not copy ${dump} out"
if grep -a -F -q "$kek" "$work/${dump}"; then fail "the dump contains the KEK"; fi
step "backup ${dump}: mode 600, no KEK inside"

if [ -n "${SMOKE_DUMP_TO:-}" ]; then
  (umask 077 && cp "$work/${dump}" "$SMOKE_DUMP_TO" && printf '%s\n' "$kek" > "${SMOKE_DUMP_TO}.kek")
  echo "smoke: dump copied to ${SMOKE_DUMP_TO}, its KEK to ${SMOKE_DUMP_TO}.kek"
fi
echo "smoke: ok (${base})"
