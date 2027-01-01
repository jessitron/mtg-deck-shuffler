# Plan: a sync harness to judge tldraw's replacement

The design is in `DESIGN.md`, next to this file; what the harness has found is in `FINDINGS.md`.
This file holds the steps. Delete each step's section once it's done; git keeps the story.

We're replacing all of tldraw: editor, shapes, and sync. The shared tabletop speaks in the domain's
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

The shared tabletop passes all eight sync objectives in `DESIGN.md`, and it has a page: `/tt/<name>`
draws a table, and a player drags a card. `/t/<name>` serves tldraw, for the same table.

```mermaid
flowchart TD
  H["The harness"] --> S["The shared tabletop syncs<br/>move a card, return a card"]
  S --> D["A page draws it<br/>drag a card, everyone sees it land"]
  D --> F["How dragging feels<br/>others see the held card, the pointer picks the zone, a wooden table"]
  F --> V["The rest of the verbs, one at a time"]
  V --> G["The shared tabletop goes live"] --> R(["tldraw is gone"])
  H --> L["A load run that lasts hours"]

  HERE{{"📍 you are here"}} -.-> F

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  class HERE,F here
  class H,S,D done
```

## How dragging feels

Before the next verb. Each is a yak beside the briefing's:

- **The others see a held card move** (`show-the-held-card`). The cursor message says which card its
  player holds. The table changes only at the drop, and the Spine hears one event.
- **The pointer decides which zone a card lands in** (`pointer-decides-the-zone`), for the glow, the
  Spine, and the Stack.
- **The table is wood** (`wooden-table`).

## The rest of the verbs, one at a time

Tap, transform, turn face down, counter, note, image. Each one brings its action to
`src/shared/sharedTabletop/table.ts`, its event to `contracts/`, and its command to
`sharedTabletop/sharedTabletopCommands.ts`.

- **Visitors** can draw and paste images, once the shared tabletop has those.
- **What tldraw's table does and the page doesn't:** life and commander tax, a commander that snaps
  home and leaves a ghost behind, selecting several cards, resizing and turning a card, editing a
  title, and the swirl swallowing a returned card.
- **A card dropped on a library that doesn't take it** (another player's, say) stays on the table and
  keeps its face. The two-faced-cards owner says entering a library turns a card front side up.

## Before the shared tabletop goes live

- A Honeycomb trigger fires when a tab or the server reports a gap.
- The "Who is playing?" board counts the shared tabletop's actions.
- Decide what a player sees while the Spine is down: a returned card is off the table, and the
  Shuffler doesn't have it yet.
- Check what each Spine subscriber does with an event name it doesn't know.
- A reconnect's "ws connect" span says which tab it is. It has no `sync.client_id` today.
- The Shuffler's links go to `/tt/<name>`, for every table at once. Until then `/t/<name>` stays up, and
  everyone at a table uses the same page.
- Run the load harness against the shared tabletop. tldraw's baseline is in `FINDINGS.md`.

## A load run that lasts hours

`test/sync/load/load.sh` takes about two minutes. Tables never leave the server's registry, so
the question it can't answer is what a server holds after a day of tables coming and going.
`LOAD_PHASE_MS` stretches the drag phase; opening and leaving tables over and over needs a phase of its own.

- **Learn:** memory per abandoned table. The short run's memory didn't come back down after
  everyone left (`FINDINGS.md`, "The load baseline").
