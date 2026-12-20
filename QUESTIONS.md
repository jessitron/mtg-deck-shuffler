# Questions for Jess

Answer inline under each question. Add `@AI: <command>` anywhere. Answered questions get acted on and
deleted; this file goes away when it's empty.

## 1. What comes after step D?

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

## 5. Questions from step D

(The step D subagent is still running. Anything it needs from you lands here.)
