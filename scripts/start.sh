#!/usr/bin/env bash
# Builds DeskLoft from source and runs the hub with the built web UI.
# Works with the bash 3.2 that macOS ships.
set -euo pipefail

MIN_NODE_MAJOR=20
DEFAULT_PORT=4517
MAX_PORT=65535

case "${BASH_SOURCE[0]}" in
  */*) script_dir="${BASH_SOURCE[0]%/*}" ;;
  *) script_dir="." ;;
esac
root="$(cd "$script_dir/.." && pwd)"
manifest="$root/Cargo.toml"

usage() {
  printf '%s\n' \
    "Usage: scripts/start.sh [hub options]" \
    "" \
    "Builds the web UI and the release binary, then runs the DeskLoft hub." \
    "Options are passed to 'deskloft hub', for example --demo or --port 4600." \
    "--static-dir is set by this script."
}

fail() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

# Prints the value of an option in the hub arguments, or the default.
# Usage: hub_option <option> <default> [hub arguments]
hub_option() {
  local option="$1" value="$2"
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      "$option="*) value="${1#"$option="}" ;;
      "$option") value="${2:-}" ;;
    esac
    shift
  done
  printf '%s' "$value"
}

# Asks before it changes anything, and only if the Claude Code hooks need it.
offer_hooks() {
  local arg token
  for arg in "$@"; do
    case "$arg" in
      --demo | --no-watch) return 0 ;;
    esac
  done
  token="$(hub_option --token "${DESKLOFT_TOKEN:-}" "$@")"
  # The token goes through the environment, because other users can see arguments.
  DESKLOFT_TOKEN="$token" cargo run --quiet --release --manifest-path "$manifest" -- \
    install-hooks --ask --port "$port" ||
    echo "The Claude Code hooks were not installed. The hub starts without them." >&2
}

check_tools() {
  local missing="" version major
  command -v cargo >/dev/null 2>&1 ||
    missing="$missing"$'\n'"  - cargo (Rust stable): https://rustup.rs"
  if command -v node >/dev/null 2>&1; then
    version="$(node --version)"
    major="${version#v}"
    major="${major%%.*}"
    [ "$major" -ge "$MIN_NODE_MAJOR" ] ||
      missing="$missing"$'\n'"  - Node.js $MIN_NODE_MAJOR+ (found $version): https://nodejs.org"
  else
    missing="$missing"$'\n'"  - Node.js $MIN_NODE_MAJOR+: https://nodejs.org"
  fi
  command -v pnpm >/dev/null 2>&1 ||
    missing="$missing"$'\n'"  - pnpm: https://pnpm.io/installation"
  [ -z "$missing" ] || fail "missing prerequisites:$missing"
}

# Connects to the port, because ss and lsof are not on every system.
check_port() {
  if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then
    fail "port $1 is already in use, maybe by another DeskLoft hub.
Stop that process, or choose another port: scripts/start.sh --port <PORT>"
  fi
}

for arg in "$@"; do
  case "$arg" in
    -h | --help)
      usage
      exit 0
      ;;
  esac
done

port="$(hub_option --port "$DEFAULT_PORT" "$@")"
# The comparison also fails for text and for numbers that are too large for bash.
if ! { [ "$port" -ge 1 ] && [ "$port" -le "$MAX_PORT" ]; } 2>/dev/null; then
  fail "--port needs a number from 1 to $MAX_PORT, for example --port 4600"
fi
check_tools
check_port "$port"

echo "Building the web UI..."
pnpm --dir "$root/web" install --frozen-lockfile
pnpm --dir "$root/web" build

echo "Building the deskloft binary..."
cargo build --release --manifest-path "$manifest"

offer_hooks "$@"

# The build can take minutes, so the port may have been taken meanwhile.
check_port "$port"

echo
echo "DeskLoft: http://127.0.0.1:$port (Ctrl+C stops it)"
echo

# `cargo run` finds the binary also when a custom target directory is set.
exec cargo run --quiet --release --manifest-path "$manifest" -- \
  hub --static-dir "$root/web/dist" "$@"
