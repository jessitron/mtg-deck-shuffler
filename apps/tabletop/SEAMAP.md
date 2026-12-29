# SEAMAP — Tabletop (ship)

One ship in [the fleet](../../SEAMAP.md). The Tabletop is the shared tabletop where play
happens — Mural's freedom with Magic's physics. How it fits with the other ships:
the [fleet domain map](../../notes/fleet-domain-map.html).

## North Star

A table that's more fun to play on than Mural, where everything your hands do is an
event the Spine can hear.

## The Mountains

1. **A shared tabletop that speaks Magic** ← _active_ — replace tldraw (editor, shapes, and sync) with a
   shared tabletop whose actions are Magic's: play, move, tap, flip, counter, note. Each one is a physical
   event the Spine can hear, not a reconstruction from generic record changes. This gates the
   fleet's Spine Tells the Story. The sync harness (`test/sync/`) is how we'll know the new sync
   is right. The domain model for the shared tabletop lives in [`domain/`](domain/index.html).
2. **The physics of Magic** — a card that taps, transforms, holds counters and notes; zones for
   Graveyard, Exile, and the Stack (geography, not rules); the player area drawn at shuffle-up.
   All built on tldraw today (numbers in `DESIGN.md`); it carries over to the shared tabletop.
   Persistence comes after Spine Tells the Story: a redeploy wipes the board.
3. **The window on the game** — the collapsible narration/chat panel: the running
   interpretation, the interpreter's questions, players' answers and corrections.

## Safe Harbor

- Deployed alongside the fleet, observable in Honeycomb.
- Tests green; this map consistent with the code.
- While we're on tldraw, its "made with tldraw" watermark shows.

## Enabling Constraints

- **Physics, not meaning.** Knows which card is which (identity), where the zones are
  (geography), what hands do (tap, transform, counters, notes — it can report a note's text
  without knowing what it means). Never interprets cards.
- The freeform layer survives: arrows, scribbles, sticky notes — the Mural joy — stay
  possible, and their uninterpreted residue is what the interpreter learns to read.
- The sync server stays deliberately dumb: it replicates what's on the table, and domain
  authority lives in the Spine.
- React (the pixels are TypeScript's).
- Round corners allowed on cards and playmats only, as ever.
- Observability is mandatory: telemetry to Honeycomb via OpenTelemetry, trace context
  propagated (browser spans included, across the websocket sync), all interesting
  info on spans. From the first commit.

## Non-goals

- No rules enforcement. Consensus is expressed physically — stack → battlefield means
  nobody objected.
- Doesn't own game state; it emits physical events and renders what it's told.
