# Plan: a sync harness to judge tldraw's replacement

The design is in `DESIGN.md`, next to this file; what the harness has found is in `FINDINGS.md`.
This file holds the steps. Delete each step's section once it's done; git keeps the story.

We're replacing all of tldraw: editor, shapes, and sync. The new canvas speaks in the domain's
actions (`../../domain/`), and each one reaches the Spine as an event. The harness judges the new
sync by what sync is for, not by tldraw's protocol.

We build against tldraw, because it's the only implementation we have. The tests convert to the
new protocol cheaply if they talk about objectives, not about tldraw. So:

- **Oracles read the table, not records.** Each client's view is projected to a domain
  `TableState` (`tableState.ts`): which cards are where, tapped or not, which face up, with what
  counters and notes. tldraw's records stay inside its adapter.
- **Generators speak actions,** through the player face and the server face (`tableFaces.ts`);
  domain verbs join one at a time. tldraw's gestures and wire ops (put, patch, remove) are its
  adapter's detail.

## Where we are

The harness checks all eight sync objectives in `DESIGN.md`, catches every evil server in its
gallery, and has a load baseline. The canvas passes it, sync only.

```mermaid
flowchart TD
  H["The harness: simulation, oracles, fake Spine,<br/>evil servers, real sockets, load baseline ✓"] --> S
  S["The canvas syncs, no pixels<br/>move a card, return a card ✓"] --> V
  V["Draw it, then the rest of the verbs,<br/>one at a time"] --> R(["tldraw is gone"])
  H --> L["A load run that lasts hours"]

  HERE{{"📍 you are here"}} -.-> V

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  class HERE,V here
  class H,S done
```

## Draw it, then the rest of the verbs

The canvas syncs two actions, _move a card_ and _return a card to its library_, and passes every
oracle (`canvas/`). `DESIGN.md`, "The canvas", says how it works. Nothing mounts it: the server
still serves tldraw.

Next, a player sees it: a page that draws the table from `CanvasClient`, drags a card, and turns a
drop into `drop(cards, pointer)`. Then the verbs, one at a time: tap, flip, counter, note, image.
Each one brings its action to `src/shared/canvas/table.ts`, its event to `contracts/`, and its
command to `canvas/canvasCommands.ts`.

- **The tab remembers its seat** across reloads and takes `?seat=` out of the address bar, so a
  copied address can't make one player act as another.
- **Visitors** can draw and paste images, once the canvas has those.
- **Learn:** whether dragging feels right when only the drop is an action. Other players see the
  cursor move, and the card jump when it lands.

## Before the canvas goes live

- `scripts/is-anyone-playing.mjs` and the "Who is playing?" board count events only tldraw's client
  sends. They have to count the canvas's actions, or a deploy can land in the middle of a game.
- A tab reports gaps through `logError()` too, so a gap shows even when the tab never reconnects. A
  Honeycomb trigger fires on it.
- The ws endpoint gets a connect span and a session-ended log. Shutdown logs the events the Spine
  hasn't heard yet.
- Decide what a player sees while the Spine is down: a returned card is off the table, and the
  Shuffler doesn't have it yet.
- Check what each Spine subscriber does with an event name it doesn't know.
- `notes/fleet-domain-map.html` shows `card.moved` as planned; show it as sent.
- Run the load harness against the canvas. tldraw's baseline is in `FINDINGS.md`.

## A load run that lasts hours

`test/sync/load/load.sh` takes about two minutes. Tables never leave the server's registry, so
the question it can't answer is what a server holds after a day of tables coming and going.
`LOAD_PHASE_MS` stretches the drag phase; opening and leaving tables over and over needs a phase of its own.

- **Learn:** memory per abandoned table. The short run's memory didn't come back down after
  everyone left (`FINDINGS.md`, "The load baseline").
