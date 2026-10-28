#!/bin/bash
# Shared "is anyone playing?" preflight for every ship's deploy.sh.
#
# Usage, from a ship's deploy.sh (after .be is sourced):
#
#     source "$REPO_ROOT/scripts/preflight-play.sh"
#     check_nobody_playing || exit 1
#
# A deploy restarts pods and drops everyone's game. If is-anyone-playing.mjs sees play in
# the last hour, stop. DEPLOY_WHILE_PLAYING=1 overrides. If the check itself can't run
# (no key, Honeycomb down), warn and carry on: the check is a courtesy, not a lock.

check_nobody_playing() {
    if [ -n "${DEPLOY_WHILE_PLAYING:-}" ]; then
        echo "⚠️  DEPLOY_WHILE_PLAYING set: skipping the is-anyone-playing check."
        return 0
    fi
    echo "🎲 Checking whether anyone is playing..."
    local rc=0
    "$REPO_ROOT/scripts/is-anyone-playing.mjs" || rc=$?
    case $rc in
        0) return 0 ;;
        1)
            echo "❌ Someone is playing. Not deploying."
            echo "   To deploy anyway: DEPLOY_WHILE_PLAYING=1 ./deploy.sh"
            return 1
            ;;
        *)
            echo "⚠️⚠️⚠️  UNCHECKED: couldn't tell whether anyone is playing. Deploying anyway."
            echo "   (In a worktree there's no .be, so no HONEYCOMB_MARKER_KEY.)"
            return 0
            ;;
    esac
}
