#!/bin/sh
# Installs or upgrades gomfeed for the current user on macOS, without sudo:
#
#   curl -fsSL https://gomfeed.example.com/install.sh | sh
#   curl -fsSL https://gomfeed.example.com/install.sh | sh -s -- --uninstall
#
# (gomfeed.example.com stands for your hub: its web serves this script.)
#
# It downloads the release archive and SHA256SUMS.txt, checks the archive's SHA-256, unpacks it into
# ~/Library/Application Support/gomfeed-agent/app and links `gomfeed` into ~/.local/bin. A running
# background agent finishes its job first and is started again afterwards. The data directory (login,
# profiles, logs) is never touched, not even by --uninstall.
#
# Environment:
#   GOMFEED_VERSION        the version to install (default: the latest release)
#   GOMFEED_DOWNLOAD_URL   where the releases are (default: https://releases.gomfeed.com);
#                          archives are read from <url>/download/v<version>/ and <url>/latest/download/
#   GOMFEED_BIN_DIR        where to link `gomfeed` (default: ~/.local/bin)
#   DO_NOT_TRACK=1         send no anonymous install count (GOMFEED_NO_TELEMETRY=1 too); only the copy
#                          gomfeed.com serves sends one, on a new install and on --uninstall
#
# Everything runs from `main` on the last line, so a download cut short runs nothing.
set -eu

DEFAULT_DOWNLOAD_URL='https://releases.gomfeed.com'
DOCS_URL='https://gomfeed.com/en/docs/developers/agent#run-from-source'
PATH_MARKER='# Added by Gomfeed installer'
# gomfeed.com's build puts its PostHog project key here; every other copy keeps the placeholder and
# never sends a count. https://gomfeed.com/en/docs/command-line#install-statistics says what is sent.
POSTHOG_KEY='__GOMFEED_POSTHOG_KEY__'
STATS_URL='https://eu.i.posthog.com/i/v0/e/'

say() { printf 'gomfeed: %s\n' "$*"; }
die() {
  printf 'gomfeed: %s\n' "$*" >&2
  # A failure after the background agent was stopped for the swap starts it again, on whichever
  # version is in place.
  if [ "${restart_daemon:-0}" = 1 ]; then
    restart_daemon=0
    "$app/gomfeed" daemon start || printf 'gomfeed: %s\n' "could not start the background agent: run \`gomfeed daemon start\`" >&2
  fi
  exit 1
}

