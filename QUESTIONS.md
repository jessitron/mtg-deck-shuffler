# Questions for Jess

Answer inline under each question. Add `@AI: <command>` anywhere. Answered questions get acted on and
deleted; this file goes away when it's empty.

@AI: put this html with pretty formatting and show me the map. Does that exist yet in this repo? if not, make it and let's iterate on there.

## Background: the sync harness and its steps

We're replacing tldraw entirely (editor, shapes, and sync) with a canvas that speaks Magic's domain actions,
each of which reaches the Spine as an event. That's the yak `replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`,
on the Mountain **Spine Tells the Story**.

Before building the replacement, we're building a **sync harness**: a simulator (fake network, simulated
players, a server) plus oracles that judge any sync implementation against eight **sync objectives**:

1. Joining shows the table.
2. Everyone hears every action.
3. One table: once the network is quiet, every player sees the same table.
4. Disconnection heals.
5. Presence: cursors come and go correctly.
6. The Spine hears every action, at least once, naming its player.
7. An out-of-date client is refused cleanly.
8. No flicker: nothing goes back to an old state and then forward again.

We build the harness against tldraw because it's the only implementation we have. Its failures are
tldraw's real bugs, which tells us what the replacement must do better. The plan has steps A–H. A–D are done.

- **Step D, metamorphic relations (done today).** Play the same game twice with one thing changed, then
  check that the final tables match. There are four relations:
  - different network latencies and random seeds
  - a disconnect inserted
  - a duplicated network frame
  - every card and image renamed

  This catches the case where every tab agrees with the server, but they all agree on a table that lost a
  player's action.

- **Step E, a fake Spine (next in the plan).** Put a recording Spine in the simulator and check
  objective 6: every accepted action reaches it at least once, naming its player. Against tldraw only
  `card.returned` crosses to the Spine today, so most checks start as known failures. That's the point.
  It pins down the event shape the new canvas has to produce, before we build it.
- **F, evil servers:** deliberately broken servers that the harness must catch. **G, real sockets:** a
  few scenarios through real WebSockets and Playwright. **H, load baseline:** tldraw's performance numbers,
  which the replacement must beat.

