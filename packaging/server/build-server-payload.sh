#!/usr/bin/env bash
# Builds the desktop app's server payload for the machine it runs on: Node, the hub with its production
# dependencies, the web standalone server and a trimmed Postgres, in one folder the app unpacks and runs.
#
#   build-server-payload.sh --out <dir> [--ref <git ref>]
#
# <dir>/tree is the payload, unsigned. Its layout is what the app relies on:
#   VERSION                 the server version (apps/hub/package.json), one line
#   node/node[.exe]         Node (packaging/agent/node-version.txt) and its LICENSE
#   hub/                    package.json, dist/ (main.js, cli.js), drizzle/, node_modules/
#   web/                    the Next standalone server: web/apps/web/server.js, with .next/static and public/
#   postgres/               bin/, lib/, share/: postgres, initdb, pg_ctl, pg_dump, pg_restore, psql, pg_isready,
#                           extensions plpgsql, pg_trgm and unaccent (packaging/server/postgres-version.txt)
# The web build sends /api and /agent to the hub at 127.0.0.1:<packaging/server/hub-port.txt>, so the app
# runs the hub on that port. The tree holds only folders and regular files, every path printable ASCII.
#
# Native addons are installed for the host, so each target builds on its own OS: darwin-arm64 on an Apple
# silicon Mac, darwin-x64 on an Intel Mac, win32-x64 on Windows in Git Bash. Needs git, Node 26, pnpm,
# curl and tar. Then, on macOS, sign every Mach-O (packaging/agent/macos/signing.sh codesign), archive
# with server-release.ts archive and check the result with smoke-server-payload.sh.
set -euo pipefail

die() {
  echo "build-server-payload: $*" >&2
  exit 1
}
step() { echo "== $*"; }

out='' ref=HEAD
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "usage: build-server-payload.sh --out <dir> [--ref <git ref>]"
  case "$1" in
    --out) out="$2" ;;
    --ref) ref="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$out" ] || die "--out is required"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RELEASE_TOOL="$REPO/packaging/server/server-release.ts"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 triple=aarch64-apple-darwin exe='' ;;
  Darwin-x86_64) platform=darwin-x64 triple=x86_64-apple-darwin exe='' ;;
  MINGW64_NT*-x86_64 | MSYS_NT*-x86_64) platform=win32-x64 triple=x86_64-pc-windows-msvc exe=.exe ;;
  *) die "unsupported host $(uname -s)-$(uname -m)" ;;
esac
for tool in git node pnpm curl tar; do command -v "$tool" >/dev/null || die "$tool is not on PATH"; done
[ "$(node -p 'process.versions.node.split(".")[0]')" = 26 ] || die "Node 26 is required, found $(node --version)"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

hub_port="$(tr -d '[:space:]' < "$REPO/packaging/server/hub-port.txt")"
[[ "$hub_port" =~ ^[0-9]+$ ]] || die "hub-port.txt holds no port"
pg_version="$(awk '$1 == "version" { print $2 }' "$REPO/packaging/server/postgres-version.txt")"
pg_archive="postgresql-$pg_version-$triple.tar.gz"
pg_sha256="$(awk -v f="$pg_archive" '$1 == "sha256" && $2 == f { print $3 }' "$REPO/packaging/server/postgres-version.txt")"
[[ "$pg_sha256" =~ ^[0-9a-f]{64}$ ]] || die "postgres-version.txt pins no sha256 for $pg_archive"

mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$out/work"
tree="$out/tree"
rm -rf "$work" "$tree"
mkdir -p "$work/src" "$tree"

commit="$(git -C "$REPO" rev-parse --verify "$ref^{commit}")"
step "source $commit for $platform"
git -C "$REPO" archive --format=tar "$commit" | tar -x -C "$work/src"
version="$(node -p 'require(process.argv[1]).version' "$work/src/apps/hub/package.json")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "apps/hub/package.json has no plain version"
src="$work/src"

step "hub production dependencies"
# A hoisted layout has real folders where pnpm's default layout has links, and the payload holds no links.
(cd "$src" && pnpm --filter hub deploy --prod --frozen-lockfile \
  --config.inject-workspace-packages=true --config.node-linker=hoisted "$work/hub-deploy" >"$work/hub-deploy.log" 2>&1) ||
  { tail -40 "$work/hub-deploy.log"; die "pnpm deploy failed"; }

