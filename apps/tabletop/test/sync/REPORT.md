# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

Steps 1–5 are on main: the `SyncTable` port, its contract tests, headless clients, determinism,
and a simulated network with generated runs checked by O1 (convergence) and O2 (reference model).

Settled with Jess:

- Batching defaults to `'browser'`.
- The session-id-trust bug waits until step 7 has had its shot at card-jump (yak
  `session-id-trust`, blocked).
- Gap detection stays an open question for each replacement (`DESIGN.md`).
- Overlapping server writes: yak `audit-overlapping-server-writes`, ready to work.

## In flight

- **Step 6:** domain ops (drag, tap, undo) through a real tldraw `Editor` under jsdom.
