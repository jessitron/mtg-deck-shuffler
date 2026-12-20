# Questions for Jess

Answer inline under each question. Add `@AI: <command>` anywhere. Answered questions get acted on and
deleted; this file goes away when it's empty.

## 1. What comes after step D?

@AI you have not told me what step D is. This is not helpful. Every question needs to come with full background, and anything you tell me in the chat scrolls away. Only the documents have communication that sticks around.

None of the 57 open yaks has a priority, so the tracker can't say what's next. These are the ready yaks
on Spine Tells the Story, in no order:

- `tabletop-library-hand-counts`
- `play-requires-spine` (Shuffler)
- `tabletop-cards-come-and-go-09`: undo crosses the boundary
- `spine-return-undo-round-trip`
- `table-shape-by-max-players-01` (Tabletop) and `-02` (Spine)

Pick one, rank a few, or tell me to propose an order.

**Answer:**

## 2. The stray establish-the-domain-model workflow (HITL yak)

`.claude/worktrees/sharpen-the-domain-model/.meta/workflow/establish-the-domain-model.md` is untracked and
dated Sep 7. I diffed it against the last committed version (`0e5301df^`, Oct). It's an **older draft**.
The committed version has everything it has except two things:
- a "one real thing ●──▶◇──▶◆──▶✓" ASCII art, where the committed version has the ocean art
- the boundaries steps in a slightly different order

Nothing in it looks worth keeping. **Recommendation:** delete the directory and close the yak.

**Answer:**

## 3. The hand-symbol easter egg yak has no Mountain

"Remove the hand symbol movement easter egg" is the only yak without a `@mountain` tag. The easter egg
lives in the Shuffler (`apps/shuffler/public/game.js:209`, plus a Playwright spec). **Recommendation:** tag
it `@shuffler @mountain=overhead`.

**Answer:**

## 4. Small cleanups: say yes or no to each

- **a.** Delete the local branch `card-definition-id`. It's fully merged, and its last commit is Oct 6.
- **b.** File a yak to trim the fleet-is-observable owner's README, which is over its size budget.

**Answer:**

## 5. Step D landed. Is step E next?

Step D is merged to main, but not deployed: there's no production change in it. All four relations pass,
about 16,000 runs in all. It found two things:
- **A change made offline is lost field by field.** Bo moves a card to Ann's playmat, his connection blips,
  and he moves it to the Stack. The card lands at the playmat's x and the Stack's y, a spot nobody chose,
  and every tab shows it there.
- **A duplicated frame is not harmless.** The client throws and resets its connection, and a change made
  during that reconnect is lost the same way.

Both are tldraw bugs, pinned in `SURPRISE:` tests.

It also filed a follow-up yak: the harness's `TableState` stores face and face-down as one field. That has to
change before Transform or Turn Face Down become harness actions.

Step E is "you are here" in the [BRIEFING](apps/tabletop/test/sync/BRIEFING.html). Should we do step E next,
before anything in question 1? **Recommendation:** yes. The harness is what decides whether a tldraw
replacement is ready.

**Answer:**

## 6. An owner dropped your words to stay under its size budget

To keep the two-faced-cards owner's README under 200 lines, the owner's update agent shortened decision 10.
It dropped the aside "(Jess wants it that way)" (commit `bcf9820a`). Is that OK, or should I put it back?

**Answer:**
