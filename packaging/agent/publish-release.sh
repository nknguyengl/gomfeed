#!/usr/bin/env bash
# Publishes one agent release to the release source agents update from: an S3-compatible bucket (or any
# other rclone remote) served at the https release URL built into the agents. Run it from a checkout of
# this repository once the GitHub Release is published, with the release's self-update files:
#   1. checks the release source with `release-manifest.ts verify --release`: index.json.sig verifies
#      against the pinned keys, and <version>/ holds exactly the archives index.json lists, hashes matching;
#   2. uploads <version>/ to RELEASE_DEST/<version>/ with `rclone copy --immutable`, cached for a year:
#      a version folder never changes once published, and a different file under a published name is
#      refused instead of replaced;
#   3. uploads index.json.sig, then index.json, cached for 60 seconds. Until index.json lands, agents see
#      the new signature with the old index, fail the check and simply try again later;
#   4. reads index.json and one archive back through RELEASE_BASE_URL.
# It never deletes anything: old versions stay downloadable, so an agent that missed one can still update.
# With --archives-only it stops after step 2 and reads one archive back: for an older release whose
# archives never reached the bucket, without putting its older index in place of the current one.
#
# Usage: publish-release.sh [--dry-run] [--archives-only] [--env-file FILE] [--keys FILE] <release-source>
#   <release-source>  the `release-source` artifact of the release workflow, unpacked:
#                     index.json, index.json.sig and <version>/agent-<version>-<platform>.tar.gz
#   --env-file FILE   configuration kept outside the repository; variables are listed below. Variables
#                     already in the environment are used too, and the file overrides them
#   --dry-run         verifies, then prints the uploads instead of doing them; rclone and the bucket
#                     credentials need not exist
#   --archives-only   uploads only <version>/ and leaves index.json and index.json.sig as they are
#   --keys FILE       verify against these public keys instead of apps/agent/release/manifest-public-keys.txt;
#                     only with --dry-run (e.g. to rehearse with a test run's key), never for a real upload
#
# Configuration:
#   RELEASE_DEST      rclone remote and bucket, e.g. releases:my-agent-releases (required)
#   RELEASE_BASE_URL  public https URL of that bucket, the release URL baked into release builds (required)
#   rclone's own variables describe the remote, e.g. for the remote `releases` on an S3-compatible store:
#     RCLONE_CONFIG_RELEASES_TYPE=s3  RCLONE_CONFIG_RELEASES_PROVIDER=<provider>
#     RCLONE_CONFIG_RELEASES_ACCESS_KEY_ID=...  RCLONE_CONFIG_RELEASES_SECRET_ACCESS_KEY=...
#     RCLONE_CONFIG_RELEASES_ENDPOINT=https://<s3 endpoint>
#   or RCLONE_CONFIG, a configuration file holding a [releases] section.
set -euo pipefail

usage="usage: $0 [--dry-run] [--archives-only] [--env-file FILE] [--keys FILE] <release-source>"
log() { printf 'publish: %s\n' "$*" >&2; }
fail() { log "$*"; exit 1; }
bad_usage() { log "$*"; log "$usage"; exit 2; }

dry_run=0
archives_only=0
env_file=''
keys=''
source_dir=''
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --archives-only) archives_only=1 ;;
    --env-file)
      [ $# -ge 2 ] || bad_usage "--env-file needs a file"
      env_file="$2"
      shift
      ;;
    --keys)
      [ $# -ge 2 ] || bad_usage "--keys needs a file"
      keys="$2"
      shift
      ;;
    -*) bad_usage "unknown option: $1" ;;
    *)
      [ -z "$source_dir" ] || bad_usage "only one release source"
      source_dir="$1"
      ;;
  esac
  shift
done
[ -n "$source_dir" ] || bad_usage "no release source given"
[ -z "$keys" ] || [ "$dry_run" = 1 ] || bad_usage "--keys is only for --dry-run: a real upload verifies against the pinned keys"

if [ -n "$env_file" ]; then
  [ -r "$env_file" ] || fail "cannot read ${env_file}"
  set -a
  # shellcheck source=/dev/null
  . "$env_file"
  set +a
fi

