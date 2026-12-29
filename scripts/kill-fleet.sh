#!/bin/bash
# Stop a running fleet: whatever listens on the fleet's ports, plus the whole
# ./run process tree it belongs to. ./run calls this so that it restarts.
#
# Usage: scripts/kill-fleet.sh [port...]
#
# With no ports: the default ones, and also any ./run under this checkout that
# holds no port (stuck mid-build, say).
#
# Exits 1, leaving it alone, if a port is held by something that isn't a ship.

set -u
cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd -P)"

SWEEP=0
if [ $# -eq 0 ]; then
  SWEEP=1
  set -- 3344 5180 4600
fi

listeners() { lsof -nP -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null; }
command_of() { ps -o command= -p "$1" 2>/dev/null; }
cwd_of() { lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; }

# The outermost ./run above a process (the fleet's, when a ship runs under it).
outermost_run() {
  local pid=$1 found=
  while [ -n "$pid" ] && [ "$pid" -gt 1 ]; do
    [[ "$(command_of "$pid")" =~ bash\ [^\ ]*/run$ ]] && found=$pid
    pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
  done
  echo "$found"
}

tree() {
  local child
  echo "$1"
  for child in $(pgrep -P "$1" 2>/dev/null); do tree "$child"; done
}

ROOTS=
for port in "$@"; do
  for pid in $(listeners "$port"); do
    root=$(outermost_run "$pid")
    if [ -z "$root" ]; then
      case "$(cwd_of "$pid")" in
        */services/spine|*/apps/tabletop|*/apps/shuffler) root=$pid ;;
        *)
          echo "❌ port $port is held by something that isn't the fleet: pid $pid ($(command_of "$pid" | head -c 80))" >&2
          exit 1
          ;;
      esac
    fi
    ROOTS="$ROOTS $root"
  done
done

if [ "$SWEEP" = "1" ]; then
  for pid in $(pgrep -f 'bash [^ ]*/run$'); do
    case "$(cwd_of "$pid")" in
      "$REPO_ROOT"|"$REPO_ROOT"/services/spine|"$REPO_ROOT"/apps/tabletop|"$REPO_ROOT"/apps/shuffler)
        ROOTS="$ROOTS $(outermost_run "$pid")" ;;
    esac
  done
fi

ROOTS=$(printf '%s\n' $ROOTS | sort -un)
[ -n "$ROOTS" ] || exit 0

# List every process before signalling: once a parent dies, its children can't
# be found through it.
PIDS=
for root in $ROOTS; do
  echo "🔪 stopping the running fleet: pid $root in $(cwd_of "$root")"
  PIDS="$PIDS $(tree "$root")"
done

alive() {
  local pid
  for pid in $PIDS; do
    if kill -0 "$pid" 2>/dev/null; then echo "$pid"; fi
  done
}

# Roots first, so the fleet's ./run shuts its ships down itself.
kill $ROOTS 2>/dev/null
sleep 0.5
kill $(alive) 2>/dev/null

for _ in $(seq 1 20); do
  [ -z "$(alive)" ] && exit 0
  sleep 0.5
done

echo "🔪 still up after 10s, SIGKILL:" $(alive)
kill -9 $(alive) 2>/dev/null
sleep 0.5
[ -z "$(alive)" ]
