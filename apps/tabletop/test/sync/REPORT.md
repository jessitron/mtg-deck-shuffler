# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. The harness checks all eight, and the shared tabletop
passes them all with six actions: move a card, return it, tap it, bring it to the front, transform it, and turn it face down or up. `/tt/<name>` draws it.

- **Simulation:** generated games through a player face and a server face, against every oracle.
- **Evil servers:** ten broken tldraw servers and forty-nine broken shared tabletops, each caught.
- **Real sockets:** `realSockets.test.ts` runs the same clients over `ws` through the server's
  upgrade; `verify-shared-canvas.spec.ts` and `verify-shared-tabletop.spec.ts` drag a card between two browsers, and the second taps one, transforms it, and turns it over.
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
- The address picks the tabletop: `/t/<name>` is tldraw, `/tt/<name>` is the shared tabletop. tldraw stays
  up until the Shuffler's links switch, for every table at once.
- The others see a card move while it's dragged. That's for people: the Spine hears only the drop.
- A card on the Stack, nudged and let go still inside it, stays on the Stack.
- A dropped card lands on top.
- The pointer decides everything about a drop: which zone glows, and which zone the Spine hears.
- The other players' cursors look the same for everyone, a dark claw with a pink outline. The status
  messages and the grey face-down card keep their look.
- The table is a rich brown, like a table. Wood grain is better still.
- When the Spine refuses a card's return for good, the card comes back near its library.
- A tapped card turns upright when it's dropped in a graveyard or exile, on both tabletops.
- A card in a player's hand is theirs, and casts a shadow. When two grab it, the first the server hears of has it.
- A returned card turns in its library, for everyone, until the Spine has heard. When the Spine takes a while, a
  message says so.

## Next

The rest of the verbs, one at a time, in `PLAN.md`. `BRIEFING.html` is the short version of all this.
