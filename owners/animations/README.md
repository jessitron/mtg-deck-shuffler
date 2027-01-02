---
name: animations
kind: feature
---

# Animations — a feature owner (Shuffler, plus the Tabletop's tap and return swirl)

## The Charge

**When a card moves, the player sees it move.** HTMX swaps replace the DOM instantly; without
animation a player has to reconstruct what changed. New players need this most.

**Animations are declarative and know only their own box.** CSS `@keyframes` and
`transition` on the Shuffler; on the Tabletop, WAAPI `element.animate()` from known state, and CSS
for an endless turn. No animation library (no GreenSock, no View Transitions, no FLIP). An entrance
runs from an offset back to the element's own resting position, never to a sibling's position.

So **moving an animated element around the page cannot break its animation.** Check its **own box**
(display type, transform context, `overflow` on a new ancestor) and the **selectors / ids** that reach it.

## Inventory

All Shuffler paths are under `apps/shuffler/`.

| Animation | Element / class | Duration | How it's triggered |
|---|---|---|---|
| Card slide (hand reorder) | `.card-moved-left` / `-right` on `.card-container` | 0.5s ease-out | `WhatHappened.movedLeft/Right` |
| Card drop | `.dropped-from-left` / `-right` on `.card-container` | 0.5s ease-out | `WhatHappened.dropppedFromLeft/Right` |
| Library shuffle | `.shuffling` on `.library-stack` (animates `.library-card-back`) | 1.5s | `WhatHappened.shuffling` from `shuffle()` and `mulligan()` |
| Card flip | `.card-flipped` on `.flip-container-outer` | 0.8s `transition` | server re-render + htmx settle (see Mechanisms) |
| Deck tile fade-in | `.precon-tile` `fadeInTile`, staggered by `--animation-order` | 0.4s | page load; suppressed by `.search-active` (`deck-selection.js`) |
| Tap / untap, `/t/` | `.tl-image-container` in `CardFace` (`cardRender.tsx`) | 0.5s ease-out | `props.tapped` changing |
| Tap / untap, `/tt/` | inner div of `CardOnTheTable` (`SharedTabletopPage.tsx`) | 0.5s ease-out | `card.tapped` changing within one `arrival` |
| Hosted counter rides the tap | counter's `.tl-image-container` (`MtgCounterShapeUtil.tsx`) | 0.5s ease-out | same host's `props.tapped` changing |
| Return swirl, `/t/` | `swallowCard()` in `shapes/cardSwallow.ts`, tldraw `animateShapes` | 0.5s, two turns | a card dropped on its library |
| Return swirl, `/tt/` | `DepartingCards.tsx`: `playSwirlIn()`, then `playGoing()` | 0.5s in, 0.25s away | a card enters, then leaves, `table.departing` |
| Waiting turn, `/tt/` | `[data-turning]` in `DepartingCards.tsx`, CSS `PORTAL_TURN` | 1.6s linear infinite | until the Spine has heard the return |
| Library portal | `LibraryPortalOverlay.tsx` (`/t/`), `PortalDisc` in `ZonePicture.tsx` (`/tt/`) | 1.6s infinite | a card dragged over a library; on `/tt/`, also under waiting cards |

Keyframes live in `public/game.css` and `public/deck-selection.css`; the flip `transition`
lives in **both** `public/game.css` and `public/prepare.css`. Cite CSS by selector.

## Mechanisms

1. **Server-driven entrance (`WhatHappened`).** A `GameState` method returns `WhatHappened`
   (`src/GameState.ts`); the route renders with it; `getAnimationClassHelper()` in
   `src/view/common/shared-components.ts` maps it to a class on `formatCardContainer()`;
   `formatLibraryStack()` adds `.shuffling`. The new HTML arrives already classed and the
   browser animates on insert. Entrance-only.
2. **Server re-render + htmx settle (the flip).** `formatFlippingContainer()` renders
   `.card-flipped` server-side. The transition plays because htmx's settle phase copies the
   *old* element's attributes onto the new element with the **same `id`**, then swaps in the
   new classes ~20ms later. The `id="card-N-outer-flip-container"` on `.flip-container-outer`
   is what makes the flip animate rather than snap.
