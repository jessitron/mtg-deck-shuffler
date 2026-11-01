---
name: animations
kind: feature
---

# Animations — a feature owner (Shuffler, plus the Tabletop's tap)

## The Charge

**When a card moves, the player sees it move.** HTMX swaps replace the DOM instantly; without
animation a player has to reconstruct what changed. New players need this most.

**Animations are declarative and know only their own box.** CSS `@keyframes` and
`transition` on the Shuffler; WAAPI `element.animate()` with constant keyframes on the
Tabletop. No animation library (no GreenSock, no View Transitions, no FLIP). Every card
animation runs from an offset back to the element's own resting position (`translateX(0)`,
`rotate(0)`), never to a page coordinate or a sibling's position.

Consequence: **moving an animated element around the page cannot break its animation.**
Re-parenting, raising, changing its grid cell — all safe. What breaks an animation is a
change to the element's **own box** (display type, a new transform context, `overflow`
clipping on a new ancestor) or to the **selectors / ids** that reach it. Check those two;
don't re-derive geometry.

## Inventory

All Shuffler paths are under `apps/shuffler/`.

| Animation | Element / class | Duration | How it's triggered |
|---|---|---|---|
| Card slide (hand reorder) | `.card-moved-left` / `-right` on `.card-container` | 0.5s ease-out | `WhatHappened.movedLeft/Right` |
| Card drop | `.dropped-from-left` / `-right` on `.card-container` | 0.5s ease-out | `WhatHappened.dropppedFromLeft/Right` |
| Library shuffle | `.shuffling` on `.library-stack` (animates `.library-card-back`) | 1.5s | `WhatHappened.shuffling` from `shuffle()` and `mulligan()` |
| Card flip | `.card-flipped` on `.flip-container-outer` | 0.8s `transition` | server re-render + htmx settle (see Mechanisms) |
| Deck tile fade-in | `.precon-tile` `fadeInTile`, staggered by `--animation-order` | 0.4s | page load; suppressed by `.search-active` (`deck-selection.js`) |
| Tabletop tap / untap | `.tl-image-container` in `CardFace` (`cardRender.tsx`) | 0.5s ease-out | `props.tapped` changing |
| Hosted counter rides the tap | counter's `.tl-image-container` (`MtgCounterShapeUtil.tsx`) | 0.5s ease-out | host card's `props.tapped` changing |
| Library portal swirl | `LibraryPortalOverlay.tsx`, inline `@keyframes` | 1.6s infinite | a card dragged over a library zone |
| Diagnostic button spin | `DiagnosticButton.tsx`, inline `@keyframes` | 0.5s | send click |

Keyframes live in `public/game.css` (slide, grow, shuffle), `public/deck-selection.css`
(`fadeInTile`); the flip `transition` lives in **both** `public/game.css` and
`public/prepare.css`. Cite CSS by selector — line numbers rot.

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
3. **Prop-derived local catch-up (Tabletop).** A tap is one synced write of `props.tapped`
   plus `shape.rotation` ±90° (`tapPartial()` in `apps/tabletop/src/client/shapes/cardTap.ts`,
   centre-preserving `Vec.Rot` math). Nothing to interpolate, so on the frame `tapped` changes
   a `useLayoutEffect` runs `rotate(∓90deg) → rotate(0)` on the card's inner
   `.tl-image-container`. Because the trigger is a synced prop, undo and remote peers animate
   with no extra work. `tapPartial()` is not the only writer: `commanderSnapPartial()`
   (`cardCommandZoneSnap.ts`) lands a commander dropped in its command zone on its ghost,
   position instant. A tapped one plays this same untap swing there; an untapped re-drop
   plays nothing (`verify-commander-snap.spec.ts`).

## Standing decisions — do not reopen

1. **No exit animations.** The play exit animation (JS class + `hx-swap` delay) never
   worked and was removed. All game actions use immediate `hx-swap` with no `swap:` delay.
   A future exit animation needs a new approach, not that one.
2. **The flip is not a `WhatHappened` field and not JS-timed.** Both were tried and reverted.
3. **The Tabletop tap is not FLIP.** FLIP's banned part is *measuring* an unknown delta at
   runtime. ±90° is a constant known from the state change. Don't veto a local catch-up by
   citing "no animation library". The counter's orbit compensation is likewise computed
   analytically — never `getBoundingClientRect` before/after.
