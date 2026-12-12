#!/usr/bin/env bash
# Builds a gomfeed release on one Mac, for when the release workflow cannot run (no hosted runner, Actions
# down). It does what .github/workflows/release-agent.yml does in release mode, from a clean export of one
# git ref, and writes the same outputs. It publishes nothing: it ends by printing the publish commands.
#
#   packaging/agent/build-release-local.sh --out <dir> [options]
#
#   --out <dir>            where to build; must be absent or empty
#   --ref <ref>            the commit to build (default HEAD); its tracked files only, never the working tree
#   --release-url <url>    https base URL agents update from (default $AGENT_RELEASE_BASE_URL)
#   --no-release-url       build without one: agents from this build update only through a new installer
#   --default-url <url>    the address `gomfeed login` uses without --url (default $GOMFEED_DEFAULT_URL)
#   --key <file>           ed25519 manifest signing key, PEM (default ~/.config/gomfeed/release/manifest-signing.pem)
#   --p12 <file>           Developer ID Application certificate; its password in $MACOS_APP_CERT_PASSWORD.
#                          Without it the macOS binaries get a throwaway self-signed certificate, as in CI.
#   --skip-tests           skip the agent and launcher tests
#
# Needs: macOS, git, node and pnpm, rustup with the aarch64-apple-darwin, x86_64-apple-darwin and
# x86_64-pc-windows-msvc targets, and cargo-xwin (`cargo install --locked cargo-xwin`), which builds the
# Windows launcher and downloads the MSVC CRT and Windows SDK libraries on first use (it accepts their
# license through XWIN_ACCEPT_LICENSE). The darwin-x64 smoke test runs under Rosetta when it is installed.
#
# Output in <dir>:
#   release/    index.json, index.json.sig and <version>/agent-<version>-<platform>.tar.gz: the self-update
#               files, the input of packaging/agent/publish-release.sh (the release-source artifact in CI)
#   dist/       the install archives and their SHA256SUMS.txt (the dist artifact)
#   downloads/  the files of the GitHub Release, with a SHA256SUMS.txt that lists them all
# A local build has no build provenance attestation: `gh attestation verify` fails for its files.
set -euo pipefail

die() { echo "build-release-local: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }
usage() { sed -n '2,28p' "${BASH_SOURCE[0]}" >&2; exit 2; }

out='' ref=HEAD key="$HOME/.config/gomfeed/release/manifest-signing.pem" p12='' skip_tests=0
release_url="${AGENT_RELEASE_BASE_URL:-}" no_release_url=0 default_url="${GOMFEED_DEFAULT_URL:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out="${2:?}"; shift 2 ;;
    --ref) ref="${2:?}"; shift 2 ;;
    --release-url) release_url="${2:?}"; shift 2 ;;
    --no-release-url) no_release_url=1; shift ;;
    --default-url) default_url="${2:?}"; shift 2 ;;
    --key) key="${2:?}"; shift 2 ;;
    --p12) p12="${2:?}"; shift 2 ;;
    --skip-tests) skip_tests=1; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done

[ "$(uname -s)" = Darwin ] || die "runs on macOS only: the macOS binaries are signed with codesign"
[ -n "$out" ] || usage
if [ -e "$out" ] && [ -n "$(ls -A "$out")" ]; then die "$out is not empty"; fi
[ -f "$key" ] || die "no manifest signing key at $key (pass --key)"
if [ -n "$p12" ]; then
  [ -f "$p12" ] || die "no certificate at $p12"
  [ -n "${MACOS_APP_CERT_PASSWORD:-}" ] || die "--p12 needs its password in MACOS_APP_CERT_PASSWORD"
fi
if [ "$no_release_url" = 1 ]; then
  release_url=''
elif [ -z "$release_url" ]; then
  die "no release URL: pass --release-url (or set AGENT_RELEASE_BASE_URL), or --no-release-url to build without self-update"
else
  [[ "$release_url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] \
    || die "the release URL must be an https URL without query or fragment"
  case "$release_url" in */) ;; *) release_url="$release_url/" ;; esac
fi

# cargo from rustup's default toolchain when it is not on PATH.
if ! command -v cargo >/dev/null; then PATH="$(dirname "$(rustup which cargo)"):$PATH"; fi
PATH="$HOME/.cargo/bin:$PATH"
for tool in git node pnpm cargo rustup cargo-xwin codesign; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done
installed_targets="$(rustup target list --installed)"
for target in aarch64-apple-darwin x86_64-apple-darwin x86_64-pc-windows-msvc; do
  grep -qx "$target" <<<"$installed_targets" || die "missing rust target $target: rustup target add $target"
done

repo="$(git rev-parse --show-toplevel)"
commit="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
src="$out/src"
work="$out/work"
mkdir -p "$src" "$work"

step "source: $commit"
git -C "$repo" archive "$commit" | tar -x -C "$src"
cd "$src"
version="$(node -p 'require("./apps/agent/package.json").version')"
[[ "$version" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.-]{1,32})?$ ]] \
  || die "apps/agent/package.json has an invalid version '$version'"
