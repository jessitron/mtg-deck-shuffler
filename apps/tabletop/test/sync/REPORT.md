# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. `PLAN.md` holds steps D–H; none has started.

On main: the port, the headless clients, the fake network, and oracles O1, O2, O5. Generators
speak actions through a player face and a server face (`tableFaces.ts`); tldraw's adapter
compiles them to a real Editor, a headless tab's store, or a server write. Every generator runs
in the main property test, `gameplay.test.ts`. The oracles read a domain `TableState` (`tableState.ts`), projected from
tldraw's records. O5 is presence plus one flicker check. They reproduce three ways a card goes
back to where it arrived against tldraw's own server (`FINDINGS.md`).

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection is open for each replacement (`DESIGN.md`).
- `session-id-trust` is ready to work. It's objective 4 failing against tldraw.
- Every tldraw bug the harness finds is worth pinning: it shows the tests reach real bugs.
- The sync tests don't wait on the domain model. What the table holds that the model doesn't name
  is yak `domain-model-names-table-things`.
- The Editor crash (a card returned under someone's drag) gets no yak: it leaves with tldraw.

## Next

Step D in `PLAN.md`: metamorphic relations.
