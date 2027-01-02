---
name: tabletop-shape-mechanics
kind: capability
---

# Tabletop Shape Mechanics — a Tabletop capability owner

## The Charge

**Every gesture acts on the shape under the pointer.** Click, drag, drop, right-click: the card the player touched is the card
that taps, moves, or opens a menu, and it lands where the pointer let go. tldraw's `SelectTool` state machine has edge cases
that break this silently; this owner knows them and checks new features against them.

Territory: the `ShapeUtil`s and tools under `apps/tabletop/src/client/shapes/`, selection, hit-testing, zone detection and
arming, passengers (counters and notes riding cards), the library-portal swallow, ghosts, the card context menu's mechanics,
locked shapes that host live controls (life counter, title), and the gestures of `/tt/`.

Not this owner: which face or image a card shows (`two-faced-cards`); colours, glows, fonts (`fleet-design-language`); where
furniture and arrivals are placed (`apps/tabletop/DESIGN.md` → Geometry); what telemetry gets announced (`fleet-is-observable`).

## Standing decisions — do not reopen

1. **Work with tldraw's state machine through public hooks; never patch `node_modules`.**
   Its surprises: `Idle.ts`, `PointingShape.ts`, `Translating.ts` in `node_modules/tldraw/src/lib/tools/SelectTool/childStates/`.
2. **Stale selection is fixed in one place**: `clearStaleSelectionOnPointerDown`. No per-shape `onTranslateEnd` clears,
   no clears in menu `commit()`s, no `SelectionClearing*` subclasses. See watch point **Stale selection**.
3. **A multi-select drag has one destination.** Arming is keyed on the pointer (`editor.inputs.currentPagePoint`), never
   one zone per selected card. Gated zones arm only if *every* selected shape qualifies.
4. **Furniture is locked and has no interaction hooks.** `mtg-zone`, the stock `image` backgrounds, and commander ghosts mint
   `isLocked: true`. Zone detection lives on the card's `onTranslateEnd`: locked shapes are never drop targets.
5. **Passenger attachment *is* tldraw parenting**, with no prop for it. `PASSENGER_TYPES` (`passengerTypes.ts`): `mtg-counter`, `note`.
6. **The Stack does not evict passengers**; graveyard, exile and library do (`NON_BATTLEFIELD_ZONES`), and so does a
   commander's snap onto its ghost. The command zone is not in that set: a card that fails the snap's gate keeps its riders.
7. **Two passenger-eviction implementations, not shared.** Client `evictPassengers` (`cardZoneEntry.ts`) finds open spots near
   a zone's edge; server `applyCardRemoval` (`src/server/cardRemoval.ts`, no `Editor`) reparents in place as the card leaves
   the table. Change one, change the other.
8. **Zone boxes never touch.** Every pair of zone AABBs, across all four seats and the Stack,
   keeps at least `GAP` (20) apart (`src/server/cardLayout.ts`, which lays out both tabletops).
9. **tldraw's swallow is send-then-commit.** The card is deleted once the Spine accepts `card.returned`; on failure it animates back.
10. **Typing a counter value means "make this say this number now"**. On a damage
    counter, only +/− presses move the linked life counter; a typed value never does.
11. **The card context menu is curated**: Transform / Turn face down-up / Tap-Untap, Reorder, and Clipboard only. Lock/Unlock
    is absent on purpose: no UI path unlocks furniture. A feature that needs one must ask, not restore it quietly.

## Where it lives (`apps/tabletop/`)

