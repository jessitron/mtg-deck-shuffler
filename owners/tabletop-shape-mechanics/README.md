---
name: tabletop-shape-mechanics
kind: capability
---

# Tabletop Shape Mechanics

*Paths under `.scratch/` in this knowledge base cite specs and tickets retired to git history. `git log --all --oneline -1 -- <path>` finds the commit that deleted one; `git show <sha>^:<path>` reads it.*

**The charge**: every gesture on a Tabletop card — tap, drag, drop — must act on the shape
actually under the pointer, using tldraw's own selection/translation state machine correctly,
even where that state machine has surprising edge cases around custom `ShapeUtil` hooks. This
holds regardless of what a shape displays (card face, furniture, future shape types); it's about
the *mechanics* of clicking and dragging things on the canvas, not what they look like.

This capability isn't user-visible as a feature — a player just expects "the card I dragged is
the card that moves." But when it breaks, it's a *glaring* bug (see `history.md`, `959831c`):
drag one card, then drag another, and the wrong one moves. That's the kind of failure this owner
exists to prevent from recurring, and to catch when someone else's change reopens it.

## Why this owner exists

Born 2026-08-07 out of a bug fix (`959831c`, "drag picks up the wrong card after a previous
drag"). The finding — a genuine tldraw quirk in its `SelectTool` state machine — initially landed
in `owners/two-faced-cards/` purely because that owner's trigger was broad enough to match "the
Tabletop's card rendering." It has nothing to do with card faces, transform, or `CardDefinition`. Jess
called out that shape-selection mechanics is complex enough to deserve its own standing owner, so
future bugs in this territory route here instead of being caught incidentally by a
card-rendering owner. See `history.md` for the full migration note.

## Scope

Everything under `apps/tabletop/src/client/shapes/` — `MtgCardShapeUtil.tsx`,
`MtgZoneShapeUtil.tsx`, `MtgCounterShapeUtil.tsx`, `MtgCounterTool.ts`, plus the pure seams
`zoneHitTest.ts` and `openSpotNearZoneEdge.ts` — and their interaction with tldraw's own
`SelectTool` child states (`PointingShape`, `Translating`, in
`node_modules/tldraw/src/lib/tools/SelectTool/childStates/`).
Concretely: click/tap toggling, drag-and-drop (including drag-and-drop *parenting* — counters
attaching to cards), shape selection state, zone detection via shape bounds, custom creation
tools, and any tldraw quirk discovered while implementing these.

**Ticket 02/12** (`.scratch/tabletop-physics/issues/12-*.md`, landed 2026-08-08) carried out the
rewrite decided by ticket 02: the card is now a genuine custom shape type, `mtg-card`, defined in
`apps/tabletop/src/shared/mtgCardShape.ts` and rendered by `MtgCardShapeUtil` extending
`BaseBoxShapeUtil` (not `ImageShapeUtil`). The old `MtgCardImageShapeUtil.tsx` is deleted.

**Ticket 13** (`.scratch/tabletop-physics/issues/13-*.md`, landed 2026-08-08) did the same for
furniture: the playmat, library, graveyard, exile, and the Stack are now a genuine custom shape
type, `mtg-zone`, defined in `apps/tabletop/src/shared/mtgZoneShape.ts` and rendered by
`MtgZoneShapeUtil` extending `BaseBoxShapeUtil`. Furniture is **no longer** "stock locked
`geo`/`image` shapes with no custom ShapeUtil" — that was true before this ticket, isn't now.
`MtgZoneShapeUtil` defines no interaction hooks at all (see `architecture.md`), which makes it
the KB's working example of "a locked shape needs none." See `architecture.md` for the mechanics
and the tldraw registration gotchas both rewrites surfaced.

**Ticket 17** (`.scratch/tabletop-physics/issues/17-flip-and-face-down.md`, landed 2026-08-09,
`eb24a4f`/`ff5d58a`) added the app's **first custom tldraw `ContextMenu`** —
`apps/tabletop/src/client/CardContextMenu.tsx`, wired via `TLComponents.ContextMenu` in
`TablePage.tsx` — carrying Transform/Turn face-down/Tap-Untap menu items for `mtg-card`. Mechanics
territory here is narrow but real: right-clicking a card selects it exactly like `PointingShape`
does, and unlike a locked shape's selection (which tldraw clears when the context menu closes),
an **unlocked card's selection survives menu close** — reopening watch point 1's stale-selection
hazard through a second gesture besides drag. See `architecture.md`'s "Ticket 17" section and
watch point 15.

**Ticket 18** (`.scratch/tabletop-physics/issues/18-counters.md`, landed 2026-08-08, `4c64ef2`)
added a third custom shape type: `mtg-counter`, an **unlocked, draggable, text-editable disc**
a player drops onto a card. Attachment is tldraw drag-and-drop *parenting*, mediated by drag
hooks on `mtg-card` (`canReceiveNewChildrenOfType`/`onDragShapesIn`/`onDragShapesOut`); a card
entering graveyard/exile/library evicts its counters to open spots near the zone's edge.
**Naming caution**: table-layout ticket 12's decided-but-unbuilt life counter also used the
working name `mtg-counter` — ticket 18 claimed the type string per the tabletop-physics spec,
so the life counter is named `mtg-life-counter` instead. The old locked-furniture `mtg-counter`
cautions in this KB describe *that* shape, not this one — see `architecture.md`.

**Ticket 19** (`.scratch/tabletop-physics/issues/19-notes.md`, landed 2026-08-10) generalized
ticket 18's counter-hosting into a "passenger" concept (`PASSENGER_TYPES`) and added tldraw's
**stock `note` shape** as a second passenger type — the first time this KB's mechanics reach past
this app's own custom shape types into a stock one tldraw ships. Notes attach to cards via the
same parenting mechanism counters use, and ride/detach/evict identically. Adding `note` to the
accept-list reopened the drag-identity hazard (watch point 1) for it, because stock
`NoteShapeUtil` has no drag-settle cleanup of its own — fixed at the time by subclassing it
(`SelectionClearingNoteShapeUtil`), the KB's first instance of "subclass a stock ShapeUtil to add
a missing hook" as a reusable pattern for future stock-shape integrations. **Superseded by ticket
05** (2026-08-11, see below) — that subclass, its `ImageShapeUtil` sibling, and every per-shape
`onTranslateEnd`/`commit()` clear were deleted once a single centralized listener closed watch
point 1 for every shape type at once, including ones with no hook to hang a fix on at all. See
`architecture.md`'s "Ticket 19" section (historical mechanism) and "Ticket 05" section (the
superseding fix), and watch point 1.