4. **No CSS-only tap rotation.** Rotating only inside the component leaves tldraw's hit-test
   box, selection indicator and resize handles portrait while the card draws landscape —
   *a lie about where the object is, on the gesture players repeat more than any other*.
   Also rejected: overriding `getGeometry()` (resize then works in a swapped frame) and
   `editor.animateShapes()` (per-frame synced writes plus an undo trail).
5. **Tap is 0.5s ease-out, not 0.8s.** Jess chose it over this owner's 0.8s lean: tap
   happens often mid-turn and reads better snappy. It matches the Shuffler's slides.
6. **Tap is a plain click, except on a card centred in a graveyard or exile, where click
   raises** (`onClick` → `handleCardClick` in `cardTapClick.ts`). tldraw's rotate handle and
   `onRotate*` hooks stay reserved for free rotation, so a 90° tap and a free 90° rotate never
   become ambiguous. Tap is never read back out of an angle.
7. **`dropppedFromLeft/Right` keeps its three p's.** Not worth a rename.
8. **Refused drop zones get native feedback only.** The two zones beside the dragged card
   don't light up (Jess found that confusing); the browser's no-drop cursor is the feedback.
   Don't add a "rejected" style without a design decision. Only the hovered zone gets
   `.drag-over` — lighting its overlapping twin too would double the colour.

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
   `body.dev-mode` (server-rendered from a cookie, zero JS). Setting a *property* in
   `afterSwap` is fine — scroll restore for the hand and `#look-at-area` works that way.
4. **`evt.detail.elt` inside `htmx:afterSettle` is not the clicked element** — htmx sets it
   to whichever element is settling. Capture the trigger on `htmx:configRequest` and carry a
   stable selector forward (`public/table-look-focus.js` is the pattern).
5. **`.hand-slot` must never become a stacking context.** Each card sits in a `.hand-slot`
   (`position: relative` only) with absolute twin zones `.hand-drop-zone-before` /
   `-after` (`z-index: 10`, ±45px). A `transform`, `opacity < 1`, `filter`, `z-index` or
   `isolation` on the slot traps the zones under the next card. Card animations stay on
   `.card-container`, never move up to the slot.
6. **Nothing once-per-hand goes in flex flow inside `.hand-cards`.** It skews the wrapped
   rows. Spacing comes from `column-gap`/`row-gap`; all zones are out of flow.
7. **Twin zones share a `data-hand-position`.** A selector on `.hand-drop-zone[data-hand-position=N]`
   matches two overlapping elements, and Playwright stalls dragging onto the covered one.
   Target `-before` or `-after` explicitly.
8. **No-op refusal is numeric.** `isDropBesideDraggedCard()` refuses the zones at
   `draggedFromPosition` and `+1`, in `handleDragOver` (before `preventDefault`) and again in
   `handleDrop`. It must stay true only for a numeric position, or the hand-symbol loses its
   drops.
9. **The hand-symbol is the template for a non-card draggable in `#hand-cards`.** It has no
   server state: `handleDragStart`/`handleDrop` check `HAND_SYMBOL_SENTINEL` **first**; the
   drop is a DOM move beside the zone's `.hand-slot` (never inside it) plus a `sessionStorage`
   write; `restoreHandSymbolPosition()` re-applies it on every `afterSwap` and
   `DOMContentLoaded`, because `hand-components.ts` always renders the symbol last. Don't
   invent a `WhatHappened` mechanism for something with no server state.
10. **`#game-container` swaps can arrive any time.** In table mode, `game.js` opens an
    `EventSource` on `/game-events/:gameId` (when `data-spine-table-id` is present) and
    dispatches `game-state-updated` on `body` — the same trigger as a player's own action.
    A swap mid-drag is safe today because drag cleanup runs on `dragstart` and drops write
    synchronously. A drop handler that does async work must re-check this.
11. **New chrome in the game's top strip is a sibling of `#game-menu`, never a child.**
    `game.js` closes the menu on `!evt.target.closest("#game-menu")` (a child swallows its
    own dismiss click), and `.game-menu` is the dropdown's positioning ancestor (a child
    pushes the panel down). `.game-header-row` holds the siblings;
    `verify-deck-title-placement.spec.ts` is the guard to copy.