| Concern | Location |
|---|---|
| Card shell (every override declared here, each delegating to a sibling file) | `src/client/shapes/MtgCardShapeUtil.tsx` |
| Tap/untap + multi-select propagation | `cardTapClick.ts` (`handleCardClick`); pivot math `cardTap.ts` (`tapPartial`, `hostCenterInPassengerFrame`); the swing, for both tabletops, `src/client/tapSwing.ts` (`playTapSwing`; no tldraw import) |
| Click-to-front in graveyard and exile | `cardBringToFront.ts` (`cardDrawnAtPointer`, `bringToFrontPartial`), branched from `handleCardClick` |
| Drop/zone entry, turning upright, Stack nudge, face reset, eviction | `cardZoneEntry.ts` (`handleTranslateEnd`, `evictPassengers`, `nudgeOffAnotherCard`); spot geometry (pure) `openSpotNearZoneEdge.ts` |
| Commander snap onto its ghost | `cardCommandZoneSnap.ts` (`commanderSnapPartial`) |
| Passenger gates and drag hooks | `cardPassengers.ts` |
| Hit test and arming | `zoneHitTest.ts` (`topmostZoneAt`, `zoneAtCardCentre`, `isDiscardZone`, `isInDiscardZone`, `armedZoneIdSignal`, `useIsZoneArmed`, `allDraggedCardsBelongToOwner`, `allDraggedCardsAreOwnersCommander`, `useArmedLibraryZoneId`) |
| Library-portal swallow | `cardSwallow.ts`; its length and turns, for both tabletops, `src/client/swirl.ts` (no tldraw import); arming visual `LibraryPortalOverlay.tsx` via `TLComponents.InFrontOfTheCanvas` |
| Zones, counters, life counter, title | `MtgZoneShapeUtil.tsx`, `MtgCounterShapeUtil.tsx` + `MtgCounterTool.ts`, `MtgLifeCounterShapeUtil.tsx`, `MtgTitleShapeUtil.tsx` |
| Stale-selection fix | `src/client/clearStaleSelectionOnPointerDown.ts` (background: `notes/RESEARCH-stale-selection-bug.md`) |
| Context menu | `src/client/CardContextMenu.tsx`; outside-click fix `closeContextMenuBeforeOutsideClick.ts` |
| Client registration | `src/client/TablePage.tsx`: `shapeUtils` (to both `useSync` and `<Tldraw>`), `tools`, `uiOverrides`, `components`, `onTldrawMount` |
| Server schema | `src/server/rooms.ts` `createTLSchema` |
| Shape types, props, migrations, card and ghost shape ids | `src/shared/mtg*Shape.ts` |
| Minting | `mtgCardShape()`, `zoneShape()`, `nextIndex`/`nextFurnitureIndex` in `src/server/tableFurniture.ts`; called from `cardArrival.ts`, `seatJoined.ts` |

## Watch points

1. **Stale selection.** tldraw's `PointingShape.onEnter` *defers* selecting a shape whose util defines `onClick` (the card)
   until pointer-up. If the drag starts first, `startTranslating` reselects the hit shape only when *nothing* is selected, so
   any leftover selection (a prior drag, a right-click, a click on a stock shape) gets dragged instead of the card under the
   pointer. `clearStaleSelectionOnPointerDown` clears the selection on every `pointer_down` whose hit shape isn't already
   selected. Keep it registered and keep its conditions; narrowing it reopens the bug for every shape type. Its own traps:
   - `editor.on('event', …)` **never sees `target: 'shape'`** for a real pointer-down, always `'canvas'`; `Idle` retargets
     internally. Find the hit shape with `getHitShapeOnCanvasPointerDown(editor)`, which also skips locked shapes.
   - Controls that call `editor.markEventAsHandled(e)` never reach `dispatch`, so they're immune.
2. **`onClick` returning a change is load-bearing.** When `onClick` returns a partial, `PointingShape.onPointerUp`
   early-returns, which keeps a marquee selection alive — so the clicked card's partial must stay a synchronous return.
   Multi-select tap propagation is deferred with `queueMicrotask` so it lands after `onPointerUp`'s `markHistoryStoppingPoint`
   and joins the same undo entry (one Ctrl+Z). Never `setTimeout`. The batch re-fetches each shape, skips non-cards, skips
   cards in a discard zone, and skips cards already at the target state (rotation is a delta; a redundant ±90° corrupts free
   rotation).