step "build hub and web"
(cd "$src" && pnpm install --frozen-lockfile --config.node-linker=hoisted --filter 'hub...' --filter 'web...' >"$work/install.log" 2>&1) ||
  { tail -40 "$work/install.log"; die "pnpm install failed"; }
(cd "$src" && pnpm --filter hub build >"$work/hub-build.log" 2>&1) || { tail -40 "$work/hub-build.log"; die "hub build failed"; }
(cd "$src" && HUB_URL="http://127.0.0.1:$hub_port" NEXT_TELEMETRY_DISABLED=1 pnpm --filter web build >"$work/web-build.log" 2>&1) ||
  { tail -40 "$work/web-build.log"; die "web build failed"; }
# The contracts package is TypeScript; Node does not strip types under node_modules, so it ships compiled
# with the hub's own swc settings. swc runs from the package so --strip-leading-paths drops only `src/`.
(cd "$src/packages/contracts" && pnpm exec swc src -d "$work/contracts" --strip-leading-paths \
  --config-file ../../apps/hub/.swcrc >"$work/contracts-build.log" 2>&1) ||
  { tail -40 "$work/contracts-build.log"; die "contracts build failed"; }

step "assemble hub"
mkdir -p "$tree/hub"
cp "$work/hub-deploy/package.json" "$tree/hub/package.json"
mv "$work/hub-deploy/node_modules" "$tree/hub/node_modules"
cp -R "$src/apps/hub/dist" "$tree/hub/dist"
cp -R "$src/apps/hub/drizzle" "$tree/hub/drizzle"
contracts="$tree/hub/node_modules/@gomfeed/contracts"
[ -d "$contracts" ] || die "pnpm deploy installed no @gomfeed/contracts"
rm -rf "$contracts"
mkdir -p "$contracts"
cp -R "$work/contracts" "$contracts/src"
# shellcheck disable=SC2016 # JavaScript
node -e '
  const fs = require("node:fs");
  const [from, to] = process.argv.slice(1);
  const p = JSON.parse(fs.readFileSync(from, "utf8"));
  const exports = Object.fromEntries(Object.entries(p.exports).map(([k, v]) => [k, v.replace(/\.ts$/, ".js")]));
  const out = { name: p.name, version: p.version, private: true, license: p.license, type: p.type, exports, dependencies: p.dependencies };
  fs.writeFileSync(to, JSON.stringify(out, null, 2) + "\n");
  for (const file of Object.values(exports)) {
    if (!fs.existsSync(require("node:path").join(to, "..", file))) throw new Error(`contracts export ${file} was not built`);
  }
' "$src/packages/contracts/package.json" "$contracts/package.json"
cp "$src/LICENSE" "$tree/hub/LICENSE"
node "$RELEASE_TOOL" prune-deps --app "$tree/hub" >"$work/prune.log"
tail -1 "$work/prune.log"
find "$tree/hub" -type d -name .bin -prune -exec rm -rf {} +
for gone in next react vitest playwright; do
  [ ! -e "$tree/hub/node_modules/$gone" ] || die "$gone is still in the hub's dependencies"
done

step "assemble web"
# -L copies what a link points to, so the standalone tree holds only real files.
cp -RL "$src/apps/web/.next/standalone" "$tree/web"
[ -f "$tree/web/apps/web/server.js" ] || die "the web build has no standalone server.js"
cp -R "$src/apps/web/.next/static" "$tree/web/apps/web/.next/static"
cp -R "$src/apps/web/public" "$tree/web/apps/web/public"

step "node"
node "$RELEASE_TOOL" node --platform "$platform" --out "$tree/node"

step "postgres $pg_version"
curl -fsSL --retry 3 -o "$work/$pg_archive" \
  "https://github.com/theseus-rs/postgresql-binaries/releases/download/$pg_version/$pg_archive"
[ "$(sha256 "$work/$pg_archive")" = "$pg_sha256" ] || die "$pg_archive does not match its pinned sha256"
mkdir -p "$work/postgres"
tar -xzf "$work/$pg_archive" -C "$work/postgres" --strip-components 1
pg="$tree/postgres"
mkdir -p "$pg/bin" "$pg/lib" "$pg/share/extension"
for bin in postgres initdb pg_ctl pg_dump pg_restore psql pg_isready; do
  cp "$work/postgres/bin/$bin$exe" "$pg/bin/"