**Editable deck title** (landed 2026-08-12, `96551ef`)
added a fifth custom shape type, `mtg-title` (`apps/tabletop/src/shared/mtgTitleShape.ts`,
`apps/tabletop/src/client/shapes/MtgTitleShapeUtil.tsx`), replacing the stock locked `text`
seat-name label so the title can be edited in place. It is the **second locked-interactive shape**
after `mtg-life-counter` — a `BaseBoxShapeUtil` with no interaction hooks whose `component()` hosts
a live DOM `<input>` writing to its own `text` prop through `editor.run(..., { ignoreShapeLock:
true })` (watch point 22), and shielding keystrokes from tldraw's tool hotkeys (watch point 10b,
always-live-input case). Its mechanics territory is exactly the life-counter pattern; the on-brand
appearance is a separate, unratified decision left to `fleet-design-language`. See
`architecture.md`'s "editable deck title" section and `history.md`.

**The library portal** (landed
2026-08-20, `792f3dcd`) added a pointer-keyed check ahead of `MtgCardShapeUtil.onTranslateEnd`'s existing
center-keyed `handleTranslateEnd`: dragging every selected card (all owned by the same seat) onto
that seat's own library swallows them off the table entirely, via a new `cardSwallow.ts` and a
new server route relaying `card.returned.v1` to the Spine. This is the KB's first example of a
check that can pre-empt `handleTranslateEnd` outright rather than living inside it — see
`architecture.md`'s "The library portal" section and watch point 26 for the obligation that
creates (re-deriving `handleTranslateEnd`'s side effects, notably passenger eviction, since none
of them run for free once it's skipped). Also the first use of `getInterpolatedProps` (tweening a
custom shape's own `props` during `editor.animateShapes`) and `TLComponents.InFrontOfTheCanvas`
(an arming visual that has to render above opaque zone content a `component()`-level treatment
can't reach).

## Design philosophy

- **Extend tldraw's built-in shape utils rather than reimplementing them, where that's still
  possible.** The original `MtgCardImageShapeUtil` extended `ImageShapeUtil` specifically so
  crop/resize/rendering/migrations stayed exactly as tldraw ships them — only click/drag behavior
  differed. The ticket 12 rewrite deliberately breaks from this (see `architecture.md`'s "one
  util, three meanings" rationale), rendering its own `<img>` inside `BaseBoxShapeUtil` instead.
- **When tldraw does something surprising, read its source, don't guess.** The drag-bug fix was
  found by reading `PointingShape.ts` and `Translating.ts` in
  `node_modules/tldraw/src/lib/tools/SelectTool/childStates/`, not by trial and error. tldraw
  ships its TypeScript source in `node_modules` — use it. The same discipline found the
  `TLGlobalShapePropsMap` augmentation mechanism and the `useSync`/`createTLSchema`
  default-shapes gap documented in `architecture.md`.
- **Record tldraw limits rather than fighting them.** This mirrors the convention already
  established in `owners/fleet-design-language/README.md`'s "tldraw limits" section (no
  Orbitron in the `geo` font enum, `:focus-visible` can't reach canvas shapes, a locked shape can
  never be a drop target, an opaque image hides a box's interior underneath). This owner's watch
  points are the shape-*interaction* analog of that list.

## Quick reference

| What | Where |
|---|---|
| Card ShapeUtil (thin shell — declares every override, delegates each to a sibling file; ticket 01, 2026-08-11) | `apps/tabletop/src/client/shapes/MtgCardShapeUtil.tsx` |
| `component()`/`getIndicatorPath()` bodies + tap catch-up animation | `apps/tabletop/src/client/shapes/cardRender.tsx` (`CardFace`, `cardIndicatorPath`) |
| `onClick` body — tap/untap toggle + ticket 16's multi-untap propagation | `apps/tabletop/src/client/shapes/cardTapClick.ts` (`handleCardClick`) |
| Passenger hosting — `PASSENGER_TYPES`, the two `can*` gates, `onDragShapesIn`/`onDragShapesOut` bodies | `apps/tabletop/src/client/shapes/cardPassengers.ts` |
| `onTranslateEnd` body — zone-entry detection, passenger eviction, stack-landing collision avoidance | `apps/tabletop/src/client/shapes/cardZoneEntry.ts` (`handleTranslateEnd`, plus `zoneAt`/`evictPassengers` — the latter exported — and private `nudgeOffAnotherCard`) |
| Library-portal swallow — pointer-keyed check ahead of `handleTranslateEnd`, send-then-commit delete | `apps/tabletop/src/client/shapes/cardSwallow.ts` (`swallowCard`), checked from `MtgCardShapeUtil.onTranslateEnd` itself |
| Library-portal arming visual (first `TLComponents.InFrontOfTheCanvas` use) | `apps/tabletop/src/client/shapes/LibraryPortalOverlay.tsx`, wired in `TablePage.tsx` |
| Regression test for the library portal | `apps/tabletop/test/verification/verify-library-portal.spec.ts` |
| Tap pivot math (pure, shared by `onClick` and the context menu) | `apps/tabletop/src/client/shapes/cardTap.ts` (`tapPartial`) |
| First custom `ContextMenu` (Transform/Turn face down-up/Tap-Untap, right-click selection hazard) | `apps/tabletop/src/client/CardContextMenu.tsx`, wired via `TLComponents.ContextMenu` in `TablePage.tsx` |
| Regression test for context-menu stale-selection hazard | `apps/tabletop/test/verification/verify-transform-face-down.spec.ts` |
| Card shape's props/type definition | `apps/tabletop/src/shared/mtgCardShape.ts` (`MtgCardShapeProps`, `TLGlobalShapePropsMap` augmentation) |
| Zone ShapeUtil (furniture — no interaction hooks) | `apps/tabletop/src/client/shapes/MtgZoneShapeUtil.tsx` |
| Zone shape's props/type definition | `apps/tabletop/src/shared/mtgZoneShape.ts` (`MtgZoneShapeProps`, `TLGlobalShapePropsMap` augmentation) |
| Counter ShapeUtil (unlocked disc, double-click-to-edit text) | `apps/tabletop/src/client/shapes/MtgCounterShapeUtil.tsx` |
| Counter shape's props/type definition | `apps/tabletop/src/shared/mtgCounterShape.ts` (`MtgCounterShapeProps`, `TLGlobalShapePropsMap` augmentation) |
| Counter creation tool (click-to-place `StateNode`) | `apps/tabletop/src/client/shapes/MtgCounterTool.ts`, wired via `tools`/`uiOverrides`/`Toolbar` in `TablePage.tsx` |
| Counter eviction geometry (pure, unit-tested) | `apps/tabletop/src/client/shapes/openSpotNearZoneEdge.ts` |
| ShapeUtil registration (client) | `apps/tabletop/src/client/TablePage.tsx` (`shapeUtils = [...defaultShapeUtils, MtgCardShapeUtil, MtgZoneShapeUtil, MtgCounterShapeUtil, MtgLifeCounterShapeUtil]` passed to both `useSync` and `<Tldraw>` — since ticket 05, `defaultShapeUtils` is spread in whole; no filtering, no `SelectionClearing*` subclasses) |
| Centralized stale-selection fix (ticket 05, supersedes every per-shape `onTranslateEnd`/`commit()` clear) | `apps/tabletop/src/client/clearStaleSelectionOnPointerDown.ts`, registered in `TablePage.tsx`'s `onTldrawMount` (formerly `aimCameraAtTheTable`) |
| Shape schema registration (server) | `apps/tabletop/src/server/rooms.ts` (`createTLSchema({ shapes: { ...defaultShapeSchemas, "mtg-card": {...}, "mtg-counter": {...}, "mtg-zone": {...} } })`) |
| Shape identity is minted | `apps/tabletop/src/server/cardArrival.ts` (arrival) or `apps/tabletop/src/server/seatJoined.ts` (commanders + ghosts, table-layout ticket 18) — both via `mtgCardShape()` in `tableFurniture.ts`; `props.instanceId`, `createShapeId` |
| tldraw's selection state machine (read, don't modify) | `node_modules/tldraw/src/lib/tools/SelectTool/childStates/PointingShape.ts`, `Translating.ts` |
| Regression test for the drag-identity bug | `apps/tabletop/test/verification/verify-drag-identity.spec.ts` |
| Regression test for multi-untap's undo coalescing (tldraw-upgrade tripwire) | `apps/tabletop/test/verification/verify-multi-untap.spec.ts` |
| Counter attach/detach/evict/edit tests | `apps/tabletop/test/verification/verify-counter.spec.ts`, `apps/tabletop/test/openSpotNearZoneEdge.test.ts` |
| Note-as-passenger attach/detach/evict + stale-selection regression tests | `apps/tabletop/test/verification/verify-note.spec.ts` |
| Regression test for the click-then-drag stale-selection gap ticket 05 closed | `apps/tabletop/test/verification/verify-click-then-drag-selection.spec.ts` |

See `architecture.md` for how the pieces fit together, `interactions.md` for what depends on
this and the watch points, `history.md` for how we got here, `files.md` for the full file list.
