---
name: tabletop-shape-mechanics
kind: capability
---

# Tabletop Shape Mechanics — a Tabletop capability owner

This file is everything this owner knows. It records what is true now and what must stay
true. History lives in `git log -- owners/tabletop-shape-mechanics/`.

## The Charge

**Every gesture acts on the shape under the pointer.** Click, drag, drop, right-click: the
card the player touched is the card that taps, moves, or opens a menu, and it lands where the
pointer let go. tldraw's `SelectTool` state machine has edge cases that break this silently;
this owner knows them and checks new features against them.

Territory: the `ShapeUtil`s and tools under `apps/tabletop/src/client/shapes/`, selection
state, hit-testing, zone detection and arming, passengers (counters and notes riding cards),
the library-portal swallow, ghosts, the card context menu's mechanics, and locked shapes that
host live controls (life counter, title).

Not this owner: which face or image a card shows (`two-faced-cards`); colours, glows, fonts
(`fleet-design-language`); where furniture and arrivals are placed (`apps/tabletop/DESIGN.md`
→ Geometry); what telemetry gets announced (`fleet-is-observable`). A wrong *image* is theirs;
a wrong *shape moving* is ours.

## Standing decisions — do not reopen

1. **Work with tldraw's state machine through public hooks; never patch `node_modules`.**
   When tldraw surprises you, read its TypeScript source in
   `node_modules/tldraw/src/lib/tools/SelectTool/childStates/` (`Idle.ts`, `PointingShape.ts`,
   `Translating.ts`) — don't guess from docs.
2. **Stale selection is fixed in one place**: `clearStaleSelectionOnPointerDown`, registered
   in `TablePage.tsx`'s `onTldrawMount`. No per-shape `onTranslateEnd` clears, no clears in
   menu `commit()`s, no `SelectionClearing*` subclasses of stock utils. A new shape type or
   gesture surface needs nothing of its own. See watch point **Stale selection**.
3. **A multi-select drag has one destination.** Jess: *"select six cards, drag one to the
   graveyard — I want all of them to go to the graveyard."* Arming is keyed on the pointer
   (`editor.inputs.currentPagePoint`), never one zone per selected card. Gated zones arm only
   if *every* selected shape qualifies; a partial match arms nothing.
4. **Furniture is locked and has no interaction hooks.** `mtg-zone`, the stock `image`
   backgrounds, and commander ghosts mint `isLocked: true`. Zone detection lives on the
   card's `onTranslateEnd`, never on a zone-side drop hook (locked shapes are never drop
   targets).
5. **Passenger attachment *is* tldraw parenting.** No attachment prop on either shape.
   `PASSENGER_TYPES` (`src/shared/passengerTypes.ts`) = `mtg-counter`, `note`.
6. **The Stack does not evict passengers**; graveyard, exile and library do
   (`NON_BATTLEFIELD_ZONES`). Cards arrive on the Stack and keep what rides them.
7. **Two passenger-eviction implementations, deliberately not shared.** Client
   `evictPassengers` (`cardZoneEntry.ts`) finds open spots near a zone's edge; server
   `applyCardRemoval` (`cardRemoval.ts`, no `Editor`) reparents in place as the card leaves the
   table. Change one, change the other.
8. **Zone boxes never touch.** Every pair of zone AABBs, across all four seats and the Stack,
   keeps at least `GAP` (20) apart, so "topmost zone wins" never has to choose.
9. **The swallow is send-then-commit.** The card is deleted only after the server confirms
   the Spine accepted `card.returned`; on failure it animates back.
10. **Typing a counter value means "make this say this number now"** (Jess). On a damage
    counter, only +/− presses move the linked life counter; a typed value never does.
11. **The card context menu is curated.** Jess chose Transform / Turn face down-up / Tap-Untap,
    Reorder, and Clipboard only. Lock/Unlock was dropped on purpose — so there is no UI path
    to unlock furniture. A feature that needs one must ask, not restore it quietly.
