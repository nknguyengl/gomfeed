#!/usr/bin/env bash
# Writes THIRD_PARTY_NOTICES: the licence of every module linked into the gomfeed-tunnel files the
# desktop app ships (macOS arm64 and x86_64, Windows x86_64), plus Go's own. The module list comes
# from `go version -m` of freshly built binaries, so Windows-only modules are counted too.
#
#   notices.sh          rewrite THIRD_PARTY_NOTICES
#   notices.sh --check  exit 1 when THIRD_PARTY_NOTICES is out of date (CI)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
out=THIRD_PARTY_NOTICES
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for target in darwin/arm64 darwin/amd64 windows/amd64; do
  CGO_ENABLED=0 GOOS="${target%/*}" GOARCH="${target#*/}" GOFLAGS=-mod=readonly \
    go build -trimpath -o "$work/bin" .
  # "dep" lines name each module; a "=>" line under one names its replacement.
  go version -m "$work/bin" | awk '$1 == "dep" || $1 == "=>" { print $2 "@" $3 }' >> "$work/mods"
done
LC_ALL=C sort -u "$work/mods" -o "$work/mods"
GOFLAGS=-mod=readonly go mod download $(cat "$work/mods")

licence_files() { # licence-like files of a module, nested ones included, sorted
  (cd "$1" && find . -type f \( -iname 'LICENSE*' -o -iname 'LICENCE*' -o -iname 'COPYING*' -o -iname 'NOTICE*' \) \
    -not -name '*.go' -not -name '*.tmpl' -not -path '*/testdata/*' | sed 's|^\./||' | LC_ALL=C sort)
}

section() { # section TITLE FILE
  printf '\n================================================================================\n%s\n\n' "$1"
  # LF only: some licence files use CRLF, and git stores this file with LF (.gitattributes), so CR
  # bytes would make the check differ between this machine's copy and a fresh checkout.
  tr -d '\r' < "$2"
  # Keep sections apart even when a licence file has no final newline.
  [ -z "$(tail -c1 "$2")" ] || printf '\n'
}

goroot="$(go env GOROOT)"
golicence="$goroot/LICENSE"
# Homebrew keeps Go's licence one level above GOROOT.
[ -f "$golicence" ] || golicence="$goroot/../LICENSE"

{
  echo "gomfeed-tunnel, part of Gomfeed, is built with Go and the modules below."
  echo "Each section names a module at the version linked in and one of its licence files."
  section "Go standard library and runtime (https://go.dev)" "$golicence"
  while IFS=' ' read -r path dir; do
    [ -n "$dir" ] || { echo "module $path is not in the module cache" >&2; exit 1; }
    files="$(licence_files "$dir")"
    [ -n "$files" ] || { echo "no licence file in module $path" >&2; exit 1; }
    version="$(basename "$dir" | sed 's/.*@//')"
    while IFS= read -r f; do
      section "$path $version: $f" "$dir/$f"
    done <<< "$files"
  done < <(GOFLAGS=-mod=readonly go list -m -f '{{.Path}} {{.Dir}}' $(cat "$work/mods"))
} > "$work/notices"

if [ "${1:-}" = "--check" ]; then
  if ! diff -q "$out" "$work/notices" >/dev/null; then
    echo "$out is out of date; run apps/tunnel/notices.sh and commit the result" >&2
    diff "$out" "$work/notices" | head -20 >&2
    exit 1
  fi
  echo "$out lists every module in the shipped binaries"
  exit 0
fi
mv "$work/notices" "$out"
echo "wrote $out ($(wc -l < "$out" | tr -d ' ') lines, $(wc -l < "$work/mods" | tr -d ' ') modules)"
