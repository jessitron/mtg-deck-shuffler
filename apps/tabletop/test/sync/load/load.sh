#!/bin/bash
# What the Tabletop's sync server can carry: builds it, starts it alone, and drives it with
# simulated players over real sockets. Prints a line per phase and sends spans to Honeycomb.
#   with-be test/sync/load/load.sh       LOAD_TABLES=1,10,80 LOAD_PHASE_MS=20000 to change the load
set -e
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
trap 'kill $LOAD_SERVER_PID 2>/dev/null; wait $LOAD_SERVER_PID 2>/dev/null; echo "server log: $SERVER_LOG"' EXIT
for _ in {1..40}; do curl -s "$LOAD_SERVER_URL/health" > /dev/null && break; sleep 0.25; done

npx vitest run --config test/sync/load/vitest.config.ts
