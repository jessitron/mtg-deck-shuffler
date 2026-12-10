# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## 🎯 The telling sign: card-jump caught

Step 7 caught `cards-jump-to-entry-position` against tldraw's own server, shrunk to eight steps.
The cause is the session-id trust bug: racing reconnects hand ann's session to a stale socket;
her tab looks online but waits forever for a connect reply; her moves never leave the tab; a
reload puts the cards back on the Stack. Full story in `FINDINGS.md`, "Caught".

Step 7 also found three more: a revert made offline is lost; a field set back before send is
never sent; a reloaded tab can show an empty table for 2 s. O4 (metamorphic) didn't land; it's
step 7b now.

The suite is green on main: 93 sync tests, about 20 s.

## Checking it against prod

The harness says this path fires `sync connection lost` / `reconnected` before the jump, then a
page load. The research note says reconnect spans have been instrumented since 2026-09-01. A side
agent is querying Honeycomb now to see whether real occurrences match.

### Question: unblock `session-id-trust`?

Its blocker was "step 7 has had its shot at card-jump." It has, and hit. I'd wait for the prod
check, then unblock it. The fix should turn `cardsJumpToEntryPosition.test.ts` red, which is how
we'll know it worked.

### Question: a yak for the Editor crash?

A card returned to its library while someone else drags over it crashes that player's Editor:
tldraw's crash screen, in prod. The fix is in tldraw or in how we remove cards. Shall I add a
yak?

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection stays an open question for each replacement (`DESIGN.md`).
- Overlapping server writes: yak `audit-overlapping-server-writes`, ready to work.

## In flight

- Prod telemetry check of the card-jump mechanism.
- Triage of a flaky test: `convergence.test.ts` "duplicates frames, browser batching" sometimes
  fails O1. It predates step 7.