3. **Prop-derived local catch-up (Tabletop, both tables).** The card's element lands at its new
   angle at once. When `tapped` changes, a `useLayoutEffect` calls `playTapSwing()`
   (`rotate(∓90deg) → rotate(0)`) on an inner element, so other players' tabs animate with no
   extra work. `playTapSwing()` and `TAP_ANGLE` live in `apps/tabletop/src/client/tapSwing.ts`,
   the one definition; keep tldraw out of it.
   - **`/t/` (tldraw):** one synced write of `props.tapped` plus `shape.rotation` ±90°
     (`tapPartial()` in `shapes/cardTap.ts`, centre-preserving `Vec.Rot` math); undo swings too.
     Drops write it too: `commanderSnapPartial()` lands a tapped commander upright on its ghost.
   - **`/tt/`:** the `data-card` element turns in CSS; `useTapSwing` swings the div inside it.
   - **Entering a graveyard or exile untaps, on both:** one swing as the card lands, in every tab.
     A nudge within the zone plays none. `/t/`: `handleTranslateEnd()` (`cardZoneEntry.ts`) merges
     `tapPartial(current, false)` into its one write. `/tt/`: `landed()` (`table.ts`), in `apply`.
4. **Return swirl (`/tt/`).** `departures.ts`, outside React, sees every table the client shows and
   keeps a card until its swirl is over, since the Spine often answers before the card is in.
   `apps/tabletop/src/client/swirl.ts` holds the time and turns both tables use; keep tldraw out of it.

## Standing decisions — do not reopen

1. **No exit animations on the Shuffler.** All game actions use immediate `hx-swap` with no `swap:` delay: a JS
   class plus a swap delay doesn't work. A future exit animation needs a new approach.
2. **The flip is not a `WhatHappened` field and not JS-timed.** Both were tried and reverted.
3. **The Tabletop tap is not FLIP.** FLIP's banned part is *measuring* an unknown delta at
   runtime. ±90° is a constant known from the state change, and the counter's pivot is
   computed — never `getBoundingClientRect` before/after.
4. **No CSS-only tap rotation on `/t/`.** Rotating only inside the component leaves tldraw's
   hit-test box, selection indicator and resize handles portrait while the card draws landscape.
   Nor `getGeometry()` (resize gets a swapped frame) or `editor.animateShapes()` (synced writes per frame).
5. **Tap is 0.5s ease-out** on both tables, like the Shuffler's slides: it happens often mid-turn.
   **Under reduced motion, a card returned on `/tt/` never moves**: no way in, no turn, no shrink.
   It lies upright at half size until the Spine has heard, then is gone at once; a fast answer shows
   it for a blink. Every `/tt/` portal is still. The tap swing plays (undecided): both tables or neither.
6. **Tap is a plain click, except on a card centred in a graveyard or exile, where click
   raises** (`onClick` → `handleCardClick` in `cardTapClick.ts`). tldraw's rotate handle and
   `onRotate*` hooks stay reserved for free rotation, so a 90° tap and a free 90° rotate never
   become ambiguous. Tap is never read back out of an angle. On `/tt/` the card's `zone`
   decides, not its centre (`whatAClickMeans`).
7. **`dropppedFromLeft/Right` keeps its three p's.**
8. **Refused drop zones get native feedback only**: the browser's no-drop cursor. Don't add a
   "rejected" style without a design decision. Only the hovered zone gets `.drag-over` —
   lighting its overlapping twin too would double the colour.

## Watch points

1. **`WhatHappened` ⇔ `getAnimationClassHelper()` ⇔ CSS ⇔ `game.js`.** A new or renamed
   field or class must change all four. `handleDragStart` in `public/game.js` strips
   `card-moved-*`/`dropped-from-*` by name (they flicker on drop otherwise) — a new
   card-motion class needs adding there.
2. **The flip needs its ids and its DOM shape.** `.flip-container-with-button >
   .flip-container-outer > .flip-container-inner > img.two-sided-back, img.two-sided-front`.
   Changing the outer id, or regenerating it differently per render, makes the flip snap.
   Any flip CSS change in `game.css` must be mirrored in `prepare.css`. DOM and swap targets
   are co-owned with `owners/two-faced-cards/`.
