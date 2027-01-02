#!/bin/bash
# Merge a finished worktree branch into local main, run the fleet tests, and
# push main and the yaks to origin when they pass. No PR. Pre-authorized (see fleet
# CLAUDE.md, step 12).
#
# Usage: scripts/merge-worktree.sh [--keep-merge-commit] [--keep-worktree] <branch-name> ["merge commit message"]
#
# By default main fast-forwards when it can. Pass --keep-merge-commit to force a
# merge commit (--no-ff) so the branch's commits stay grouped in the history.
#
# Pass --keep-worktree to leave the worktree and its branch in place: when a
# session is still running in it, or another tool (Kepler) manages it.
#
# Run this from the main checkout (repo root), not from inside the worktree.
set -euo pipefail

usage() {
  echo "Usage: $0 [--keep-merge-commit] [--keep-worktree] <branch-name> [\"merge commit message\"]" >&2
}

KEEP_MERGE_COMMIT=0
KEEP_WORKTREE=0
POSITIONAL=()
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-merge-commit) KEEP_MERGE_COMMIT=1 ;;
    --keep-worktree) KEEP_WORKTREE=1 ;;
    -h|--help) usage; exit 0 ;;
    --) shift; POSITIONAL+=("$@"); break ;;
    -*) echo "Error: unknown option '$1'." >&2; usage; exit 1 ;;
    *) POSITIONAL+=("$1") ;;
  esac
  shift
done
set -- ${POSITIONAL+"${POSITIONAL[@]}"}

if [ $# -lt 1 ]; then
  usage
  exit 1
fi

BRANCH="$1"
MSG="${2:-Merge worktree branch '$BRANCH' - claude}"

CURRENT_BRANCH=$(git branch --show-current)
if [ "$CURRENT_BRANCH" != "main" ]; then
  echo "Error: run this from the main checkout, on branch 'main' (currently on '$CURRENT_BRANCH')." >&2
  echo "Use ExitWorktree, or 'cd' to the repo root, first." >&2
  exit 1
fi

REPO_ROOT=$(git rev-parse --show-toplevel)
LOCK_DIR="$REPO_ROOT/.git/merge-worktree.lock"

# Only one merge-worktree.sh run at a time: the merge, test run, and
# stash pop all mutate the single shared main checkout, so two runs
# overlapping would interleave their git state and their test results.
# mkdir is atomic even across processes, so it's a portable lock.
WAITED=0
while ! mkdir "$LOCK_DIR" 2>/dev/null; do
  if [ "$WAITED" -eq 0 ]; then
    echo "Another merge-worktree.sh run is in progress — waiting for it to finish." >&2
    if [ -f "$LOCK_DIR/owner" ]; then
      echo "  (held by: $(cat "$LOCK_DIR/owner" 2>/dev/null))" >&2
    fi
  fi
  WAITED=$((WAITED + 1))
  if [ "$WAITED" -gt 180 ]; then
    echo "Error: gave up waiting for the lock at $LOCK_DIR after 15 minutes." >&2
    echo "If the process that holds it is gone, remove the directory manually and retry: rmdir \"$LOCK_DIR\"" >&2
    exit 1
  fi
  sleep 5
done
echo "branch=$BRANCH pid=$$ started=$(date)" > "$LOCK_DIR/owner"

STASHED=0
MERGED=0

# Puts back what was uncommitted in the main checkout, once. Fails when it conflicts with the merge.
restore_stash() {
  [ "$STASHED" -eq 1 ] || return 0
  STASHED=0
  git stash pop && return 0
  echo "Error: 'git stash pop' failed — the merge brought in changes that conflict with your uncommitted changes." >&2
  echo "They're still in the stash ('git stash list'), and some may be in the working tree with conflict markers. Once you have all of them back, 'git stash drop'." >&2
  return 1
}

# Tests can fail or be interrupted after the merge: the changes come back on every way out.
# A merge that failed leaves them stashed, since nothing can be popped in the middle of it.
on_exit() {
  if [ "$MERGED" -eq 1 ]; then restore_stash || true; fi
  rm -rf "$LOCK_DIR"
}
trap on_exit EXIT

if [ -n "$(git status --porcelain)" ]; then
  echo "main checkout has uncommitted changes — stashing them before merging."
  git stash push -u -m "merge-worktree.sh: auto-stash before merging $BRANCH"
  STASHED=1
fi

if [ "$KEEP_MERGE_COMMIT" -eq 0 ] && git merge --ff-only "$BRANCH" 2>/dev/null; then
  echo "Fast-forwarded main to '$BRANCH' (no merge commit needed)."
elif ! git merge --no-ff "$BRANCH" -m "$MSG"; then
  echo "Error: merge of '$BRANCH' failed." >&2
  if [ "$STASHED" -eq 1 ]; then
    echo "Your uncommitted changes are untouched, safe in the stash — see 'git stash list' / 'git stash pop'." >&2
  fi
  exit 1
else
  echo "Merged '$BRANCH' into main."
fi
MERGED=1

echo "Running fleet tests before cleanup..."
TESTS_FAILED=0
(cd "$REPO_ROOT" && npm test) || TESTS_FAILED=1
(cd "$REPO_ROOT" && npm run tabletop:test) || TESTS_FAILED=1
if [ -x "$REPO_ROOT/services/spine/bin/test" ]; then
  (cd "$REPO_ROOT/services/spine" && bin/test) || TESTS_FAILED=1
fi

if [ "$TESTS_FAILED" -eq 1 ]; then
  echo "Error: tests failed after merging '$BRANCH' into main." >&2
  echo "The merge commit is in place, but the worktree and branch were left alone so you can investigate." >&2
  echo "Remember, if this isn't _your_ test failure, the user wants you to spin up a subagent to find the problem and fix the failure." >&2
  exit 1
fi

echo "All fleet tests passed."

if git push origin main; then
  echo "Pushed main to origin."
else
  echo "Warning: main is merged locally, but the push to origin failed." >&2
  echo "If origin/main has commits you lack, 'git fetch origin', bring them in, and push again. Never force." >&2
fi

if yx sync; then
  echo "Synced yaks with origin."
else
  echo "Warning: 'yx sync' failed, so yak changes are still only on this computer. Run it again." >&2
fi

if ! restore_stash; then
  echo "Skipping worktree removal until that's sorted out." >&2
  exit 1
fi

if [ "$KEEP_WORKTREE" -eq 1 ]; then
  echo "Kept the worktree and branch '$BRANCH'."
  exit 0
fi

WORKTREE_PATH=$(git worktree list --porcelain | awk -v b="refs/heads/$BRANCH" '
  /^worktree /{p=$2} /^branch /{if ($2==b) print p}')
if [ -n "$WORKTREE_PATH" ]; then
  REMOVE_ERR=$(mktemp)
  if git worktree remove "$WORKTREE_PATH" 2>"$REMOVE_ERR"; then
    git branch -d "$BRANCH"
    echo "Removed worktree at $WORKTREE_PATH and deleted branch '$BRANCH'."
  else
    cat "$REMOVE_ERR" >&2
    echo "Could not auto-remove the worktree (likely still locked by another session)." >&2
    echo "Once it's free: git worktree remove \"$WORKTREE_PATH\" && git branch -d \"$BRANCH\"" >&2
  fi
  rm -f "$REMOVE_ERR"
fi
