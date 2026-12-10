# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

Steps 1–7 are on main. O4 (metamorphic) is step 7b, not started.

The telling sign is reached, three times over. The harness reproduces cards jumping back to where
they arrived by three paths against tldraw's own server (`FINDINGS.md`, "Caught"):

1. **A stranded tab, then a reload.** The server trusts the client's session id; racing
   reconnects hand the session to a stale socket; the tab's moves never leave it.
2. **A crashed Editor, then a reload.** A card removed under a drag crashes the Editor; a
   crashed store sends nothing more.
3. **A flicker on reconnect.** `didReconnect` drops a write still waiting for its frame. The card
   snaps back for one round trip, then returns.

The one prod occurrence we can still see (2026-12-07 "stack glitch") fits none of them cleanly.
Paths 1 and 2 need a reload, and nobody reloaded. Path 3 matches prod's shape (everyone dropped
at once, no reload), but it heals in tens of milliseconds. Prod's other clue, offline moves
arriving silently, points at `didReconnect` too. So my read: the prod bug lives near
`didReconnect` and the session-id races, and we haven't caught its exact path. Yak
`card-jump-telemetry` holds what would settle it on the next occurrence.

The prod-shaped hunt (`SYNC_PROD_SHAPE=1`) still finds unpinned failures and is too slow to
shrink inside the test timeout. It's opt-in so a red default suite means something new.

### Question: unblock `session-id-trust`?

Path 1 lives on it, and so do four more faces in `FINDINGS.md`. The fix is worth making whatever
prod's path turns out to be. Fixing it hides those faces from the hunt, but they're all pinned,
so the pinned tests turning red tells us the fix worked. My lean has changed: unblock it now.

### Question: a yak for the Editor crash?

It's now also card-jump path 2: a card returned to its library under someone's drag crashes their
Editor, and their drag is lost. I'd add the yak.

### Question: what next for the harness?

1. **Keep hunting the prod path:** make the prod-shaped hunt shrink faster, and triage what it
   finds.
2. **Move on:** step 7b (O4), then step 8 (evil servers, differential against tldraw).
3. **Pause** the harness and fix: `session-id-trust`, the Editor crash, `card-jump-telemetry`, then
   wait for the next real occurrence.

I lean toward 3 then 2. The telemetry is cheap, the next prod occurrence is better evidence than
more simulation, and the session-id fix removes the most findings at once.

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection stays an open question for each replacement (`DESIGN.md`).
- Overlapping server writes: yak `audit-overlapping-server-writes`, ready to work.

## In flight

Nothing. The last flaky property was an O5 bug, fixed: it didn't forgive a reload losing an
offline write 17 ms after the network came back. Main passes 5 runs out of 5. Waiting on the
three questions above.