tag="v$version"
keys_file="$src/apps/agent/release/manifest-public-keys.txt"
pinned="$(sed 's/#.*//' "$keys_file" 2>/dev/null | tr -d ' \t\r' | grep -cE '^[0-9a-f]{64}$' || true)"
[ "$pinned" -gt 0 ] || die "$keys_file pins no public key"
echo "agent $version, release URL '${release_url:-none}', tag $tag"

pnpm install --frozen-lockfile --filter 'agent...'

if [ "$skip_tests" = 0 ]; then
  step "tests"
  pnpm --filter agent test
  cargo fmt --manifest-path apps/agent-launcher/Cargo.toml --check
  cargo clippy --manifest-path apps/agent-launcher/Cargo.toml --locked --all-targets --features test-support -- -D warnings
  cargo test --manifest-path apps/agent-launcher/Cargo.toml --locked --features test-support
fi

step "bundle agent.mjs, the command host, the browser commands and the license texts"
url_args=()
if [ -n "$release_url" ]; then url_args=(--release-url "$release_url"); fi
if [ -n "$default_url" ]; then url_args+=(--default-url "$default_url"); fi
# An empty variable would stand in for a missing --release-url, so the build sees only the flags.
AGENT_RELEASE_BASE_URL='' GOMFEED_DEFAULT_URL='' node apps/agent/scripts/package-version.ts js \
  --out "$work/agent-js" --keys "$keys_file" "${url_args[@]+"${url_args[@]}"}"

platforms=(darwin-arm64 darwin-x64 win32-x64)
target_of() {
  case "$1" in
    darwin-arm64) echo aarch64-apple-darwin ;;
    darwin-x64) echo x86_64-apple-darwin ;;
    win32-x64) echo x86_64-pc-windows-msvc ;;
  esac
}
for p in "${platforms[@]}"; do
  step "$p: version tree and launcher"
  target="$(target_of "$p")"
  exe=''
  build=(cargo build)
  if [ "$p" = win32-x64 ]; then
    exe=.exe
    build=(cargo xwin build)
  fi
  node apps/agent/scripts/package-version.ts platform --js "$work/agent-js" --platform "$p" \
    --node-version-file packaging/agent/node-version.txt --out "$work/$p/tree/$version"
  XWIN_ACCEPT_LICENSE=1 AGENT_LAUNCHER_KEYS_FILE="$keys_file" "${build[@]}" \
    --manifest-path apps/agent-launcher/Cargo.toml --release --locked --target "$target"
  built="apps/agent-launcher/target/$target/release"
  # The test-support feature swaps the pinned keys; it must never reach a release build.
  [ ! -e "$built/fake-node$exe" ] || die "fake-node was built: the test-support feature is enabled in a release build"
  mkdir -p "$work/$p/bin"
  cp "$built/launcher$exe" "$built/gomfeed$exe" "$work/$p/bin/"
done

step "codesign the macOS binaries"
keychain="$work/signing.keychain-db"
cleanup() { packaging/agent/macos/signing.sh delete-keychain --keychain "$keychain" || true; }
trap cleanup EXIT
KEYCHAIN_PASSWORD="$(openssl rand -hex 24)"
export KEYCHAIN_PASSWORD
timestamp=()
if [ -n "$p12" ]; then
  cert="$p12"
  timestamp=(--timestamp)
else
  echo "no --p12: signing with a self-signed certificate. Installs by curl and irm run; an archive downloaded in a browser is stopped by Gatekeeper."
  cert="$work/app-cert.p12"
  MACOS_APP_CERT_PASSWORD="$(openssl rand -hex 24)"
  export MACOS_APP_CERT_PASSWORD
  packaging/agent/macos/signing.sh self-signed --out "$cert" --password-env MACOS_APP_CERT_PASSWORD
fi
identity="$(packaging/agent/macos/signing.sh keychain --keychain "$keychain" \
  --password-env KEYCHAIN_PASSWORD --p12 "$cert" --p12-password-env MACOS_APP_CERT_PASSWORD)"
if [ -z "$p12" ]; then rm -f "$cert"; fi
for p in darwin-arm64 darwin-x64; do
  packaging/agent/macos/signing.sh codesign --keychain "$keychain" --identity "$identity" \
    --entitlements packaging/agent/macos/node-entitlements.plist \
    ${timestamp[@]+"${timestamp[@]}"} "$work/$p/tree/$version" "$work/$p/bin"
done
cleanup
trap - EXIT