3. **State that must survive a swap lives on a node htmx never swaps.** The settle phase
   reverts classes added to swapped-in elements during `htmx:afterSwap` — silently, within a
   few hundred ms. Anchor such state on `document.body`: `body.game-menu-open` (JS-toggled),
   `body.dev-mode` (server-rendered from a cookie, zero JS). A *property* set in `afterSwap` holds.
4. **`evt.detail.elt` inside `htmx:afterSettle` is not the clicked element** — htmx sets it
   to whichever element is settling. Capture the trigger on `htmx:configRequest` and carry a
   stable selector forward (`public/table-look-focus.js` is the pattern).
5. **`.hand-slot` must never become a stacking context.** Each card sits in a `.hand-slot`
   (`position: relative` only) with absolute twin zones `.hand-drop-zone-before` /
   `-after` (`z-index: 10`, ±45px). A `transform`, `opacity < 1`, `filter`, `z-index` or
   `isolation` on the slot traps the zones under the next card. Animate `.card-container` instead.
6. **Nothing once-per-hand goes in flex flow inside `.hand-cards`.** It skews the wrapped rows.
7. **Twin zones share a `data-hand-position`**, so a selector on it matches two overlapping
   elements, and Playwright stalls dragging onto the covered one. Target `-before` or `-after`.
8. **No-op refusal is numeric.** `isDropBesideDraggedCard()` (in `handleDragOver` and again in
   `handleDrop`) must stay true only for a numeric position, or the hand-symbol loses its drops.
9. **The hand-symbol has no server state.** `handleDragStart`/`handleDrop` check
   `HAND_SYMBOL_SENTINEL` **first**; the drop is a DOM move beside the zone's `.hand-slot` (never
   inside it) plus a `sessionStorage` write, which `restoreHandSymbolPosition()` re-applies on
   every `afterSwap`, because `hand-components.ts` always renders the symbol last.
10. **`#game-container` swaps can arrive any time** in table mode (an `EventSource` in `game.js`).
    A swap mid-drag is safe only because drag cleanup runs on `dragstart` and drops write synchronously.
11. **New chrome in the game's top strip is a sibling of `#game-menu`, never a child**: a child
    swallows its own dismiss click. Copy the guard `verify-deck-title-placement.spec.ts`.
12. **Play-button classes are a three-way contract** (`game.js`, `game-modals.ts`,
    `library-components.ts`): `play-button` solo, `table-play-button` / `table-face-down-button` in
    table mode. The 502 entry in `htmx.config.responseHandling` (`html-layout.ts`) needs
    `error: true`, or the table-mode buttons' conditional close hides the failure modal.
13. **A custom property read by `playmat.css` must be defined where both pages load it**
    (`styles.css` `:root` or `playmat.css`), not in `game.css` or `prepare.css`: one page each.
14. **`/t/` tap invariants** (`cardRender.tsx` `CardFace`):
    - **Every writer of `tapped` lands `rotation` in the same atomic write.** The swing plays
      from the old angle to an element already at its new one; split them and it lies, no crash.
      In `handleTranslateEnd()`, the stack's `x` and the library's `props` spread over the untap's.
      That's safe only while neither applies to a graveyard or exile.
    - The effect keys off `props.tapped`, never a ±90 rotation delta (a free rotate can make one).
    - `prevTappedRef` starts at the first-seen value: no swing on mount or reconnect.
    - The centre-preserving x/y write in `tapPartial()` and the default 50% 50%
      transform-origin are coupled: frame 0 is pixel-identical only because both hold the
      centre. Deleting the `Vec.Rot` math "because tldraw rotates" makes the first frame jump.
    - Nothing on the path may clip: mid-swing the card leaves its `w × h` box. On tldraw upgrades,
      recheck that `.tl-shape` is `overflow: visible` and `.tl-image-container` has no `transform`.
    - `playTapSwing()` cancels running animations, so a fast double-tap jumps once — accepted.
    - A raise never remounts `CardFace`: tldraw renders in id order and `InnerShape`'s memo
      ignores `index`. Recheck both on tldraw upgrades.
