#!/usr/bin/env bash
# Checks the desktop app's server updates against real releases made from one built payload tree:
#   N        the tree as built
#   N+1      the tree with a newer VERSION and a migration that adds a table
#   broken   the tree with a newer VERSION still and a migration that fails
# then runs the app's --update-check stages: `full` (update, failed update rolled back, restore from
# a folder whose name has accents) and `cut` (the app ends while N+1 migrates) followed by `recover`.
#
# usage: check-desktop-update.sh --app <gomfeed-desktop> --tree <payload tree> --platform <darwin-arm64|win32-x64|...> --work <empty folder>
# The tree is left as it was. The work folder holds the releases, a throwaway key and the data folders.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
tool="$here/server-release.ts"
manifest="$repo/apps/agent/scripts/release-manifest.ts"
app="" tree="" platform="" work=""
while [ $# -gt 0 ]; do
  case "$1" in
    --app) app="$2"; shift 2 ;;
    --tree) tree="$2"; shift 2 ;;
    --platform) platform="$2"; shift 2 ;;
    --work) work="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$app" ] && [ -n "$tree" ] && [ -n "$platform" ] && [ -n "$work" ] || {
  sed -n '9p' "$0" >&2
  exit 2
}
[ -f "$tree/VERSION" ] || { echo "$tree is not a payload tree (no VERSION)" >&2; exit 2; }
mkdir -p "$work"
[ -z "$(ls -A "$work")" ] || { echo "$work is not empty" >&2; exit 2; }

custom="$tree/hub/drizzle/custom"
version="$(head -1 "$tree/VERSION")"
# A patch release after `version`, `step` patches later.
bump() { node -e 'const [a, b, c] = process.argv[1].split("-")[0].split(".").map(Number); console.log(`${a}.${b}.${c + Number(process.argv[2])}`)' "$version" "$1"; }
next="$(bump 1)"
broken="$(bump 2)"
restore_tree() {
  rm -f "$custom/update-check-table.sql" "$custom/update-check-broken.sql"
  printf '%s\n' "$version" >"$tree/VERSION"
}
trap restore_tree EXIT

node "$manifest" keygen --out "$work/key.pem" >"$work/pub.txt"
# A signed release folder, flat as a GitHub release is, of the tree as it is now.
release() {
  local v="$1" dir="$work/rel-$1"
  printf '%s\n' "$v" >"$tree/VERSION"
  mkdir -p "$dir/$v"
  node "$tool" archive --dir "$tree" --out "$dir/$v/server-$v-$platform.tar.zst"
  node "$tool" index --dir "$dir" --version "$v" --out "$dir/index.json"
  KEY="$(cat "$work/key.pem")" node "$manifest" sign --key-env KEY --in "$dir/index.json" --out "$dir/index.json.sig"
  mv "$dir/$v/"*.tar.zst "$dir/"
  rmdir "$dir/$v"
}
release "$version"
printf 'CREATE TABLE IF NOT EXISTS update_check_migration (id int PRIMARY KEY);\n' >"$custom/update-check-table.sql"
release "$next"
printf 'SELECT 1 / 0;\n' >"$custom/update-check-broken.sql"
release "$broken"
restore_tree
ls -l "$work"/rel-*

echo "== update to $next, a failed update to $broken, a restore"
"$app" --update-check full "$work/rel-$version" "$work/rel-$next" "$work/rel-$broken" \
  --keys "$work/pub.txt" --data "$work/data-full"

echo "== the app ends while $next migrates"
status=0
"$app" --update-check cut "$work/rel-$version" "$work/rel-$next" --keys "$work/pub.txt" --data "$work/data-cut" || status=$?
[ "$status" -eq 9 ] || { echo "the cut ended with $status, not 9" >&2; exit 1; }
echo "== the next start puts $version back"
"$app" --update-check recover "$work/rel-$version" --keys "$work/pub.txt" --data "$work/data-cut"
echo "desktop update check passed"