12. **`MtgCardShapeUtil.tsx` is a thin shell**: it declares every override and delegates each
    body to a sibling file by hook (Jess's organizational call, for navigability).

## Where it lives (`apps/tabletop/`)

| Concern | Location |
|---|---|
| Card shell (every override declared here) | `src/client/shapes/MtgCardShapeUtil.tsx` |
| Tap/untap + multi-select propagation | `cardTapClick.ts` (`handleCardClick`); pivot math `cardTap.ts` (`tapPartial`, `TAP_ANGLE`) |
| Click-to-front in graveyard and exile | `cardBringToFront.ts` (`cardDrawnAtPointer`, `bringToFrontPartial`), branched from `handleCardClick` |
| Drop/zone entry, Stack nudge, face reset, eviction | `cardZoneEntry.ts` (`handleTranslateEnd`, `evictPassengers`, `nudgeOffAnotherCard`) |
| Passenger gates and drag hooks | `cardPassengers.ts` |
| Hit test and arming | `zoneHitTest.ts` (`topmostZoneAt`, `zoneAtCardCentre`, `isInDiscardZone`, `armedZoneIdSignal`, `useIsZoneArmed`, `allDraggedCardsBelongToOwner`, `useArmedLibraryZoneId`) |
| Library-portal swallow | `cardSwallow.ts`; arming visual `LibraryPortalOverlay.tsx` via `TLComponents.InFrontOfTheCanvas` |
| Zones, counters, life counter, title | `MtgZoneShapeUtil.tsx`, `MtgCounterShapeUtil.tsx` + `MtgCounterTool.ts`, `MtgLifeCounterShapeUtil.tsx`, `MtgTitleShapeUtil.tsx` |
| Eviction spot geometry (pure) | `openSpotNearZoneEdge.ts` |
| Rendering (two-faced-cards' side of the file split) | `cardRender.tsx` |
| Stale-selection fix | `src/client/clearStaleSelectionOnPointerDown.ts` (background: `notes/RESEARCH-stale-selection-bug.md`) |
| Context menu | `src/client/CardContextMenu.tsx`; outside-click fix `closeContextMenuBeforeOutsideClick.ts` |
| Client registration | `src/client/TablePage.tsx`: `shapeUtils` (to both `useSync` and `<Tldraw>`), `tools`, `uiOverrides`, `components`, `onTldrawMount` |
| Server schema | `src/server/rooms.ts` `createTLSchema` |
| Shape types, props, migrations | `src/shared/mtg*Shape.ts` |
| Minting | `mtgCardShape()`, `zoneShape()`, `nextIndex`/`nextFurnitureIndex` in `src/server/tableFurniture.ts`; called from `cardArrival.ts`, `seatJoined.ts` |
| Server-side removal | `src/server/cardRemoval.ts` (`applyCardRemoval`) |
| Zone geometry invariant | `src/server/cardLayout.ts` (`checkZonesDisjoint`, `assertLayoutInvariants`, `MAX_SEATS`) |

## Watch points

1. **Stale selection.** tldraw's `PointingShape.onEnter` *defers* selecting a shape whose util
   defines `onClick` (the card) until pointer-up. If the drag starts first, `startTranslating`
   reselects the hit shape only when *nothing* is selected — so any leftover selection (from a
   prior drag, a right-click, or a plain click on a stock shape) gets dragged instead of the
   card under the pointer. `clearStaleSelectionOnPointerDown` clears the selection on every
   `pointer_down` whose hit shape isn't already selected. Keep it registered and keep its
   conditions; narrowing it reopens the bug for every shape type. Its own traps:
   - `editor.on('event', …)` **never sees `target: 'shape'`** for a real pointer-down — always
     `'canvas'`; `Idle` retargets internally. Find the hit shape with
     `getHitShapeOnCanvasPointerDown(editor)`, which also skips locked shapes.
   - It runs after `Editor.dispatch`, so it never fights the current gesture's own selection.
   - Controls that call `editor.markEventAsHandled(e)` never reach `dispatch`, so they're immune.
2. **`onClick` returning a change is load-bearing.** When `onClick` returns a partial,
   `PointingShape.onPointerUp` early-returns, which keeps a marquee selection alive — so the
   clicked card's partial must stay a synchronous return. Multi-select tap propagation is
   deferred with `queueMicrotask` so it lands after `onPointerUp`'s
   `markHistoryStoppingPoint` and joins the same undo entry (one Ctrl+Z). Never `setTimeout`.
   The batch re-fetches each shape, skips non-cards, skips cards in a discard zone, and skips
   cards already at the target state (rotation is a delta; a redundant ±90° corrupts free
   rotation).
3. **Rotation pivots around `x,y` (top-left), not the centre.** Writing rotation: recompute
   `x`/`y` to hold the centre fixed (`tapPartial`; the same math zeroes a dropped passenger's
   rotation). Reading a footprint: use `editor.getShapePageBounds()` — raw
   `x`/`y`/`props.w`/`h` is wrong for a tapped card.
4. **Locked shapes.** Locking gates tldraw's gesture machine (`Idle` never sends them to
   `PointingShape`; `getDraggingOverShape` filters them out as drop targets) but **not** DOM
   events inside `component()`. A locked shape with live controls (life counter, title) needs:
   (a) `pointerEvents: "all"` inline and `editor.markEventAsHandled(e)` on pointer handlers;
   (b) an always-live `<input>` must `stopPropagation()` keydowns or typing fires tool hotkeys
   (shapes using tldraw's editing state get this free); (c) **every write to its own props
   wrapped in `editor.run(fn, { ignoreShapeLock: true })`** — `updateShape(s)` silently drops
   partials on locked shapes, no error. Assert the rendered value, not "didn't throw".
5. **Registering a shape type** fails differently at each missed step:
   (1) `TLGlobalShapePropsMap` augmentation in `src/shared/` (else `BaseBoxShapeUtil` won't
   typecheck); (2) client `shapeUtils` keeps the `...defaultShapeUtils` spread (`useSync` does
   *not* fill defaults — furniture silently fails validation); (3) server `createTLSchema` keeps
   `...defaultShapeSchemas` (else the server rejects furniture and disconnects clients);
   (4) interactive `component()` content needs `pointer-events: all` — `.tl-html-container`
   is `none` and inherits, and Playwright reports "intercepts pointer events". Set it inline:
   pasted-image specs locate images by `.tl-image-container`, so a new shape reusing that class
   breaks them. (5) Replacing a stock util means filtering it out of `defaultShapeUtils` —
   `useSync` throws on a duplicate `type`; `<Tldraw>` doesn't.
6. **Props and migrations.** Every new prop on a persisted shape gets a migration step with a
   real `down`, wired both as `static override migrations` on the util and `migrations:` in
   `rooms.ts`; append, never edit a landed step. Without `down`, old-build tabs get
   `CLIENT_TOO_OLD` mid-deploy. Old tabs round-trip the prop back to its default — fine for
   telemetry-only props, not for one that drives a gesture guard. `mtg-card` props go through
   `mtgCardShape()`'s signature as a required argument so the compiler finds every mint site.
   Read `cardSource` through `cardSourceOf()`.
7. **Any drag hook makes every instance a drop target.** `getDraggingOverShape` checks only
   that hooks exist. Narrow both gates: `canReceiveNewChildrenOfType` (unlocked host,
   passenger type) and `canRemoveChildrenOfType` (default `true` for all types — omit it and
   dragging card A across card B fires `B.onDragShapesOut`). `onDragShapesOut` filters to
   `parentId === card.id` and ignores a drag moving on to another host.
8. **Passengers.** `reparentShapes` preserves *page* rotation, so a counter dropped on a tapped
   card keeps a compensating tilt — `handleDragShapesIn` zeroes it. A child's
   `onTranslateEnd` never fires when only its parent moves: drive passenger effects from the
   card's hooks. Server-side reparent math composes only the card's rotation (cards are always
   page-parented; nesting cards in a rotated frame would break it). New passenger type →
   update `PASSENGER_TYPES`, both eviction paths, and use geometry bounds (stock `note` has no
   `w`/`h`).
9. **Zone hit-testing.** `handleTranslateEnd` and `isInDiscardZone` resolve the zone at the
   card's *centre* (`zoneAtCardCentre`); arming and the swallow resolve it at the *pointer*. `topmostZoneAt` picks the greatest
   `index`, not the closest — meaningful only because zones never touch (decision 8).
   `checkZonesDisjoint` runs at module load (`assertLayoutInvariants`) and in
   `cardLayout.test.ts`; `STACK_SIZE` (1000) > `PLAYMAT_H` (952) keeps E/W seats clear of N/S;
   `playerAreaOrigin` throws past `MAX_SEATS`. Most furniture sits at negative page coords —
   don't assume positive.
10. **Zone entry is debounced on `meta.zone`.** `handleTranslateEnd` returns early when
    `zone === previousZone`; anything that must run on *every* drop goes above that line. Card
    `meta` holds only `zone`.
11. **Arming signal.** `armedZoneIdSignal` is one `computed` per `Editor` (a `WeakMap`), read
    via `use*` hooks, writing nothing to the store. It starts with
    `editor.isIn("select.translating")` — if a tldraw upgrade renames that state, arming goes
    dark with no error. Gates: command zone arms only if every selected card is that seat's
    commander; library only if every selected shape is a card owned by that seat with a
    non-null `gameCardIndex`. A new card-aware zone extends this branch shape, inside this
    signal — not a parallel one.
12. **Pre-empting `handleTranslateEnd`.** The library check in `onTranslateEnd` returns before
    `handleTranslateEnd`, so none of its side effects run — `swallowCard` calls
    `evictPassengers` itself or riders die with the card. Any new early check must re-derive
    what still applies. Never delete synchronously inside `onTranslateEnd`: tldraw
    non-null-asserts every still-settling shape in a multi-select drag (`swallowCard` defers
    with `setTimeout(0)`).
13. **Store readers see every pointer-move.** `Translating` writes `x`/`y` on each move, so a
    `store.listen()` (user or remote source) needs a per-shape debounce
    (`GENERIC_SETTLE_MS` in `usePhysicsAnnouncements.ts`), and a snapshot read
    (`stackCardCount` in `rooms.ts`) can count a card mid-drag. ShapeUtil hooks are already
    settled.
14. **Furniture paints below every card by construction.** Furniture mints use
    `nextFurnitureIndex` (a band below `"a0"`); cards use `nextIndex`. Nothing ties a type to a
    band at runtime — a new furniture mint site must call `nextFurnitureIndex`.
15. **Ghosts.** A commander mints twice in one spot: a `ghost:`-prefixed `instanceId`, locked,
    `opacity: 0.3` copy, minted first so the real card's index paints over it. The prefix keeps
    `cardArrival.ts`'s `instanceId` dedup from matching it. Locking makes it inert.
16. **Context menu.** Right-click selects the card. `DefaultContextMenu`'s `children` *replace*
    the stock content — anything not re-added is gone. tldraw's `MenuClickCapture` (not
    overridable via `TLComponents`) closes on outside click by clearing `tlmenus` directly,
    desyncing Radix's own open state so the menu never reopens; the capture-phase Escape in
    `closeContextMenuBeforeOutsideClick.ts` prevents it and must skip clicks on the menu itself.
17. **Life and damage counters.** `setValue` does both writes (its own value and, for +/−,
    the linked life counter via `takeFromLife`) inside one `ignoreShapeLock` run. Keep:
    the `movesLife` flag false for typed values (never default it true or route `commitDraft`
    through it); the fresh store read and `if (next === current) return` (typed input commits
    twice, Enter then blur); `markHistoryStoppingPoint` (else presses merge into one undo).
    `lifeCounterId` is a validated, migrated prop — not `meta`, not parsed from an id. Sync is
    last-writer-wins: simultaneous presses can lose one.
18. **Animation and overlays.** `editor.animateShapes` tweens only `x`/`y`/`rotation`/`opacity`;
    tweening a custom prop needs `getInterpolatedProps` (the card has it for `w`/`h`). A visual
    that must sit above opaque content layered on a zone (the library's card-back image) goes
    in `TLComponents.InFrontOfTheCanvas` in viewport space, not `component()`.
19. **Clipboard.** Ctrl+C never reaches `overrides.actions.copy`; tldraw handles it with a
    bubble-phase document `copy` listener. Intercepting it takes a capture-phase listener on
    `window`.
20. **tldraw upgrades** can change `PointingShape`/`Translating`/`Idle` internals without a
    major version. Re-read those files, then run the tripwires: `verify-drag-identity`,
    `verify-click-then-drag-selection`, `verify-multi-untap` (undo coalescing),
    `verify-zone-armed` (`"select.translating"`), `verify-counter`, `verify-note`,
    `verify-life-counter`, `verify-rightclick-reopen`, `verify-graveyard-front`.
21. **Click in a discard zone raises; it never taps.** A card whose centre is in a graveyard or
    exile goes to the front for anyone who clicks it; only that card rises, even in a
    multi-select. Keep:
    - `isInDiscardZone` reading position, not `meta.zone`: discards mint with `meta: {}`, and
      paste copies a stale zone.
    - `bringToFrontPartial` always returning a partial, `{id, type}` for a card already in front,
      so a marquee survives (watch point **`onClick` returning a change**) and the `index` write
      lands after the history mark. `editor.bringToFront` does neither.
    - `cardDrawnAtPointer`'s zero margin. tldraw's click resolves with `getHitTestMargin()`,
      3/zoom, about 13 page units at table zoom; a pile's strips are 6, so without it a strip
      click raises a card higher up the pile.
    Context-menu Tap/Untap still works here and is the only in-zone untap: a card tapped on the
    battlefield stays tapped on entering the zone.

## How tests observe it

Specs live in `apps/tabletop/test/verification/`; pure seams in `apps/tabletop/test/`
(`openSpotNearZoneEdge`, `cardLayout`, `furnitureZOrder`, `seatJoined`, `cardRemoval`).

- **Selection has no DOM.** `.tl-selected` matches nothing — tldraw paints selection on a
  canvas overlay, so a locator on it always passes. Proxy: press `ArrowRight` and assert the
  shape moved. After clicking a DOM control inside a shape, refocus first:
  `page.locator(".tl-container").evaluate(el => el.focus())`.
- **Tapped** = bounding box wider than tall (portrait cards).
- **Z-order** = inline `z-index` on the outer `.tl-shape[data-shape-id="shape:card-<id>"]`.
  `#shape:card-<id>` is the inner `HTMLContainer`, which has none.
- **A card stays selected after a drag**, so a click within a few screen px of its edge lands on
  tldraw's resize handle and `onClick` never fires. Click 10 px in (`verify-graveyard-front`).
- **Wait ~500 ms** after creating a shape or finishing a marquee before the next press at the
  same point, or tldraw reads a double-click.
- **Marquee** by brushing from a point over locked furniture (locked shapes start a brush).
  `helpers.ts` holds `marqueeSelect`, `discardCard`, `isTapped`, `expectTapped`, and
  `runningAnimationDurations`.
- `.nth()` on shape locators is paint order, which changes on reparent — drag from known points.
- tldraw culls off-viewport shapes; keep the whole table in view (the camera zooms once at
  mount and never moves on its own — keep it that way, or coordinate specs flake).
- Stale-selection regressions must not clean up selection in the test, or they prove the test,
  not the product.
- Focusing a custom editing input needs `setTimeout(0)` in the `isEditing` effect; `autoFocus`
  loses to tldraw's end-of-gesture focus handling.
