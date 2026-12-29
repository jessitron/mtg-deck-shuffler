# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. The harness checks all eight, and the shared tabletop
passes them all with two actions, move a card and return a card. `/tt/<name>` draws it.

- **Simulation:** generated games through a player face and a server face, against every oracle.
- **Evil servers:** ten broken tldraw servers and twelve broken shared tabletops, each caught.
- **Real sockets:** `realSockets.test.ts` runs the same clients over `ws` through the server's
  upgrade; `verify-shared-canvas.spec.ts` and `verify-shared-tabletop.spec.ts` drag a card between two browsers.
- **Load:** `load/load.sh`; the baseline is in `FINDINGS.md`.

## Settled with Jess

- Batching defaults to `'browser'`.
- The shared tabletop numbers its actions; a tab that misses one reconnects once, then plays on. Each gap is a
  loud error in Honeycomb.
- A visitor with no seat watches. Later they can draw and paste images.
- The Spine hears one `card.moved` per drop, with the zones before and after.
- Bare table counts as battlefield. The Stack is a source, never a destination.
- A reload loses what the server hadn't heard, and shows the table as the server knows it.
- Every tldraw bug the harness finds is worth pinning: it shows the tests reach real bugs.
- The sync tests don't wait on the domain model. What the table holds that the model doesn't name
  is yak `domain-model-names-table-things`.
- The Editor crash (a card returned under someone's drag) gets no yak: it leaves with tldraw.
- Bo may drag Ann's card onto Ann's library, and the Spine should hear that Bo did it.

## Next

The rest of the verbs, in `PLAN.md`. `BRIEFING.html` holds the guesses for Jess to check.