dest="${RELEASE_DEST:-}"
base_url="${RELEASE_BASE_URL:-}"
[ -n "$dest" ] || fail "RELEASE_DEST is not set: the rclone remote and bucket to upload to"
[ -n "$base_url" ] || fail "RELEASE_BASE_URL is not set: the https URL agents update from"
[[ "$dest" =~ ^[A-Za-z0-9_-]+:[A-Za-z0-9._/-]+$ ]] || fail "RELEASE_DEST must be remote:bucket[/path]"
[[ "$base_url" =~ ^https://[^[:space:]/]+(/[^[:space:]]*)?$ ]] || fail "RELEASE_BASE_URL must be an https URL"
dest="${dest%/}"
base_url="${base_url%/}/"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v node >/dev/null || fail "node is not installed"
command -v curl >/dev/null || fail "curl is not installed"
if [ "$dry_run" = 0 ]; then
  command -v rclone >/dev/null || fail "rclone is not installed"
  remote="${dest%%:*}"
  rclone listremotes | grep -qx "${remote}:" \
    || fail "rclone has no remote '${remote}': set RCLONE_CONFIG_$(printf '%s' "$remote" | tr '[:lower:]-' '[:upper:]_')_* or RCLONE_CONFIG"
fi

[ -d "$source_dir" ] || fail "${source_dir} is not a folder"
source_dir="$(cd "$source_dir" && pwd)"

# 1. Nothing is uploaded unless the whole release checks out.
verify=(node "${repo}/apps/agent/scripts/release-manifest.ts" verify --release "$source_dir")
[ -z "$keys" ] || verify+=(--keys "$keys")
"${verify[@]}" >&2 || fail "${source_dir} does not verify; nothing was uploaded"
version="$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "${source_dir}/index.json")"
# Same pattern as AgentVersion in packages/contracts/src/agent-protocol.ts.
[[ "$version" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.-]{1,32})?$ ]] || fail "index.json has an invalid version '${version}'"

archives=()
while IFS= read -r -d '' file; do archives+=("$(basename "$file")"); done \
  < <(find "${source_dir}/${version}" -mindepth 1 -maxdepth 1 -type f -print0 | sort -z)
[ "${#archives[@]}" -gt 0 ] || fail "${source_dir}/${version} holds no archive"
if [ "$archives_only" = 1 ]; then
  log "release ${version}: ${#archives[@]} archives to ${dest}/${version}/ only; index.json and index.json.sig stay as they are"
else
  log "release ${version}: ${#archives[@]} archives to ${dest}/${version}/, then index.json.sig and index.json"
fi

immutable='Cache-Control: public, max-age=31536000, immutable'
short='Cache-Control: public, max-age=60'

# Prints the command in a dry run, runs it otherwise.
run() {
  if [ "$dry_run" = 1 ]; then
    printf 'dry run: would run:'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  "$@"
}

# 2. The version folder first, so index.json never names an archive that is not there yet.
#    --s3-no-check-bucket lets a token without bucket rights upload.
run rclone copy --immutable --checksum --s3-no-check-bucket --retries 3 \
  --header-upload "$immutable" --header-upload 'Content-Type: application/gzip' \
  "${source_dir}/${version}" "${dest}/${version}" || fail "upload of ${version}/ failed; index.json was not touched"

# 3. The signature, then the index it signs (not with --archives-only).
first="${version}/${archives[0]}"
if [ "$archives_only" = 0 ]; then
  run rclone copyto --checksum --s3-no-check-bucket --retries 3 \
    --header-upload "$short" --header-upload 'Content-Type: application/octet-stream' \
    "${source_dir}/index.json.sig" "${dest}/index.json.sig" || fail "upload of index.json.sig failed"
  run rclone copyto --checksum --s3-no-check-bucket --retries 3 \
    --header-upload "$short" --header-upload 'Content-Type: application/json' \
    "${source_dir}/index.json" "${dest}/index.json" || fail "upload of index.json failed; agents will refuse the new signature until it is uploaded"
fi

# 4. Read back through the public URL.
if [ "$dry_run" = 1 ]; then
  if [ "$archives_only" = 1 ]; then
    log "dry run: would check ${base_url}${first}"
  else
    log "dry run: would check ${base_url}index.json and ${base_url}${first}"
  fi
  log "dry run: nothing was uploaded"
  exit 0
fi
size="$(curl --fail --silent --show-error --head --location --max-time 30 "${base_url}${first}" \
  | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n }')" \
  || fail "${base_url}${first} cannot be read"
[ "$size" = "$(wc -c <"${source_dir}/${first}" | tr -d ' ')" ] || fail "${base_url}${first} has ${size:-no} bytes, not the uploaded size"
if [ "$archives_only" = 1 ]; then
  log "uploaded the archives of ${version}: ${base_url}${first}; index.json was not touched"
  exit 0
fi
if curl --fail --silent --show-error --max-time 30 "${base_url}index.json" | cmp -s - "${source_dir}/index.json"; then
  log "published ${version}: ${base_url}index.json"
else
  log "uploaded ${version}, but ${base_url}index.json still serves another index; the cache holds it for up to 60 s, check again then"
fi
