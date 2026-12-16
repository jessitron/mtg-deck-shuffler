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

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection stays an open question for the replacement (`DESIGN.md`).
- `session-id-trust` is unblocked. It's objective 5 failing against tldraw.
- The card-jump hunt is deleted. Its generators join the main property test in step C. Every
  tldraw bug the harness finds is still worth pinning: it shows the tests reach real bugs.
- No yak for the Editor crash (a card returned under someone's drag): it leaves with tldraw.
- The card-jump bug, its telemetry yak, and the overlapping-writes audit are dropped. The
  lessons are objectives 3, 5, and 6 in `PLAN.md`.

## Next

Step A in `PLAN.md`: rewrite `DESIGN.md` around the ten objectives. This is the step to argue
about whether they're the right ten, so draft it, then iterate on `DESIGN.md` with Jess using
the `iterate-on-docs:iterate-on-a-document` skill, with questions in the doc. When she says good
enough, delete step A's section from `PLAN.md`, move "you are here", and update this report.

Don't chase `cards-jump-to-entry-position`; it's dropped.
