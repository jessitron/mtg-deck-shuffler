# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. `PLAN.md` holds steps B–H; none has started.

On main: the port, the headless clients, the fake network, domain ops through a real Editor, and
oracles O1, O2, O5. They reproduce three ways a card goes back to where it arrived against
tldraw's own server (`FINDINGS.md`).

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection is open for each replacement (`DESIGN.md`).
- `session-id-trust` is ready to work. It's objective 4 failing against tldraw.
- Every tldraw bug the harness finds is worth pinning: it shows the tests reach real bugs.
- The Editor crash (a card returned under someone's drag) gets no yak: it leaves with tldraw.

## Next

Step B in `PLAN.md`: oracles read a domain view.