step "sign the manifests, verify against the pinned keys, archive and index"
release="$out/release"
mkdir -p "$release/$version"
# The key lives only in the environment of this subshell and is never written elsewhere.
(
  AGENT_MANIFEST_SIGNING_KEY="$(cat "$key")"
  export AGENT_MANIFEST_SIGNING_KEY
  for p in "${platforms[@]}"; do
    tree="$work/$p/tree/$version"
    # Signing changed the macOS `node`, so their manifests are written again from the signed files.
    case "$p" in
      darwin-*) node apps/agent/scripts/release-manifest.ts create --dir "$tree" --version "$version" --platform "$p" ;;
    esac
    node apps/agent/scripts/release-manifest.ts sign --key-env AGENT_MANIFEST_SIGNING_KEY \
      --in "$tree/manifest.json" --out "$tree/manifest.sig"
    # A key that does not match the pinned one fails here, before anything is packaged.
    node apps/agent/scripts/release-manifest.ts verify --dir "$tree" --version "$version" --platform "$p" --keys "$keys_file"
    node apps/agent/scripts/release-manifest.ts archive --dir "$tree" --out "$release/$version/agent-$version-$p.tar.gz"
  done
  node apps/agent/scripts/release-manifest.ts index --dir "$release" --version "$version" --out "$release/index.json"
  node apps/agent/scripts/release-manifest.ts sign --key-env AGENT_MANIFEST_SIGNING_KEY \
    --in "$release/index.json" --out "$release/index.json.sig"
)
node apps/agent/scripts/release-manifest.ts verify --in "$release/index.json" --keys "$keys_file"

step "install archives and SHA256SUMS.txt"
dist="$out/dist"
mkdir -p "$dist"
for p in "${platforms[@]}"; do
  unpacked="$work/$p/package"
  mkdir -p "$unpacked"
  tar -xzf "$release/$version/agent-$version-$p.tar.gz" -C "$unpacked"
  node apps/agent/scripts/user-archive.ts build --version "$version" --platform "$p" \
    --tree "$unpacked" --bin "$work/$p/bin" --out "$dist"
done
node apps/agent/scripts/user-archive.ts sums --dir "$dist"

# Unpacks an archive into a scratch folder as install.sh does, then checks that it runs, verifies, and
# refuses a modified file. `$1` runs the binaries (empty, or `arch -x86_64`).
smoke() {
  local p="$1" s="$work/smoke-$1" ok
  shift
  mkdir -p "$s/install" "$s/bin"
  tar -xzf "$dist/gomfeed-$version-$p.tar.gz" -C "$s/install"
  ln -s "$s/install/gomfeed" "$s/bin/gomfeed"
  ok="$(GOMFEED_AGENT_HOME="$s/home" "$@" "$s/bin/gomfeed" --version)"
  [[ "$ok" == *"$version"* ]] || die "$p: gomfeed --version printed '$ok'"
  "$@" "$s/install/launcher" verify
  # doctor exits non-zero for any warning (no login yet); only its install line matters here.
  ok="$(GOMFEED_AGENT_HOME="$s/home" "$@" "$s/bin/gomfeed" doctor || true)"
  grep -q "^OK   install: version $version" <<<"$ok" || die "$p: gomfeed doctor did not report the install"
  printf '\n// modified after install\n' >> "$s/install/versions/$version/agent.mjs"
  if "$@" "$s/install/launcher" verify 2>/dev/null; then die "$p: launcher verify accepted a modified agent.mjs"; fi
  if GOMFEED_AGENT_HOME="$s/home" "$@" "$s/bin/gomfeed" --version >/dev/null 2>&1; then
    die "$p: gomfeed started from a modified install"
  fi
  echo "$p: smoke test passed"
}
step "smoke tests"
(cd "$dist" && shasum -a 256 -c SHA256SUMS.txt)
smoke darwin-arm64
if arch -x86_64 /usr/bin/true 2>/dev/null; then smoke darwin-x64 arch -x86_64; else echo "darwin-x64: no Rosetta, smoke test skipped"; fi
echo "win32-x64: smoke test skipped, it needs Windows"

step "GitHub Release files"
downloads="$out/downloads"
mkdir -p "$downloads"
cp "$dist"/gomfeed-* "$release/index.json" "$release/index.json.sig" "$release/$version/agent-$version-"*.tar.gz "$downloads/"
(cd "$downloads" && shasum -a 256 -- * > SHA256SUMS.txt)
rm -rf "$src" "$work"

cat <<EOF

Built gomfeed $version from $commit in $out. Nothing is published yet. In order:

1. GitHub Release (the install archives install.sh and install.ps1 download), from a clone of this
   repository:
     git tag $tag $commit && git push origin $tag     # if the tag does not exist yet
     gh release create $tag --verify-tag --title "gomfeed $version" \\
       --notes "gomfeed $version. Install with install.sh or install.ps1. Check a download with SHA256SUMS.txt." \\
       "$downloads"/*
   A tag push also starts the release workflow; cancel that run so it does not race this release.
2. Self-update files, to the release URL agents update from (https://gomfeed.com/en/docs/self-host/agent-updates#bucket):
     packaging/agent/publish-release.sh --dry-run "$release"
     packaging/agent/publish-release.sh "$release"
EOF