3. **Rotation pivots around `x,y` (top-left), not the centre.** Writing rotation: recompute `x`/`y` to hold the centre fixed
   (`tapPartial`; the same math zeroes a dropped passenger's rotation). Reading a footprint: use
   `editor.getShapePageBounds()` — raw `x`/`y`/`props.w`/`h` is wrong for a tapped card.
4. **Locked shapes.** Locking gates tldraw's gesture machine (`Idle` never sends them to `PointingShape`;
   `getDraggingOverShape` filters them out as drop targets) but **not** DOM events inside `component()`. A locked shape with
   live controls (life counter, title) needs: (a) `pointerEvents: "all"` inline and `editor.markEventAsHandled(e)` on pointer
   handlers; (b) an always-live `<input>` must `stopPropagation()` keydowns or typing fires tool hotkeys (shapes using
   tldraw's editing state get this free); (c) **every write to its own props wrapped in
   `editor.run(fn, { ignoreShapeLock: true })`** — `updateShape(s)` silently drops partials on locked shapes, no error. Assert the rendered value, not "didn't
   throw".
5. **Registering a shape type** fails differently at each missed step: (1) client `shapeUtils` keeps the
   `...defaultShapeUtils` spread (`useSync` does *not* fill defaults: furniture silently fails validation); (2) server
   `createTLSchema` keeps `...defaultShapeSchemas` (else it rejects furniture and disconnects clients); (3) interactive
   `component()` content needs inline `pointer-events: all`, since `.tl-html-container` is `none` and inherits; pasted-image
   specs locate `.tl-image-container`, so don't reuse that class. (4) Replacing a stock util means filtering it out of
   `defaultShapeUtils`: `useSync` throws on a duplicate `type`; `<Tldraw>` doesn't.
6. **Props and migrations.** Every new prop on a persisted shape gets an appended migration step with a real `down` (without
   it, old tabs get `CLIENT_TOO_OLD` mid-deploy), wired both as `static override migrations` on the util and `migrations:`
   in `rooms.ts`. Old tabs round-trip the prop to its default — fine for telemetry, not for a gesture guard. `mtg-card`
   props go through `mtgCardShape()`'s signature as a required argument so the compiler finds every mint site. Read
   `cardSource` through `cardSourceOf()`.
7. **Any drag hook makes every instance a drop target.** `getDraggingOverShape` checks only that hooks exist. Narrow both
   gates: `canReceiveNewChildrenOfType` (unlocked host, passenger type) and `canRemoveChildrenOfType` (default `true` for all
   types — omit it and dragging card A across card B fires `B.onDragShapesOut`). `onDragShapesOut` filters to
   `parentId === card.id` and ignores a drag moving on to another host.
8. **Passengers.** `reparentShapes` preserves *page* rotation, so a counter dropped on a tapped card keeps a compensating tilt
   — `handleDragShapesIn` zeroes it, at the drop only: a hosted counter can be rotated after landing, so its local rotation
   can be nonzero. Its tap swing is one rotation about `hostCenterInPassengerFrame`, and only when the same host flipped (deps
   `[hostId, hostTapped]`): a drag straight from an untapped to a tapped card flips `hostTapped` with no tap, so a host change
   cancels any running swing. A child's `onTranslateEnd` never fires when only its parent moves: drive passenger effects from
   the card's hooks. `applyCardRemoval` moves riders to `card.parentId`, composing only the card's rotation. Cards mint
   page-parented but needn't stay so: the toolbar's frame tool reparents a card it encloses, so client position writes go
   through parent space. New passenger type → update `PASSENGER_TYPES`, both eviction paths, and use geometry bounds (stock
   `note` has no `w`/`h`).
9. **Zone hit-testing.** `handleTranslateEnd` and `isInDiscardZone` resolve the zone at the card's *centre*
   (`zoneAtCardCentre`); arming, the swallow and the commander snap resolve it at the *pointer*, so the two can disagree on
   one drop. `topmostZoneAt` picks the greatest `index`, not the closest: meaningful only because zones never touch
   (`assertLayoutInvariants`, at module load).
10. **Zone entry is debounced on `meta.zone`.** `handleTranslateEnd` returns early when `zone === previousZone`; anything
    that must run on *every* drop goes above that line or pre-empts it, as the commander snap does. Card `meta` holds only
    `zone`. Keep:
    - **A tapped card turns upright on entering a graveyard or exile**, about its middle. The untap (`tapPartial`) is in the
      partial that sets `meta.zone`, so one undo reverts both. Eviction runs first, with the card still tapped in the store:
      `evictPassengers` takes `{ turnsUpright }` to keep riders clear of the upright box.
    - A card minted inside a discard zone needs `meta.zone` (discards mint with `"graveyard"`), or its first nudge enters.
    - `meta.zone` is a kind with no seat: one graveyard to another is no entry here, but is on `/tt/` (`sameZone`).
11. **Arming signal.** `armedZoneIdSignal` is one `computed` per `Editor` (a `WeakMap`), read via `use*` hooks, writing
    nothing to the store. It starts with `editor.isIn("select.translating")` — if a tldraw upgrade renames that state, arming
    goes dark with no error. Gates: command zone arms only if every selected card is that seat's commander; library only if
    every selected shape is a card owned by that seat with a non-null `gameCardIndex`. A new card-aware zone extends this
    branch shape, inside this signal — not a parallel one.
12. **Pre-empting `handleTranslateEnd`.** `onTranslateEnd` tries the pointer zones first; a hit returns before
    `handleTranslateEnd`, so none of its side effects run. `swallowCard` calls `evictPassengers` itself or riders die with
    the card. `commanderSnapPartial` calls it too, against the pointer's zone, on every snap (no `meta.zone` debounce to
    pass; a centre over a neighbouring zone runs none of that zone's effects), and sets `meta.zone` itself. Any new early
    check must re-derive what still applies. Keep:
    - Pointer zones only inside `select.translating`. `onTranslateEnd` also fires from `nudgeShapes` and align/distribute
      (`getChangesToTranslateShape`), where the parked pointer means nothing; those get only `handleTranslateEnd`.
    - No synchronous delete inside `onTranslateEnd`: tldraw non-null-asserts every still-settling shape in a multi-select
      drag (`swallowCard` defers with `setTimeout(0)`).
13. **Store readers see every pointer-move.** `Translating` writes `x`/`y` on each move, so a `store.listen()` needs a
    per-shape debounce (`GENERIC_SETTLE_MS` in `usePhysicsAnnouncements.ts`), and a snapshot read (`stackCardCount` in
    `rooms.ts`) can count a card mid-drag. ShapeUtil hooks are settled.
14. **Furniture paints below every card.** Furniture mints use `nextFurnitureIndex` (a band below `"a0"`), cards `nextIndex`.
    Nothing enforces it: a new furniture mint site must call the first.
15. **Ghosts.** A commander mints twice in one spot: a `ghost:`-prefixed `instanceId`, locked, `opacity: 0.3` copy, minted
    first so the real card's index paints over it. The prefix keeps `cardArrival.ts`'s `instanceId` dedup from matching it.
    Locking makes it inert. `commanderSnapPartial` shares the arming gate, so a lit zone means a snap, except for an alt-drag
    clone: fresh shape id, copied props, refused by the `cardShapeId(instanceId)` check. The snap lands a card out of play:
    the ghost's `w`/`h`, upright, untapped, `face: "front"`, `faceDown: false`, riders evicted. Mint and look up through
    `cardShapeId`/`commanderGhostShapeId`.
16. **Context menu on `/t/`.** Right-click selects the card. `DefaultContextMenu`'s `children` *replace* the stock content:
    anything not re-added is gone. tldraw's `MenuClickCapture` (not overridable) closes on outside click by clearing
    `tlmenus`, desyncing Radix so the menu never reopens; the capture-phase Escape in `closeContextMenuBeforeOutsideClick.ts`
    prevents it and must skip clicks on the menu itself.
17. **Life and damage counters.** `setValue` does both writes (its own value and, for +/−, the linked life counter via
    `takeFromLife`) inside one `ignoreShapeLock` run. Keep: the `movesLife` flag false for typed values (never default it
    true or route `commitDraft` through it); the fresh store read and `if (next === current) return` (typed input commits
    twice, Enter then blur); `markHistoryStoppingPoint` (else presses merge into one undo). `lifeCounterId` is a validated,
    migrated prop — not `meta`, not parsed from an id.
18. **Animation and overlays.** `editor.animateShapes` tweens only `x`/`y`/`rotation`/`opacity`; tweening a custom prop needs
    `getInterpolatedProps` (the card has it for `w`/`h`). A visual above a zone's opaque content goes in
    `TLComponents.InFrontOfTheCanvas` in viewport space, not `component()`.
19. **Clipboard.** Ctrl+C never reaches `overrides.actions.copy`; tldraw handles it with a bubble-phase document `copy`
    listener. Intercept with a capture-phase one on `window`.
20. **tldraw upgrades** can change `PointingShape`/`Translating`/`Idle` internals without a major version. Re-read those
    files, then run the tripwires: `verify-drag-identity`, `verify-click-then-drag-selection`, `verify-multi-untap` (undo
    coalescing), `verify-zone-armed` (`"select.translating"`), `verify-counter`, `verify-note`, `verify-life-counter`,
    `verify-rightclick-reopen`, `verify-graveyard-front`, `verify-commander-snap` (the same string).
21. **Click in a discard zone raises; it never taps.** A card whose centre is in a graveyard or exile goes to the front for
    anyone who clicks it; only that card rises, even in a multi-select. Keep:
    - `isInDiscardZone` reading position, not `meta.zone`: paste copies a stale zone.
    - `bringToFrontPartial` always returning a partial, `{id, type}` for a card already in front, so a marquee survives
      (watch point **`onClick` returning a change**) and the `index` write lands after the history mark.
      `editor.bringToFront` does neither.
    - `cardDrawnAtPointer`'s zero margin. tldraw's click margin is about 13 page units at table zoom; a pile's strips are 6,
      so without it a strip click raises a card higher up the pile.
    - A card tapped there, from the context menu, stays tapped through clicks and nudges until the menu untaps it.
22. **The swallow lives in one tab.** Its shrink and fade are store writes, and its delete goes by shape id, which the card's
    next arrival reuses. What goes wrong: `test/sync/FINDINGS.md`, pinned in `spineHears.test.ts`. Run it on swallow changes.
23. **Two tabletops.** `/tt/<name>` (`src/{shared,server,client}/sharedTabletop/`) has no tldraw and its own drag
    (`useDrag.ts`, `hold.ts`); the swallow's gate must match its `whatADropMeans`. Keep: the container, not
    the card, captures the pointer; card elements keep their DOM order.
    - **A returned card is departing** (`Table.departing`) until the Spine answers: out of `cards`, so no action finds it, and
      drawn with no `data-card` and no pointer events. It's keyed by instance id, but match the *arrival* (`departingCard`): a late
      answer for an old arrival must do nothing. Whatever puts a card in `cards`, or takes it back, clears it from `departing`.
    - **The pointer decides the zone there**, for moves as for returns (`/t/` uses the centre: watch point **Zone
      hit-testing**). `zoneFor` decides it and `Card.zone` remembers it. Never work a zone out from `at`: a card held
      by its corner can hang outside its zone. A seat joining leaves cards' zones alone. A return the Spine refuses
      puts the card on bare table near its library, zone null. `clearSpotNear` (`cardLayout.ts`) keeps it `GAP` from the Stack and every zone of
      all four places, tapped or not, and upright from the name lines. `clearSpotsNear` makes that a row of ten, leading away
      from the table's middle. `placeForARefusedCard` goes past the last card there, not into a gap, where it could hide its neighbour.
    - **`landed` (`table.ts`) turns a tapped card upright** on entering a graveyard or exile, inside the move, so every tab and the
      server agree with no second action. A change to what an action does to the table raises `PROTOCOL_VERSION`.
24. **A held card on `/tt/`** is its holder's: nobody else can press it, open its menu, or act on it. It shows in the others'
    tabs at the holder's pointer plus `grab`; the table changes only at the drop.
    - `heldCard` (`protocol.ts`) is the one reading of a hold, by *arrival* and `from`, where the card lay when picked up: once it
      moves, every hold on it is over. `handWith` says whose hand has a card, for server and client. Don't test either another way.
    - The server gives a card to the first hand it hears of (`mayHold`), so a drag's first step is said at once. The loser's hand,
      dragging or only pressed, empties in the *render* (`useDrag.ts`); an effect would leave it there a frame too long.
    - **A drop counts only from the hand that holds the card**: the server refuses any other move or return (`isInTheHandOf`). So
      it must hear of the hold first. A flick, a drag only at its release, calls `pointAt` before `drop`.
    - No hold may outlive its player: a drop, let-go, hang-up or 20 s of silence ends it. Each ping says the cursor again. The tab
      empties its own hand as it loses the connection (`loseTheLine`), for good, and can hold no card until it's welcomed.
    - A tab can dial again before the server sees the old connection die. The new session takes over the hand (`takeOverTheHand`)
      *before* the old one ends, and the tab sends its waiting acts *before* its cursor: else the resent drop is refused, or the card
      jumps back. Only that one hand passes on: a second card dropped on the dead connection is refused. Taps and turns need no hand.
    - `drop()` sends the act, *then* the empty-handed cursor; reversed, the card jumps back first. A let-go says so at
      once. Both cancel the waiting throttled message. Mid-drag, only the holding pointer feeds the cursor; a pan or zoom resends it.
25. **A click on `/tt/`** is a press let go before it became a drag. `whatAClickMeans` (`table.ts`) goes by `Card.zone`, not the
    card's middle: in a graveyard or exile the card comes to the front; anywhere else it taps or untaps. Keep:
    - It reads the card *as pressed*, and the action states the `tapped` wanted, never a toggle, so two players clicking at once
      don't undo each other. `choose` (`tableClient.ts`; `click` goes through it) re-checks `heldCard` against its own table: React may lag.
    - An act that changes nothing (`whyNothingChanges`) isn't sent; the server refuses one that arrives, with no event.
    - A tap, transform or turn leaves the order of the cards alone. None of them, nor a raise, ends a hold. A raise is `z-index` only; the DOM order stays.
    - The `data-card` element turns at once, and is the hit area. The element inside it swings, with `pointer-events: none`, or the
      hit area would swing too. It swings only when `tapped` changes within one arrival: never on mount or for a replayed card.
26. **The card menu on `/tt/`** (`CardMenu.tsx`, `useCardMenu.ts`, pure `menuItems.ts`) opens from `useDrag.ts`: by right-click, or
    by a finger held still for `LONG_PRESS_MS`. Nothing opens it from the keyboard: cards take no focus. Keep:
    - It's a sibling of the surface, so its presses never reach the drag handlers, and its wheel never pans. `TableStatus` is one too:
      its notices take no pointer events, or they'd block the card or menu item beneath. Reload is a modal `<dialog>` over it all.
    - Opening it ends the press, so the release is no click. A press on the surface closes it and does nothing else. No menu mid-drag.
    - Touch has its own timer, and the browser's `contextmenu` for a finger is prevented; a drag or a second finger stops the timer.
    - What an item does is fixed at `pointerdown`, so another player's transform before the release isn't undone. Only a press begun
      in the menu chooses, or the finger that opened it would. Item ids stay while labels change, so press and release share a button.
    - It closes when its card moves or leaves (`heldCard`), is in another's hand, or the view changes. It follows a tap or turn.
      A right-click on a card in another's hand opens nothing, the browser's menu included.
    - A new kind of action must say whether it ends a hold: `ENDS_A_HOLD` in `test/sync/sharedTabletop/hands.ts`.
    - Untested: a real iPhone or Android. `verify-shared-tabletop.spec.ts` sends Chromium touch events over CDP.

## How tests observe it

Specs live in `apps/tabletop/test/verification/`; pure seams in `apps/tabletop/test/`.

- **Selection has no DOM.** `.tl-selected` matches nothing — tldraw paints selection on a
  canvas overlay, so a locator on it always passes. Proxy: press `ArrowRight` and assert the
  shape moved. After clicking a DOM control inside a shape, refocus first:
  `page.locator(".tl-container").evaluate(el => el.focus())`.
- **Tapped** = bounding box wider than tall (portrait cards).
- **Z-order** = inline `z-index` on the outer `.tl-shape[data-shape-id="shape:card-<id>"]`.
  `#shape:card-<id>` is the inner `HTMLContainer`, which has none.
- **A card stays selected after a drag**, so a click within a few screen px of its edge lands on
  tldraw's resize handle and `onClick` never fires. Click 10 px in (`verify-graveyard-front`).
- **Wait ~500 ms** after a shape create or marquee before re-pressing there (else a double-click), 200 ms for an evicted counter to settle.
- **Marquee** by brushing from a point over locked furniture (locked shapes start a brush), but
  never the title bar: its input takes the pointer, no brush starts, and the old selection stays.
- `.nth()` on shape locators is paint order, which changes on reparent — drag from known points.
- tldraw culls off-viewport shapes: keep the table in view, and never move the camera after mount.
- Stale-selection regressions must not clean up selection in the test.
- Focusing a custom editing input needs `setTimeout(0)` in `isEditing`; `autoFocus` loses to tldraw.
