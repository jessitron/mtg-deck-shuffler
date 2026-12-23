#!/bin/bash
# Post-deploy check: does the deployed Shuffler render its pages?
#
# The rollout proves only that /health answers, and /health renders no template. On
# 22 Dec 2026 an image whose templates the app couldn't read rolled out green while the
# home page returned 500.
#
# Usage: scripts/check-shuffler-pages.sh [baseUrl]
# Retries each page, because the load balancer can return 502/503 while it switches pods.
# Exits 0 if every page answers 200, 1 after naming those that don't.
set -uo pipefail

BASE_URL="${1:-https://mtg.jessitron.honeydemo.io}"
BASE_URL="${BASE_URL%/}"
TRIES="${CHECK_TRIES:-12}"
PAUSE_SECONDS="${CHECK_PAUSE_SECONDS:-5}"

# Every page and tab reachable without a game or a prep. Between them they read each
# top-level template but prepare.ejs, the precon decks, the database (/history), and the
# shared palette.
PAGES=(
    /
    /docs
    /about
    /design
    /choose-any-deck
    /deck-selection-tabs/precon
    /deck-selection-tabs/archidekt
    /history
    /fleet/tokens.css
)

check_page() {
    local page="$1" status try
    for ((try = 1; try <= TRIES; try++)); do
        # curl prints 000 when it gets no answer.
        status=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE_URL$page")
        if [ "$status" = 200 ]; then
            echo "   ✓ $page"
            return 0
        fi
        if ((try < TRIES)); then sleep "$PAUSE_SECONDS"; fi
    done
    echo "   ❌ $page returned $status, after $TRIES tries"
    return 1
}

echo "Checking $BASE_URL"
pids=()
for page in "${PAGES[@]}"; do
    check_page "$page" &
    pids+=($!)
done

failures=0
for pid in "${pids[@]}"; do
    wait "$pid" || failures=$((failures + 1))
done

if ((failures > 0)); then
    echo "❌ $failures of ${#PAGES[@]} pages are broken"
    exit 1
fi
echo "✅ all ${#PAGES[@]} pages render"