Full detail: [PLAN.md](vscode://file/Users/jessitron/code/jessitron/mtg-deck-shuffler/apps/tabletop/test/sync/PLAN.md),
[DESIGN.md](vscode://file/Users/jessitron/code/jessitron/mtg-deck-shuffler/apps/tabletop/test/sync/DESIGN.md),
[FINDINGS.md](vscode://file/Users/jessitron/code/jessitron/mtg-deck-shuffler/apps/tabletop/test/sync/FINDINGS.md).

## 1. Is step E next?

Step D landed on main today (merge `fe222197`). It's test code only, so there's nothing to deploy. All
four relations pass, about 16,000 runs in all. They found two tldraw bugs, both pinned in `SURPRISE:`
tests in `metamorphic.test.ts`:

- **A change made offline is lost field by field.** Bo moves a card to Ann's playmat, his connection blips,
  and he moves it to the Stack. The card lands at the playmat's x and the Stack's y, a spot nobody chose,
  and every tab shows it there. tldraw squashes unacknowledged changes into one diff and replays it field by
  field on reconnect.
- **A duplicated frame is not harmless.** The server acknowledges it twice, the client throws and resets
  its connection, and a change made during that reconnect is lost the same way.

Step D also filed a follow-up yak, `…-hrts`. The harness's view of a card stores "face" and "face down" as one
field, so a face-down card's chosen face is invisible to the oracles. That must change before Transform or
Turn Face Down become harness actions. It's harmless until then.

**Recommendation:** do step E next. Of all the open work, the harness is what decides when we can replace
tldraw, and step E is its next step.

**Answer:**

## 2. If not step E, then which yak?

No open yak has a priority (there are 57), so the tracker has no order. These are the other yaks on Spine
Tells the Story, in no order:

- **`table-shape-by-max-players-01` (Tabletop) and `-02` (Spine).** The Stack's shape is decided once, from
  the maximum number of players chosen at Shuffle Up. -01: the Tabletop's layout takes `maxPlayers`, and a
  two-player table gets a narrower Stack (3–4 players keep today's square). -02: the Spine records
  `max_players` on `table.created`. It doesn't enforce it, it records it. Both are ready. -03 and -04 wire it
  through and are blocked on these.
- **`play-requires-spine` (Shuffler).** Today the Shuffler plays a card even when it can't tell the Spine.
  This reverses that: no Spine, no play. It needs a decision from you about what the player sees on failure.
- **`tabletop-cards-come-and-go-09`: undo crosses the boundary.** When the Shuffler undoes a play or a
  discard, it emits `undo.card.played.v1` or `undo.card.discarded.v1`, and the Tabletop removes the card
  wherever it was moved.
- **`spine-return-undo-round-trip`.** Undo is disabled today for a move caused by `card.returned`. The
  fix: an UNDO event goes to the Spine, and the Spine tells the Tabletop what to restore. That needs
  `card.returned` to carry where the card was before.
- **`tabletop-library-hand-counts`.** Show library and hand counts on the Tabletop. Its own notes say it's
  blocked by "schema change monster and spine-in-the-middle", but it isn't marked blocked in yx. Is it
  still blocked?

**Answer:**

## 3. The stray establish-the-domain-model workflow (yak marked 👩🏽‍🦱, needs you)

In October you deleted the `.meta/workflow/` docs on purpose (commit `0e5301df`, "🙂 Cleanup"). An untracked copy
of one of them survives in a leftover worktree directory:
`.claude/worktrees/sharpen-the-domain-model/.meta/workflow/establish-the-domain-model.md`. A yak asks you
to decide what to do with it.

I diffed it against the last committed version (`0e5301df^`). It's an **older draft**, dated Sep 7. The
committed version has everything in it plus more: a Boundaries section, a purpose summary, and an
iterate-until-approved step. The only things unique to the draft are a different ASCII art ("one real thing
●──▶◇──▶◆──▶✓") and an older order for the boundary steps.

**Recommendation:** delete the directory and close the yak.

**Answer:**

## 4. The hand-symbol easter egg yak has no Mountain

The yak "Remove the hand symbol movement easter egg" ("and clean up the code as this enables") is the only
open yak without a `@mountain` tag. The fleet convention is that every yak has one. In the Shuffler's
play page you can drag the hand symbol (the hand image and its card count) into any slot between your cards,
and it stays there. That's `apps/shuffler/public/game.js:209`, tested by
`apps/shuffler/test/verification/verify-hand-symbol-reposition.spec.ts`.

**Recommendation:** tag it `@shuffler @mountain=overhead`.

**Answer:**

## 5. Small cleanups: yes or no to each

- **a. Delete the local branch `card-definition-id`.** It held the card-definition-id work (docs, owner
  updates), and every commit on it is already on main. Its last commit is from Oct 6. It's clutter.
- **b. File a yak to trim the fleet-is-observable owner's README.** Owners keep their README to about
  200 lines (`owners/fleet-is-observable/update.md`), and this one is at 234. The sync-harness BRIEFING
  noticed this, but there's no yak for it.

**Answer:**

## 6. An owner dropped your words to stay under its size budget

When step D landed, the two-faced-cards owner (`owners/two-faced-cards/`) updated its README. To stay
under its 200-line budget it shortened decision 10 (commit `bcf9820a`):

> **Shuffler prep-page flip is stateless and one-way.** The page tells the modal which face to open on;
> flipping inside the modal leaves the page alone ~~(Jess wants it that way)~~. Don't build two-way sync.

The rule is still there. Only your name is gone, and with it the signal that this was your call, not a
technical accident. Is that OK, or should I put it back?

**Answer:**