15. **A hosted counter plays the card's own swing, about the card's center.** `CardFace` and
    `MtgCounterShapeUtil` both call `playTapSwing()`, so the two start in one frame. The pivot is
    `hostCenterInPassengerFrame()`: only the host's `props.w`/`h` and the counter's own
    x/y/rotation, so a counter rotated after landing still holds. It assumes the ride-along div
    sits at the shape's origin. A host change cancels any swing and plays none: a straight drag
    between hosts flips `hostTapped` with no tap. `shape.parentId` isn't reactive, so use `useValue`.
    Stock notes jump on tap (yak `note-on-a-tapped-card-jumps-instead-of-swinging-3dqh`).
16. **`/tt/` tap invariants** (`CardOnTheTable`, `useTapSwing` in `SharedTabletopPage.tsx`):
    - The inner div fills the outer, so both turn about one centre.
    - The inner div takes no pointer events, or the hit area would swing with the picture.
    - It swings only when `tapped` changes within one `arrival`: a card that left and came back
      upright wasn't untapped. The ref starts at the first-seen value, so joining shows no swing.
    - The clicker's tab swings from its own waiting action. The server's confirmation must not
      replay it, so the effect depends on `tapped` and `arrival`, never the `card` object.
    - A raise is z-index only: cards render sorted by `instanceId`, so no element moves in the DOM.
17. **`/tt/` return swirl invariants** (`departures.ts`, `DepartingCards.tsx`, `swirl.ts`):
    - Way in, turning and going each have their own nested element. One element would drop a transform.
    - The offset is the table's `at` minus the library's middle, never measured.
    - It flies in only if the table shown just before had that arrival in `cards`; on a first look
      it's already turning. Back in `cards`, it stops at once.
    - Reduced motion is kept in two places: `isStill` in `departures.ts` (no way in, no going) and the
      `[data-turning]` rule in `PortalDisc` (no turn). A new movement needs one of them.
    - The key is instance and arrival, so the server's confirmation doesn't replay the way in.
    - `departures.see()` runs in the client's `onChange`, not a render: a batched render skips tables.
    - The going waits out the way in (`untilItIsIn`) and fills forwards; `onfinish` forgets the card.
    - The turn starts after `SWIRL_MS`; the way in's easing ends near `PORTAL_TURN`'s pace. Change them
      together. `PORTAL_TURN`'s keyframes come with `PortalDisc`, so a turn needs a disc on the page.

## Observing animations in tests

- **On the Shuffler, the class never tells you an animation finished**: it stays until the next
  swap. It arrives in the same swap as the new state, so assert the state; no wait, no sleep.
- When the next step measures a box an animation is still transforming, wait on
  `page.waitForFunction(() => document.getAnimations().length === 0)`
  (`verify-hand-drop-zones-line-break.spec.ts`).
- The `Mulligan #2` assertion in `verify-mulligan.spec.ts` synchronizes the Ctrl+Z after it. Keep it.
- **Click-straddles-settle flake:** htmx can replace a freshly swapped modal button between
  mousedown and mouseup. Wrap such clicks in `expect(async () => { click; assert }).toPass()`
  (`verify-discard.spec.ts`). `{ force: true }` *causes* this flake; don't add it to UI clicks.
- **Playwright's simulated drag fires `dragover` only on mouse moves.** Nudge 1px after
  arriving at a zone; to assert a zone stays dark, light a neighbour first
  (`verify-hand-drop-zones-no-op.spec.ts`).
- **Tabletop:** WAAPI animations show in `el.getAnimations()`; `runningAnimationDurations`
  in `apps/tabletop/test/verification/helpers.ts` reads them. To prove a swing's path, pause
  it and seek `currentTime` to fixed progress points, then measure (`pinningErrorAt` in
  `verify-tap-animation.spec.ts`): a first keyframe alone can't see a mid-swing error. To
  prove one swing or none, count `Element.animate` calls in each tab: `countSwings`, in
  `verify-graveyard-front.spec.ts` (`/t/`) and `verify-shared-tabletop.spec.ts` (`/tt/`).
  A host-swap drag needs overlapped cards. To get a tapped card in a graveyard, tap it there by menu.