12. **Play-button classes are a three-way contract.** Solo Play/Discard carry `play-button`
    (the clipboard-copy hook in `game.js`); table mode renders `table-play-button` /
    `table-face-down-button` instead (optimistic "Sent to table"). Renaming touches
    `game.js`, `game-modals.ts`, `library-components.ts` together. The 502 entry in
    `htmx.config.responseHandling` (`src/view/common/html-layout.ts`) carries `error: true`;
    without it the table-mode buttons' conditional close hides the failure modal.
13. **A custom property read by `playmat.css` must be defined where both pages load it**
    (`styles.css` `:root` or `playmat.css`). `game.css` and `prepare.css` each load on one
    page only, so a duration or offset defined there silently vanishes on the other page.
14. **Tabletop tap invariants** (`cardRender.tsx` `CardFace`):
    - The effect keys off `props.tapped`, never a ±90 rotation delta (that misfires on a
      free rotate through 90°).
    - `prevTappedRef` starts at the first-seen value, so a card arriving tapped doesn't swing
      on mount or reconnect.
    - The centre-preserving x/y write in `tapPartial()` and the default 50% 50%
      transform-origin are coupled: frame 0 is pixel-identical only because both hold the
      centre. Deleting the `Vec.Rot` math "because tldraw rotates" makes the first frame jump.
    - Nothing on the path may clip — mid-swing the card leaves its `w × h` box. `.tl-shape`
      is `overflow: visible` in tldraw today; recheck on upgrades. If tldraw ever puts a
      `transform` on `.tl-image-container`, the WAAPI animation overrides it.
    - Running animations are cancelled before a new one starts. A fast double-tap jumps
      once instead of reversing smoothly — accepted.
    - A raise is z-index only. tldraw renders in id-sorted order and `InnerShape`'s memo
      ignores `index`, so a raise neither remounts nor re-renders `CardFace`. Recheck both on
      tldraw upgrades.
15. **The counter's orbit math re-derives the card's tap.** On the frame `tapped` changes it
    reads the host's `rotation`, `props.w`/`h` and `TAP_ANGLE` (exported from `cardTap.ts` for
    this), and takes the old rotation as the new one minus ±`TAP_ANGLE`. So **every writer of
    `tapped` lands `rotation` in the same atomic write**. Split them, or stop
    `cardPassengers.ts` zeroing a hosted counter's rotation on drop, and the orbit goes wrong
    with no crash. It never reads the card's position, so a writer need not hold the centre:
    the snap moves it. The host's `tapped` is read via `useValue` off the editor, not the
    shape's `parentId` argument, which isn't reactive. Open bugs: yak `counter-orbit-frame`.

## Observing animations in tests

- **On the Shuffler, the class never tells you an animation finished.** Nothing removes
  `.shuffling`, `.card-moved-*` or `.dropped-from-*`; they ride until the next swap.
  `not.toHaveClass(/shuffling/)` passes instantly and proves nothing. The class arrives in
  the same swap as the new state, so asserting the state *is* the synchronization — no
  animation wait, no sleep.
- When the next step measures a box an animation is still transforming, wait on
  `page.waitForFunction(() => document.getAnimations().length === 0)`
  (`verify-hand-drop-zones-line-break.spec.ts`).
- The `Mulligan #2` assertion in `verify-mulligan.spec.ts` is load-bearing synchronization
  for the Ctrl+Z after it. Don't simplify it away.
- **Click-straddles-settle flake:** a Playwright-speed click on a freshly swapped modal
  button can land mousedown on a node htmx replaces before mouseup. Wrap such clicks in
  `expect(async () => { click; assert }).toPass()` (`verify-discard.spec.ts`,
  `verify-prep-commander-flip.spec.ts`). `{ force: true }` *causes* this flake — it skips the
  actionability wait that absorbs the swap. Don't add it to UI clicks.
- **Playwright's simulated drag fires `dragover` only on mouse moves.** Nudge 1px after
  arriving at a zone; to assert a zone stays dark, light a neighbour first
  (`verify-hand-drop-zones-no-op.spec.ts`).
- **Tabletop:** WAAPI animations show in `el.getAnimations()`; `runningAnimationDurations`
  in `apps/tabletop/test/verification/helpers.ts` reads them. For a catch-up transform, read
  the running animation's first keyframe (`(anim.effect as KeyframeEffect).getKeyframes()[0].transform`)
  instead of sampling bounding boxes mid-curve (`verify-tap-animation.spec.ts`).
