#!/bin/bash
# What the Tabletop's sync server can carry: builds it, starts it alone, and drives it with
# simulated players over real sockets. Prints a line per phase and sends spans to Honeycomb.
#   with-be test/sync/load/load.sh                            tldraw, at /t/
#   LOAD_SYNC=shared-tabletop with-be test/sync/load/load.sh  the shared tabletop, at /tt/
# LOAD_TABLES=1,10,80 LOAD_PHASE_MS=20000 change the load.
set -e
export LOAD_SYNC="${LOAD_SYNC:-tldraw}"
case "$LOAD_SYNC" in tldraw | shared-tabletop) ;; *) echo "LOAD_SYNC is tldraw or shared-tabletop, not $LOAD_SYNC"; exit 1 ;; esac
cd "$(dirname "$0")/../../.."

free_port() { node -e 'const s=require("net").createServer().listen(0,()=>{console.log(s.address().port);s.close()})'; }

[ -n "$LOAD_SKIP_BUILD" ] || npm run build
source .env
export LOAD_SPINE_PORT="$(free_port)"
SERVER_PORT="$(free_port)"
export SPINE_URL="http://localhost:$LOAD_SPINE_PORT"
export LOAD_SERVER_URL="http://localhost:$SERVER_PORT"
export LOAD_GIT_SHA="$(git rev-parse --short HEAD)"

SERVER_LOG="$(mktemp)"
PORT="$SERVER_PORT" ENABLE_TEST_SEED_ROUTE=true node --import ./dist/server/tracing.js dist/server/server.js > "$SERVER_LOG" 2>&1 &
export LOAD_SERVER_PID=$!
stop_server() {
  kill "$LOAD_SERVER_PID" 2>/dev/null || true
  wait "$LOAD_SERVER_PID" 2>/dev/null || true
  echo "events the server took down with it:"
  grep "events the Spine hasn't heard" "$SERVER_LOG" || echo "  none"
  echo "server log: $SERVER_LOG"
}
trap stop_server EXIT
for _ in {1..40}; do curl -s "$LOAD_SERVER_URL/health" > /dev/null && break; sleep 0.25; done

npx vitest run --config test/sync/load/vitest.config.ts
