# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## 🎯 The telling sign: a card-jump caught

Step 7 caught a path to `cards-jump-to-entry-position` against tldraw's own server, shrunk to
eight steps. The cause is the session-id trust bug: racing reconnects hand ann's session to a stale socket;
her tab looks online but waits forever for a connect reply; her moves never leave the tab; a
reload puts the cards back on the Stack. Full story in `FINDINGS.md`, "Caught".

Step 7 also found three more: a revert made offline is lost; a field set back before send is
never sent; a reloaded tab can show an empty table for 2 s. O4 (metamorphic) didn't land; it's
step 7b now.

The suite is green on main: 93 sync tests, about 20 s.

## Checked against prod: the real one took a different path

Only one occurrence is left in Honeycomb: the "stack glitch" report on 2026-12-07. It doesn't
match the harness's path. There were reconnects, but no reload and no stranded tab. Both players
dropped at once, twice, and their second reconnects landed while their old sessions were still
registered, which is the precondition for the session-id bugs. One player's offline moves arrived
at the other tab silently, maybe through a full-store reset that our listeners don't see. Details
in `FINDINGS.md`, "Against prod".

So the harness found a real way to get the symptom, and maybe not the one that bit Evelyn. Today's
telemetry can't tell them apart. I added yak `card-jump-telemetry` with what would: the session id
on every client span and on `ws connect`, a span for a stranded tab, and a span for a full-store
reset on reconnect.

Next for the harness: generate what prod showed. Both players drop at once, the server prunes
both sessions, and they reconnect into still-registered sessions. That fits step 7b or a short
7c.

### Question: unblock `session-id-trust`?

Its blocker was "step 7 has had its shot at card-jump." It has, and found one path. The fix is
right either way: it removes a real way to lose moves. But it may not end the prod bug, and fixing
it now would also hide face 1 and face 2 from the harness while we hunt the prod path. My lean:
first run the "everyone drops at once" generator, then unblock it.

### Question: a yak for the Editor crash?

A card returned to its library while someone else drags over it crashes that player's Editor:
tldraw's crash screen, in prod. The fix is in tldraw or in how we remove cards. Shall I add a
yak?

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection stays an open question for each replacement (`DESIGN.md`).
- Overlapping server writes: yak `audit-overlapping-server-writes`, ready to work.

## In flight

- **The prod-path hunt.** `cardJumpHunt.test.ts` fails about 1 run in 3 on main. One failing
  seed reports a card jump with no stranded tab and no reload, which may be a second path. The
  agent triages both seeds, generates prod's shape (everyone drops at once, all sessions
  pruned, reconnects into still-registered sessions), and checks whether an offline *move* hits
  the `didReconnect` gap the way an offline put does (`FINDINGS.md`).

The flaky `convergence.test.ts` was a real tldraw bug, now pinned: an offline put vanishes when
the connect reply beats the next frame, because `didReconnect` doesn't flush pending history.
That's the research note's old suspect, and it needs no reload.
