# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

Steps 1–6 are on main. Step 6 put a real tldraw `Editor` under jsdom at the simulated table:
ann plays through it (plays a card, drags, taps, turns over, adjusts life, undoes), while bo and
cy push raw wire ops and the server writes. 10,000 mixed runs pass. No card jumped home.

New in `FINDINGS.md` from step 6: a third face of session-id trust, two ways another player's
change crashes your Editor, and a binding that diverges on one client.

Settled with Jess:

- Batching defaults to `'browser'`.
- The session-id-trust bug waits until step 7 has had its shot at card-jump (yak
  `session-id-trust`, blocked).
- Gap detection stays an open question for each replacement (`DESIGN.md`).
- Overlapping server writes: yak `audit-overlapping-server-writes`, ready to work.

### Question: a yak for the Editor crash?

A card returned to its library while someone else drags over it crashes that player's Editor:
tldraw's crash screen, in prod. The fix is in tldraw or in how we remove cards (say, skip the
removal while the card is a drop target). It doesn't touch card-jump. Shall I add a yak?

## In flight

- **Step 7:** sync invariants (no time travel, no resurrection, no echo regression, sessions end
  clean) and metamorphic relations. The telling sign: a shrunk trace for card-jump.