# curl, with https only, redirects included (plain http only to this machine, for local testing).
fetch() {
  proto='=https'
  case $1 in
    https://*) ;;
    http://*)
      host=${1#http://}
      host=${host%%/*}
      case $host in
        127.0.0.1 | localhost) ;;
        127.0.0.1:* | localhost:*) case ${host#*:} in '' | *[!0-9]*) die "refusing to download over a non-https URL: $1" ;; esac ;;
        *) die "refusing to download over a non-https URL: $1" ;;
      esac
      proto='=http,https'
      ;;
    *) die "refusing to download over a non-https URL: $1" ;;
  esac
  curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 2 -o "$2" "$1" || die "could not download $1"
}

detect_platform() {
  os=$(uname -s)
  case $os in
    Darwin) ;;
    *) die "there is no gomfeed package for $os yet; see $DOCS_URL to run the agent from source" ;;
  esac
  arch=$(uname -m)
  # A shell under Rosetta reports x86_64 on Apple silicon; install the native build anyway.
  if [ "$arch" = x86_64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  case $arch in
    arm64 | aarch64) platform=darwin-arm64 ;;
    x86_64) platform=darwin-x64 ;;
    *) die "unsupported processor $arch" ;;
  esac
}

valid_version() {
  case $1 in *'
'*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.-]{1,32})?$'
}

# The hex SHA-256 the sums file lists for a file name, or nothing.
listed_sha() {
  awk -v name="$2" '($2 == name || $2 == "*" name) && length($1) == 64 { print $1; exit }' "$1"
}

# A random id for the install statistics, lower case.
new_id() {
  id=$(uuidgen 2>/dev/null || od -An -N16 -tx1 /dev/urandom | tr -d ' \n' |
    sed 's/^\(.\{8\}\)\(.\{4\}\)\(.\{4\}\)\(.\{4\}\)/\1-\2-\3-\4-/')
  printf '%s\n' "$id" | tr 'A-F' 'a-f'
}

# Sends one anonymous count, cli_installed or cli_uninstalled, with the version given, unless this copy
# has no key or the user opted out. The id lives in the data folder, which the script never deletes, so
# a removal is counted against its install; one with no id (installed before the counts, or opted out)
# is not counted. It gives up after 5 seconds and never fails the script.
report() {
  case $POSTHOG_KEY in '' | __*) return 0 ;; esac
  for opt_out in "${DO_NOT_TRACK:-}" "${GOMFEED_NO_TELEMETRY:-}"; do
    case $opt_out in '' | 0 | false) ;; *) return 0 ;; esac
  done
  id_file="$data_dir/install-id"
  id=
  # Checked first: the shell itself says so when a redirect's file is missing, past any 2>/dev/null.
  if [ -f "$id_file" ]; then id=$(tr -d '[:space:]' <"$id_file" 2>/dev/null || true); fi
  if ! printf '%s\n' "$id" | grep -Eq '^[0-9a-f-]{36}$'; then
    [ "$1" = cli_installed ] || return 0
    id=$(new_id)
    printf '%s\n' "$id" >"$id_file" 2>/dev/null || return 0
  fi
  case $arch in arm64 | aarch64) cpu=aarch64 ;; *) cpu=x86_64 ;; esac
  # shellcheck disable=SC2016 # the $ keys are PostHog's, not shell variables
  json=$(printf '{"api_key":"%s","event":"%s","distinct_id":"%s","timestamp":"%s","properties":{"version":"%s","os":"macos","arch":"%s","$process_person_profile":false,"$geoip_disable":true}}' \
    "$POSTHOG_KEY" "$1" "$id" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$2" "$cpu")
  if curl -fsS -m 5 -o /dev/null -H 'Content-Type: application/json' --data-binary "$json" "$STATS_URL" >/dev/null 2>&1; then
    say "sent an anonymous install count (set DO_NOT_TRACK=1 to skip it)"
  fi
  return 0
}

# What `gomfeed daemon status` says about the background service, for an installed copy:
# "none" (no service set up in this account), "running" or "stopped".
daemon_state() {
  [ -x "$app/gomfeed" ] || {
    echo none
    return
  }
  status=$("$app/gomfeed" daemon status 2>/dev/null || true)
  if printf '%s\n' "$status" | grep -Eq '^autostart +(on|off)'; then
    if printf '%s\n' "$status" | grep -Eq '^daemon +running'; then echo running; else echo stopped; fi
  else
    echo none
  fi
}

# The shell startup files to change: those of zsh and bash that exist, or ~/.zshrc (the macOS default
# shell) when none does. Never creates ~/.bash_profile: bash would then stop reading ~/.profile.
rc_files() {
  zrc="${ZDOTDIR:-$HOME}/.zshrc"
  found=0
  for rc in "$zrc" "$HOME/.bash_profile" "$HOME/.profile"; do
    if [ -f "$rc" ]; then
      printf '%s\n' "$rc"
      found=1
    fi
  done
  [ "$found" = 1 ] || printf '%s\n' "$zrc"
}

# Adds the bin dir to PATH in the shell startup files that lack it, marked so --uninstall can remove it.
# A file it cannot write (one managed by nix home-manager, say) is skipped with a note, never fatal.
add_to_path() {
  case ":$PATH:" in *":$bin_dir:"*) return ;; esac
  # shellcheck disable=SC2016 # $PATH is written as is, for the shell to expand at startup
  line=$(printf 'export PATH="%s:$PATH"' "$bin_dir")
  rc_files | while IFS= read -r rc; do
    if [ -f "$rc" ] && grep -Fxq "$line" "$rc"; then continue; fi
    if printf '\n%s\n%s\n' "$PATH_MARKER" "$line" 2>/dev/null >>"$rc"; then
      say "added $bin_dir to PATH in $rc"
    else
      say "could not write $rc: add $bin_dir to your PATH yourself"
    fi
  done
  path_note=1
}

# Removes each marker line and the PATH line under it, when that line is the one this script wrote.
remove_from_path() {
  for rc in "${ZDOTDIR:-$HOME}/.zshrc" "$HOME/.bash_profile" "$HOME/.profile"; do
    if [ ! -f "$rc" ] || ! grep -Fq "$PATH_MARKER" "$rc"; then continue; fi
    tmp="$rc.gomfeed-tmp"
    awk -v marker="$PATH_MARKER" '
      held { held = 0; if ($0 ~ /^export PATH=".*:\$PATH"$/) next; print marker }
      $0 == marker { held = 1; next }
      { print }
      END { if (held) print marker }
    ' "$rc" >"$tmp"
    cat "$tmp" >"$rc"
    rm -f "$tmp"
    say "removed the PATH line from $rc"
  done
}

# Fails unless the link is missing or already the one this script made; creates the bin dir.
check_link() {
  link="$bin_dir/gomfeed"
  mkdir -p "$bin_dir" || die "could not create $bin_dir"
  if [ -e "$link" ] || [ -L "$link" ]; then
    [ -L "$link" ] && [ "$(readlink "$link")" = "$app/gomfeed" ] && return
    die "$link exists and is not the link this script made; remove it, or set GOMFEED_BIN_DIR"
  fi
}

link_gomfeed() {
  check_link
  [ -L "$link" ] || ln -s "$app/gomfeed" "$link"
}

do_uninstall() {
  removed=''
  [ -f "$app/current" ] && removed=$(tr -d '[:space:]' <"$app/current")
  valid_version "$removed" || removed=''
  if [ "$(daemon_state)" != none ]; then "$app/gomfeed" daemon remove || say "could not remove the background service"; fi
  link="$bin_dir/gomfeed"
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$app/gomfeed" ]; then rm -f "$link"; fi
  rm -rf "$app" "$app.new" "$app.old"
  remove_from_path
  say "uninstalled. Your login, profiles and logs are still in $data_dir; delete that folder to remove them too."
  [ -z "$removed" ] || report cli_uninstalled "$removed" || true
}

do_install() {
  base=${GOMFEED_DOWNLOAD_URL:-$DEFAULT_DOWNLOAD_URL}
  base=${base%/}
  tmp_dir=$(mktemp -d)
  trap 'rm -rf "$tmp_dir"' EXIT INT TERM HUP

  version=${GOMFEED_VERSION:-}
  if [ -n "$version" ]; then
    valid_version "$version" || die "GOMFEED_VERSION is not a version: $version"
    release="$base/download/v$version"
  else
    release="$base/latest/download"
  fi
  fetch "$release/SHA256SUMS.txt" "$tmp_dir/SHA256SUMS.txt"
  if [ -z "$version" ]; then
    version=$(sed -n "s/^[0-9a-f]\{64\} [ *]gomfeed-\(.*\)-$platform\.tar\.gz\$/\1/p" "$tmp_dir/SHA256SUMS.txt" | head -n 1)
    valid_version "$version" || die "the latest release has no archive for $platform"
  fi

  current=''
  [ -f "$app/current" ] && current=$(tr -d '[:space:]' <"$app/current")
  if [ "$current" = "$version" ] && [ -x "$app/gomfeed" ]; then
    link_gomfeed
    add_to_path
    say "gomfeed $version is already installed"
    return
  fi

  file="gomfeed-$version-$platform.tar.gz"
  want=$(listed_sha "$tmp_dir/SHA256SUMS.txt" "$file")
  [ -n "$want" ] || die "SHA256SUMS.txt does not list $file"
  say "downloading gomfeed $version for $platform"
  fetch "$release/$file" "$tmp_dir/$file"
  got=$(shasum -a 256 "$tmp_dir/$file" | awk '{ print $1 }')
  [ "$got" = "$want" ] || die "$file does not match SHA256SUMS.txt (got $got); nothing was installed"

  # Only relative paths inside the archive, and the files the launcher needs.
  tar -tzf "$tmp_dir/$file" >"$tmp_dir/list" || die "$file is not a readable archive"
  if grep -Eq '^/|(^|/)\.\.(/|$)' "$tmp_dir/list"; then die "$file has paths outside its folder"; fi
  mkdir -p "$data_dir"
  rm -rf "$app.new"
  mkdir "$app.new"
  tar -xzf "$tmp_dir/$file" -C "$app.new"
  for need in launcher gomfeed current "versions/$version/manifest.sig"; do
    [ -e "$app.new/$need" ] || {
      rm -rf "$app.new"
      die "$file has no $need"
    }
  done

  # Everything that can fail without touching the running agent happens before it is stopped.
  check_link
  rm -rf "$app.old" || die "could not delete $app.old; nothing was changed"

  state=$(daemon_state)
  if [ "$state" = running ]; then
    say "stopping the background agent (it finishes its current job first)"
    "$app/gomfeed" daemon stop || die "could not stop the background agent; nothing was changed"
    restart_daemon=1
  fi
  if [ -e "$app" ]; then mv "$app" "$app.old" || die "could not move $app aside; nothing was changed"; fi
  if ! mv "$app.new" "$app"; then
    [ -e "$app.old" ] && mv "$app.old" "$app"
    die "could not move the new version into $app"
  fi
  rm -rf "$app.old" || say "could not delete $app.old yet; the next install removes it"
  link_gomfeed
  add_to_path
  if [ "${restart_daemon:-0}" = 1 ]; then
    restart_daemon=0
    "$app/gomfeed" daemon start || say "could not start the background agent: run \`gomfeed daemon start\`"
  fi

  "$app/gomfeed" --version >/dev/null || die "the installed gomfeed does not run"
  if [ -n "$current" ]; then say "upgraded gomfeed $current -> $version"; else say "installed gomfeed $version in $app"; fi
  if [ "${path_note:-0}" = 1 ]; then say "open a new terminal (or run: export PATH=\"$bin_dir:\$PATH\") to use \`gomfeed\`"; fi
  [ -n "$current" ] || say "next: gomfeed setup"
  [ -n "$current" ] || report cli_installed "$version" || true
}

main() {
  action=do_install
  for arg in "$@"; do
    case $arg in
      --uninstall) action=do_uninstall ;;
      -h | --help)
        sed -n '2,20p' "$0" 2>/dev/null || true
        return
        ;;
      *) die "unknown option $arg (expected --uninstall)" ;;
    esac
  done
  [ -n "${HOME:-}" ] || die "HOME is not set"
  detect_platform
  data_dir="$HOME/Library/Application Support/gomfeed-agent"
  app="$data_dir/app"
  bin_dir=${GOMFEED_BIN_DIR:-$HOME/.local/bin}
  bin_dir=${bin_dir%/}
  "$action"
}

main "$@"