done
# Everything in share/ but documentation and the extensions the hub does not create.
(cd "$work/postgres/share" && for f in *; do
  case "$f" in doc | man | extension) ;; *) cp -R "$f" "$pg/share/" ;; esac
done)
cp "$work/postgres/share/extension"/{plpgsql,pg_trgm,unaccent}[.-]* "$pg/share/extension/"
for f in "$work/postgres"/{LICENSE,COPYRIGHT}*; do [ -f "$f" ] && cp "$f" "$pg/"; done
# Server modules: the extensions above, text search, encoding conversions and replication support.
modules='plpgsql pg_trgm unaccent dict_snowball pgoutput libpqwalreceiver'
if [ "$platform" = win32-x64 ]; then
  for m in $modules; do cp "$work/postgres/lib/$m.dll" "$pg/lib/"; done
  cp "$work/postgres"/lib/{utf8_and_,euc_}*.dll "$pg/lib/" 2>/dev/null || true
  # The binaries load their DLLs from bin/. postgres.exe also needs the Visual C++ runtime, which the
  # archive does not carry and a fresh Windows may not have.
  cp "$work/postgres"/bin/*.dll "$pg/bin/"
  for dll in vcruntime140.dll vcruntime140_1.dll msvcp140.dll; do
    [ -e "$pg/bin/$dll" ] || cp "$SYSTEMROOT/System32/$dll" "$pg/bin/" || die "$dll is not in System32"
  done
else
  for m in $modules; do cp "$work/postgres/lib/$m.dylib" "$pg/lib/"; done
  cp "$work/postgres"/lib/{utf8_and_,euc_}*.dylib "$pg/lib/" 2>/dev/null || true
  # Shared libraries: only those the kept binaries and modules load, followed through @loader_path and @rpath.
  queue="$(ls "$pg"/bin/* "$pg"/lib/*.dylib)"
  seen=' '
  while [ -n "$queue" ]; do
    next=''
    for f in $queue; do
      case "$seen" in *" $f "*) continue ;; esac
      seen="$seen$f "
      for dep in $(otool -L "$f" | awk 'NR > 1 && /@loader_path|@rpath/ { print $1 }'); do
        name="${dep##*/}"
        if [ ! -e "$pg/lib/$name" ]; then
          [ -e "$work/postgres/lib/$name" ] || die "$f needs $name, which the Postgres archive lacks"
          cp "$work/postgres/lib/$name" "$pg/lib/"
        fi
        next="$next $pg/lib/$name"
      done
    done
    queue="$next"
  done
fi

step "check the tree"
printf '%s\n' "$version" >"$tree/VERSION"
links="$(find "$tree" -type l | head -5)"
[ -z "$links" ] || die "links in the payload: $links"
nonascii="$(cd "$tree" && find . | LC_ALL=C grep '[^ -~]' | head -5 || true)"
[ -z "$nonascii" ] || die "non-ASCII paths in the payload: $nonascii"
envs="$(find "$tree" -type f \( -name '.env' -o -name '.env.*' \) ! -name '.env.example' | head -5)"
[ -z "$envs" ] || die "env files in the payload: $envs"
longest="$(cd "$tree" && find . -type f | awk '{ print length($0) - 2 }' | sort -n | tail -1)"
# The app unpacks to a short folder (C:\ProgramData\GomFeed\server\<version>\, about 40 characters) and
# Windows paths stop at 260 characters unless long paths are turned on.
[ "$longest" -le 200 ] || die "a payload path is $longest characters long; Windows allows 260 with the install folder"
for f in "node/node$exe" hub/dist/main.js hub/dist/cli.js hub/dist/platform/db/roles.sql web/apps/web/server.js "postgres/bin/postgres$exe"; do
  [ -f "$tree/$f" ] || die "$f is missing"
done
rm -rf "$work"
size="$(du -sk "$tree" | awk '{ printf "%d MB", $1 / 1024 }')"
echo "$tree: server $version for $platform ($commit), $size unpacked, longest path $longest characters"
