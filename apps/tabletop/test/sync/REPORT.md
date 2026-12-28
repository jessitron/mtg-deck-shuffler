# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. The harness checks all eight, and it's ready to judge
a replacement.

- **Simulation:** generated games through a player face and a server face, against every oracle.
- **Evil servers:** ten broken servers, each caught.
- **Real sockets:** `realSockets.test.ts` runs the same clients over `ws` through the server's
  upgrade; `verify-shared-canvas.spec.ts` drags a card between two browsers.
- **Load:** `load/load.sh`; the baseline is in `FINDINGS.md`.

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection is open for each replacement (`DESIGN.md`).
- Every tldraw bug the harness finds is worth pinning: it shows the tests reach real bugs.
- The sync tests don't wait on the domain model. What the table holds that the model doesn't name
  is yak `domain-model-names-table-things`.
- The Editor crash (a card returned under someone's drag) gets no yak: it leaves with tldraw.
- Bo may drag Ann's card onto Ann's library, and the Spine should hear that Bo did it.

## Next

One decision, in `PLAN.md`: what the first slice of the new canvas holds.
