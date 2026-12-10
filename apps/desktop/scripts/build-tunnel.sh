#!/usr/bin/env bash
# Builds the gomfeed-tunnel sidecar (apps/tunnel) into src-tauri/binaries/, where Tauri's
# bundle.externalBin expects it: gomfeed-tunnel-<target triple>[.exe]. tauri-build checks for the
# file at compile time, so run this before any cargo build, clippy or test of the desktop app.
#
#   build-tunnel.sh [--universal] [--version X.Y.Z]
#
# Without --universal it builds for this computer's Rust host triple. --universal (macOS) builds
# arm64 and x86_64 and joins them with lipo; all three files are kept, because a universal Tauri
# build compiles each architecture on its own before bundling the joined one.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
src="$(cd "$here/../../tunnel" && pwd)"
out="$here/../src-tauri/binaries"

universal=0
version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --universal) universal=1 ;;
    --version) version="${2:?--version needs a value}"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$version" ]; then
  version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../package.json")"
fi

command -v go >/dev/null || { echo "gomfeed-tunnel needs Go: https://go.dev/dl/ (or: brew install go)" >&2; exit 1; }
want="$(sed -n 's/^go \([0-9.]*\)$/\1/p' "$src/go.mod")"
have="$(go env GOVERSION | sed 's/^go//')"
# Go refuses an older toolchain than go.mod asks for, unless it may download one; say why first.
if [ "$(printf '%s\n%s\n' "$want" "$have" | sort -V | head -n1)" != "$want" ]; then
  echo "gomfeed-tunnel needs Go $want or later; found $have" >&2
  exit 1
fi

mkdir -p "$out"

build() { # build GOOS GOARCH OUTPUT
  echo "building gomfeed-tunnel $version for $1/$2"
  (cd "$src" && CGO_ENABLED=0 GOOS="$1" GOARCH="$2" GOFLAGS=-mod=readonly \
    go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$3" .)
}

if [ "$universal" = 1 ]; then
  build darwin arm64 "$out/gomfeed-tunnel-aarch64-apple-darwin"
  build darwin amd64 "$out/gomfeed-tunnel-x86_64-apple-darwin"
  lipo -create -output "$out/gomfeed-tunnel-universal-apple-darwin" \
    "$out/gomfeed-tunnel-aarch64-apple-darwin" "$out/gomfeed-tunnel-x86_64-apple-darwin"
  exit 0
fi

triple="$(rustc -vV | sed -n 's/^host: //p')"
case "$triple" in
  aarch64-apple-darwin) goos=darwin goarch=arm64 ext="" ;;
  x86_64-apple-darwin) goos=darwin goarch=amd64 ext="" ;;
  x86_64-pc-windows-msvc) goos=windows goarch=amd64 ext=".exe" ;;
  aarch64-pc-windows-msvc) goos=windows goarch=arm64 ext=".exe" ;;
  x86_64-unknown-linux-gnu) goos=linux goarch=amd64 ext="" ;;
  aarch64-unknown-linux-gnu) goos=linux goarch=arm64 ext="" ;;
  *) echo "no Go target for $triple" >&2; exit 1 ;;
esac
build "$goos" "$goarch" "$out/gomfeed-tunnel-$triple$ext"
