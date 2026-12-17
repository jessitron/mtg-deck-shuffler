# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled. Findings live in `FINDINGS.md`; the steps in `PLAN.md`.

## Where we are

We're replacing all of tldraw: editor, shapes, and sync (yak
`replace-tldraw-with-a-canvas-that-speaks-in-domain-actions-huji`). `DESIGN.md` holds the sync
objectives and the oracles that check them. `PLAN.md` holds steps C–H; none has started.

On main: the port, the headless clients, the fake network, domain ops through a real Editor, and
oracles O1, O2, O5. The oracles read a domain `TableState` (`tableState.ts`), projected from
tldraw's records. O5 is presence plus one flicker check. They reproduce three ways a card goes
back to where it arrived against tldraw's own server (`FINDINGS.md`).

## For Jess: what tldraw holds that the domain view has no place for

`tableState.ts` projects cards (position, zone, tapped, face, counters and notes on them),
zones, loose counters, life counters, and freeform shapes. Each of these is a gap in
`../../domain/` or something the new canvas doesn't need. Which?

- **Counters.** On a card or loose on the table. The view carries them; the model doesn't
  name them.
- **Life totals and commander damage** (`mtg-life-counter`). In the view; not in the model.
- **Player notes on a card** (tldraw sticky notes riding a card). The model has a system note;
  a note from a player isn't named.
- **The playmat and exile zones.** The prototype has them; the model names the library, the
  Stack, the graveyard and the command zone.
- **Which card is on top** (tldraw's `index`). Left out of the view. Physical play cares when
  cards overlap.
- **A card being a commander** (`isCommander`). The model says a commander begins in the command
  zone; the view leaves the flag out.
- **The commander's ghost:** a locked, faded copy marking the command zone. The view shows it
  as a card (`ghost:<instance>`); it reads like furniture the new canvas draws, not a card.
- **Deck titles** (`mtg-title`) per seat. Left out. A seat's name, or a player's?
- **Arrows bound to cards** (`binding`). The view folds a binding into its arrow as "points at
  a card". A binding with neither end on the table has no place at all, so O1 can't see the
  pinned binding bug; its test reads records.
- **Pictures** (playmat `image` shapes and their `asset` records). Shown as opaque shapes.
  Furniture the new canvas draws?
- **Card fields a definition already carries:** name, images, sleeve, card back, source, size.
  Left out; the view keeps the definition id. `gameCardIndex` (for `card.returned`) is the
  Spine's business, not the table's.
- **tldraw's own records:** document, page, camera, instance, page state, pointer. The new
  canvas doesn't need them. Presence (`instance_presence`) O5 reads on its own; it isn't
  table state.

## Settled with Jess

- Batching defaults to `'browser'`.
- Gap detection is open for each replacement (`DESIGN.md`).
- `session-id-trust` is ready to work. It's objective 4 failing against tldraw.
- Every tldraw bug the harness finds is worth pinning: it shows the tests reach real bugs.
- The Editor crash (a card returned under someone's drag) gets no yak: it leaves with tldraw.

## Next

Step C in `PLAN.md`: actions, not records.
