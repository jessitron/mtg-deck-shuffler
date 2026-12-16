# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

The goal changed. We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `PLAN.md` is rewritten for
that, and Jess and the supervisor are iterating on it. Nothing from steps A–H has started.

Steps 1–7 are on main and stay useful: the port, the headless clients, the fake network, domain
ops through a real Editor, and oracles O1, O2, O5. They reproduce cards jumping back to where
they arrived by three paths against tldraw's own server (`FINDINGS.md`, "Caught").

### Question: keep the card-jump hunt?

`cardJumpHunt.test.ts` and its opt-in prod-shaped hunt (`SYNC_PROD_SHAPE=1`) were built to catch
`cards-jump-to-entry-position`. That bug is dropped: it leaves with tldraw. The hunt's generator
and O5 checks are general, though. My lean: keep it until step B moves O5 onto the domain view,
then fold what's general into the main property test and delete the rest.

@AI: no, I don't care about this specific one anymore. but I appreciate all bugs that you find in tldraw, it says our tests are useful.

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection stays an open question for the replacement (`DESIGN.md`).
- `session-id-trust` is unblocked. It's objective 5 failing against tldraw.
- No yak for the Editor crash (a card returned under someone's drag): it leaves with tldraw.
- The card-jump bug, its telemetry yak, and the overlapping-writes audit are dropped. The
  lessons are objectives 3, 5, and 6 in `PLAN.md`.

## In flight

Iterating on `PLAN.md` with Jess.
