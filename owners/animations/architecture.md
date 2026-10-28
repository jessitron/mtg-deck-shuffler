# Animations Architecture

## Animation Mechanism: Server-Driven (WhatHappened)

Most gameplay animations use a **server-driven** approach:

1. Player action mutates `GameState` (draw, shuffle, rearrange hand)
2. `GameState` method returns a `WhatHappened` object describing what changed
3. Server renders new HTML, passing `WhatHappened` to view functions
4. `getAnimationClassHelper()` in `shared-components.ts` maps `WhatHappened` to CSS classes
5. HTMX swaps in the new HTML; browser applies CSS animations on the new elements

```
User action → POST route → GameState mutation → WhatHappened
    → formatActiveGameHtmlSection(game, whatHappened)
        → formatCardContainer(..., whatHappened)
            → getAnimationClassHelper(whatHappened, cardIndex)
                → CSS class string (e.g., " card-moved-left")
```

This works for **entrance animations** — new content arrives with animation classes already applied.

## WhatHappened Interface

Defined in `src/GameState.ts` (line 58):

```typescript
export interface WhatHappened {
  shuffling?: boolean;
  movedRight?: GameCard[];
  movedLeft?: GameCard[];
  dropppedFromLeft?: GameCard;  // note: typo in property name
  dropppedFromRight?: GameCard; // note: typo in property name
}
```

## Animation Class Helper

In `src/view/common/shared-components.ts` (lines 115-127):

`getAnimationClassHelper(whatHappened, gameCardIndex)` checks the `WhatHappened` arrays/properties and returns the appropriate CSS class string for a given card.

## HTMX Swap Timing

All game actions use immediate `hx-swap="outerHTML"`. There are currently no exit animations (the card play exit animation was removed in `943ece6`).

### Gotcha: the settle phase reverts classes on swapped-in elements

HTMX swaps have two phases: **swap** (insert new DOM, fire `htmx:afterSwap`) then **settle** (~20ms later, finalize). The settle phase reconciles attributes/classes on swapped-in elements back toward the server-rendered markup. So **manually adding a class to an element inside a swapped region during `htmx:afterSwap` races the settle phase and gets silently reverted** (no JS runs, no second swap — the class just disappears within a few hundred ms).

This bit the hamburger menu: keeping its open state as an `.open` class on `#game-menu` (which lives inside the swapped `#game-container`) and re-applying it in `afterSwap` failed intermittently. The fix: store transient UI state that must survive swaps as a class on a **stable element HTMX never swaps** — the menu uses `document.body` (`body.game-menu-open`) and drives visibility purely via CSS (`body.game-menu-open .game-menu-panel { display: flex }`). The same principle applies to any future animation/UI state that needs to outlive a swap: don't re-apply it to swapped content; anchor it on `body` (or another non-swapped ancestor). Scroll-position restore (also in `game.js` `afterSwap`) works because it sets a *property* (`scrollLeft`) that settle doesn't reconcile, not a class.

**Second example — `body.dev-mode` (developer mode).** The debug block (`.menu-debug`) lives inside the swapped `#game-container`, but its visibility is gated by `body.dev-mode .menu-debug { display: block }`. The `dev-mode` class is rendered server-side onto `<body>` by `formatPageWrapper` (from a `devMode` cookie — see `/dontdie` in `app.ts`), and `<body>` is never swapped, so the debug block reveals/hides correctly across every game-state swap with **zero `afterSwap` JS**. This is the cleanest form of the pattern: when the swap-surviving state is known at full-page render time, set the body class on the server and let CSS do everything — no JS class management at all.

## Animation completion is NOT observable from the DOM

Verified 2026-08-07 (`65f12e8`). **No JS anywhere removes an animation class.** `grep -rn
shuffl apps/shuffler/public/` matches only `game.css`; nothing in `game.js`. `.shuffling` is
added server-side by `formatLibraryStack()` (`shared-components.ts:164`) and simply **rides on
`.library-stack` until the next htmx swap re-renders the stack** — it is never taken off when
the 1.5s shuffle finishes. The same is true of `.card-moved-*` / `.dropped-from-*`: the only
removal is the drag-start cleanup in `game.js`.

Two consequences:

- **A test that waits for `not.toHaveClass(/shuffling/)` is wrong and passes instantly** — it
  would be waiting on a swap, not on the animation.
- **The animation class arrives in the same swap as the post-action state**, so asserting the
  post-action state *is* the synchronization. A separate wait for the animation buys nothing
  unless the assertion touches a property the animation is transforming — and none do: the
  shuffle animates `.library-card-back` transforms, which no asserted locator reads. This is
  why both 1800ms mulligan sleeps could be deleted outright in `65f12e8`.

The **class** never tells you an animation is done — but a running CSS animation does show up
in `document.getAnimations()`, and drops out when it finishes. So a test that needs the geometry
to settle (it measures boxes the slide is still transforming) can wait on
`page.waitForFunction(() => document.getAnimations().length === 0)`.
`verify-hand-drop-zones-line-break.spec.ts` does this between its two drags (`d35c2492`). Use it
only when the next step reads a transformed box; otherwise the second consequence above still holds.
If production code ever needs a completion signal, add one deliberately (an `animationend`
listener setting a class on a non-swapped ancestor — see the settle-phase gotcha above).

(This is a **Shuffler** property — class-based CSS animations. The Tabletop's tap animation
is WAAPI, so its running state *is* observable via `element.getAnimations()`, which is what
`verify-tap-animation.spec.ts` asserts on. See "Third mechanism" below.)

## Gotcha: `evt.detail.elt` is not the triggering element inside `htmx:afterSettle`

Found and fixed 2026-08-11 in `public/table-look-focus.js` (the /prepare table-look
picker's focus-restore script — not an animation, but the same `htmx:afterSettle`
machinery this owner tracks, so recorded here as a general pattern for anyone using
`evt.detail.elt` in an `afterSettle` handler).

htmx's internal `triggerEvent(elt, name, detail)` **always overwrites `detail.elt = elt`**
— the element the event is being dispatched *on* — before dispatching, for every event it
fires. `htmx:afterSettle` fires **once per element in the swapped fragment that carries a
class/style/width/height attribute**, as htmx settles each one in turn. So a handler reading
`evt.detail.elt` on `afterSettle` gets whichever of those elements is being settled *at that
moment* — not the button the user actually clicked to trigger the request.

This differs from the settle-phase gotcha above (which is about *classes* the settle phase
reverts): this one is about *which element* `detail.elt` even points to, and it's wrong on
every single `afterSettle` firing, not just a race.

**Fix**: capture the triggering element on `htmx:configRequest` instead — it fires exactly
once per request, directly on the real triggering element, before any swap/settle happens.
Stash a stable identifier (a CSS selector built from a `data-*` attribute, not the element
itself — it's about to be destroyed and replaced) in a closure variable, then consume it in
the later `afterSettle` handler to do the refocus:

```js
document.body.addEventListener("htmx:configRequest", function (evt) {
  const elt = evt.detail.elt;
  pendingSelector = elt && typeof elt.matches === "function" ? selectorFor(elt) : null;
});

document.body.addEventListener("htmx:afterSettle", function () {
  if (!pendingSelector) return;
  const replacement = document.querySelector(pendingSelector);
  if (replacement) replacement.focus();
});
```

**General rule for this codebase**: never read `evt.detail.elt` inside an `htmx:afterSettle`
listener expecting it to be the triggering element. If you need "the element whose click/change
caused this swap," capture it on `htmx:configRequest` (or `htmx:beforeRequest`) and carry it
forward in a closure variable, keyed by a stable selector rather than the element reference.

## CSS Keyframes

All animation keyframes live in `public/game.css` except:
- `fadeInTile` in `public/deck-selection.css`
- Card flip uses `transition` (not keyframes) in both `game.css` and `prepare.css`

## Every card animation is a self-relative transform

Verified 2026-08-07 across `game.css`: every card animation — `slideFromLeft`,
`slideFromRight`, `growFromLeft`, `growFromRight`, `shuffle-card-1/2/3`, and the flip
`transition` — animates **from an offset back to the element's own resting position**
(`translateX(0)` / `rotateY(0)`) within its own box. None of them reference a page
coordinate, a viewport offset, or a sibling's position.

**Consequence, and it's the reason most layout reviews here are cheap**: moving an
animated element around the page — raising it, re-parenting it, changing its grid cell —
cannot break the animation, because the animation only ever knows where the element
already is. What *can* break an animation is a change to the element's **own box**
(display type, transform context, `overflow` clipping on a new ancestor) or to the
**selectors** that reach it. Check those two things; don't re-derive the geometry.

This is what made the deck-title plaque move (`2d33c2f`) a no-interaction review even
though it raised `.game-top-row` by roughly the plaque's height.

## Third mechanism (BUILT): prop-derived local catch-up on a synced tldraw shape

The two mechanisms above are both Shuffler-side: **server-driven** (WhatHappened → class on
render) and **client-driven class toggle** (the card flip). The third is the Tabletop's tap
animation, decided 2026-08-07 and **built 2026-08-09** (`65276e6`) — reasoning in
`.scratch/tabletop-physics/issues/04-tap-is-state.md` and
`.scratch/tabletop-physics/issues/05-rotate-to-tap.md`, implementation ticket
`.scratch/tabletop-physics/issues/15-tap-animation.md`, code in
`apps/tabletop/src/client/shapes/MtgCardShapeUtil.tsx` `component()`.

**As built.** A `useLayoutEffect` keyed on `props.tapped` (with a `prevTappedRef`
initialized to the *first-seen* value, so no swing on mount or store reconnect) runs
**WAAPI `element.animate()`** on the `.tl-image-container` div: keyframes
`rotate(∓90deg)` → `rotate(0deg)`, 500ms, `ease-out`. WAAPI rather than a CSS transition
because the Tabletop still has no ship-local stylesheet; this owner's `-review` approved
that as within "CSS-driven, no animation library" (platform API, constant keyframes).
Before starting, `el.getAnimations().forEach(a => a.cancel())` — a mid-swing re-tap gets
one clean jump instead of stacked transforms. **Smooth reversal on a fast double-tap is an
accepted gap** (WAAPI starts from the fixed keyframe, not the current rendered angle),
noted in a code comment — and since the counter's catch-up (above) folded its orbit
compensation into the same combined transform, the accepted gap now covers the translate
component too, not just rotation. Because the effect's only input is `tapped`, free rotation cannot
fire it; because the trigger is the synced prop, remote peers animate for free.

**One accepted risk**: the animated element is `.tl-image-container` itself (tldraw's own
class, reused for its `pointer-events: all`). If tldraw's stylesheet ever puts a
`transform` on that class, the WAAPI animation would override it. Overflow was re-verified
against installed `tldraw@5.2.5`: `.tl-shape` is explicitly `overflow: visible`;
`.tl-html-container` and `.tl-image-container` have no clipping — constraint 4 holds.

**Trigger gesture: settled as plain `onClick`, no new gesture.** The click that already
toggles `props.tapped` on `MtgCardShapeUtil` keeps doing so. tldraw's own
`onRotateStart`/`onRotate`/`onRotateEnd` hooks (confirmed real in `tldraw@5.2.5`) are **not
used for tap at all** — they stay reserved for free rotation ("attacking" per ticket 04). This
was an open question in `-context`; it's now closed. Keeping tap on `onClick` and free-rotation
on the rotate handle is deliberate: the two gestures must stay visually distinct, since tap is
never read back out of angle (that's the bug ticket 04 killed) — if tap ever moved onto the
rotate handle, telling a 90° tap from a free 90° rotate would reopen exactly that ambiguity.
**Don't reopen this path**: a future session proposing to wire tap through
`onRotateStart`/`onRotate`/`onRotateEnd` is re-litigating a settled call.

**Duration and easing: settled as 0.5s `ease-out`, matching the Shuffler's card-motion
slides — NOT the 0.8s flip.** This owner's own lean in `-context` was 0.8s (reasoning: a tap
is a reorientation, like the flip). Jess **overrode that lean, deliberately**: tap happens
often mid-turn, and it reads better snappier than an 0.8s reorientation-style transition. The
value now matches `game.css`'s `slideFromLeft`/`slideFromRight`/`growFromLeft`/`growFromRight`
(0.5s) rather than `.card-flipped` (0.8s, unspecified default `ease`). **Don't recommend 0.8s
again** — it was considered and specifically turned down for this animation.

**The state model.** `props.tapped: boolean` on the `mtg-card` shape is the stored truth, and
it is **never read back out of an angle** (the old `UNTAPPED_EPSILON` check died with ticket
04/05; ticket 12 also replaced the image-shape subclass with the genuine custom shape
`MtgCardShapeUtil.tsx`). The *visual* stays tldraw's real `shape.rotation`, written as a **delta**: +90° clockwise
on tap, −90° on untap, relative to the card's own current angle, keeping the existing
centre-preserving `Vec.Add`/`Vec.Rot` math. Free rotation composes on top; resize stays,
aspect-ratio locked.

**The animation.** A tap is *one synced write*, so there is nothing for CSS to interpolate.
The motion is a **local catch-up**: on the frame the prop changes, apply an inner
counter-transform of ∓90° and transition it to 0. Because the trigger is a prop change,
**undo animates the card back for free and remote peers animate identically with no extra
work**.

**This is NOT the banned FLIP pattern.** FLIP's forbidden part is *measuring* an unknown
delta at runtime; ±90° is a constant known from the state change. Mechanically it is the same
thing as the Shuffler's `.card-flipped`. Recorded here explicitly so a future reviewer doesn't
veto it by citing "no FLIP" from the Design Philosophy list.

**I withdrew my own earlier recommendation, and the withdrawal is the decision.** In `-context`
I advised storing only the boolean and rendering the rotation as a **CSS transform inside the
card's component** (one synced write, free local animation, composes with free rotation). I
**withdrew it in `-review`** once Jess decided tldraw's resize handle stays live on cards:
CSS-only rotation is invisible to tldraw, so a tapped card draws landscape while its hit-test
box, selection indicator and resize handles stay portrait — *a lie about where the object is,
on the gesture players repeat more than any other*. **Do not hand out the CSS-only advice
again**; it was considered and killed on that specific ground. Also rejected in the ticket:
overriding `getGeometry()` to swap the box (resize then operates in a swapped frame), and
`editor.animateShapes()` (per-frame synced writes plus an undo trail).

Four constraints handed to ticket 05, inherited verbatim — **all four verified implemented
in `65276e6`** (1: effect keyed on `tapped` only; 2: `prevTappedRef` starts at first-seen;
3: the center-coupling comment is in the code; 4: overflow re-checked against tldraw 5.2.5):

1. **Key the catch-up off `props.tapped` changing, not off a ±90 rotation delta.** A delta
   sniffer is reading tap back out of the angle again, relocated into the view layer; it
   misfires when a player free-rotates through 90°.
2. **Don't animate on first render.** Initialize the previous-value ref to the *first-seen*
   `tapped`, not `false`, or a card that arrives tapped swings on mount — and again on a store
   reconnect. Precedent: `3970e53` (fade-in suppressed during search).
3. **Comment the coupling** between the centre-preserving x/y write and the transform origin.
   Frame 0 is pixel-identical only because both hold the centre; deleting the `Vec.Rot` math
   "because tldraw handles rotation now" makes the first frame jump.
4. **Nothing on the path may clip.** Mid-swing the counter-rotated card extends outside its own
   `w × h` box; any `overflow: hidden` ancestor chops the animation.

### Direct extension: a hosted counter's tap catch-up (rotation, then rotation + orbit)

A counter riding a card (ticket 18's passenger mechanism, `4c64ef2`) has no `props.tapped`
of its own, and tldraw's free-rotation composition already keeps its *position* correct
after a tap — but its DOM node was snapping to the new angle instead of easing, visually
disconnected from the card swinging underneath it. `MtgCounterShapeUtil.tsx` (`6713421`)
fixed the rotation half of that by giving the counter's own `component()` the identical
mechanism as the card: a `useLayoutEffect` that watches the **host card's** `props.tapped`
(read fresh via `useValue` off the editor, keyed by parentId — not off the shape argument's
`parentId` field, which isn't reactive to reparenting) and replays the same 500ms
`ease-out` WAAPI catch-up on the counter's own `.tl-image-container`-hosted element.

That first version only compensated **self-rotation** (`rotate(∓90deg)` → `0`), because a
counter's local x/y/rotation don't literally change when the host taps — only the card's
`rotation` does. But a counter sits at a fixed local offset from the card's center, so
when the card rotates ±90° about that center, the counter **orbits** to a new page
position; the rotation-only catch-up left that orbital jump uncompensated; the counter
spun smoothly in place while popping sideways to its new spot.

**Extended `2026-08-12`** (`ce10da28`) to compensate
the orbit too, computed **analytically** — this owner's explicit ask, per "NOT the banned
FLIP pattern" below: no `getBoundingClientRect` before/after, no runtime measurement.
Inside the same effect, alongside the rotation math:

```
counterCenterLocal = Vec.Add({x: shape.x, y: shape.y}, {x: w/2, y: h/2})
cardHalfExtent      = {x: card.props.w/2, y: card.props.h/2}
offsetLocal         = Vec.Sub(counterCenterLocal, cardHalfExtent)   // constant, card-local frame

rotationAfter  = card.rotation                        // already-updated value
delta          = hostTapped ? TAP_ANGLE : -TAP_ANGLE  // same sign convention as cardTap.ts
rotationBefore = rotationAfter - delta

deltaPage = Vec.Sub(Vec.Rot(offsetLocal, rotationBefore), Vec.Rot(offsetLocal, rotationAfter))
dxPx = deltaPage.x * editor.getZoomLevel()
dyPx = deltaPage.y * editor.getZoomLevel()
```

`offsetLocal` is fixed because `cardPassengers.ts`'s `handleDragShapesIn` always zeroes a
hosted counter's local rotation on drop — its local frame stays axis-aligned with the
card's own box, so there's no independent tilt to account for. `tapPartial` (`cardTap.ts`)
holds the card's own page-center fixed across a tap, which is what makes the orbit reduce
to a pure rotation of `offsetLocal`. `TAP_ANGLE` (`Math.PI / 2`) is now **exported from
`cardTap.ts`** so this file doesn't duplicate the constant.

Combined into the *same* `el.animate()` call, one transform string per keyframe:

```ts
el.animate(
  [
    { transform: `translate(${dxPx}px, ${dyPx}px) rotate(${hostTapped ? -90 : 90}deg)` },
    { transform: "translate(0px, 0px) rotate(0deg)" },
  ],
  { duration: 500, easing: "ease-out" },
);
```

Every existing guard carries over unchanged: keyed off `hostTapped` changing (never a
measured delta — same free-rotation-through-90° misfire risk as the card's own
catch-up); `prevHostTappedRef` still suppresses animating on mount/reconnect;
`el.getAnimations().forEach(a => a.cancel())` still runs first — now more load-bearing,
since a mid-swing re-tap must produce one clean jump in a *combined* transform, not
stacked ones.

**This is NOT the banned FLIP pattern**, same reasoning as the card's own catch-up below:
the delta is analytically knowable from the ±90° state change (card rotation, counter's
fixed local offset), never measured from the DOM at runtime.

**Testing pattern for WAAPI catch-up transforms**: don't race real elapsed time against
the 500ms ease-out curve by snapshotting `getBoundingClientRect()` at an arbitrary moment
mid-animation — the curve moves fast early, so timing-based bounding-box assertions are
flaky at small zoom scales. Instead, read the **WAAPI keyframe's `transform` string
directly** off the running animation (`el.getAnimations().find(a => a.playState ===
"running")`, then `(anim.effect as KeyframeEffect).getKeyframes()[0].transform`) and
regex-extract the `translate(dx, dy)` component. This is deterministic — it reads what
the animation *will* do, not a sampled snapshot of where it currently is — and is the
pattern to reuse for any future WAAPI catch-up assertion. See
`verify-tap-animation.spec.ts`'s "orbit around a tapped card" test.

Empirical facts from the throwaway Playwright prototype (branch `proto/multi-tap`, deleted,
nothing landed):

- **Undo is per-client in a synced tldraw room.** A client who has done nothing gets nothing
  from Ctrl+Z; one player's undo syncs to others as an ordinary edit. Nobody can rewind your
  board.
- **A tapped card's page bounds are the ROTATED bounds** — a marquee around three upright cards
  also sweeps in a tapped card beside them. The geometry is honest, which is the point.

## Drag-and-Drop Interaction

`game.js` (lines 183-186) removes animation classes when a drag starts, preventing animation flicker when a card is dropped in a new position. After drop, HTMX swaps in the new hand state, which may include new animation classes from `WhatHappened`.

## Hand drop zones: twin zones in a per-card slot (`d35c2492`, replaces the 2026-08-09 leading-zone fix)

`.hand-drop-zone` elements are the drag-and-drop targets between hand cards (`data-hand-position`
keys the drop, in `game.js`). `hand-components.ts` wraps each card in a `.hand-slot` holding two
zones: `.hand-drop-zone-before` (position `i`, `left: -45px`) and `.hand-drop-zone-after`
(position `i+1`, `right: -45px`). Every zone is `position: absolute; top: 0`, 80x278, `z-index: 10`,
so **no zone is a flex item** — card spacing comes from `.hand-cards { column-gap: 10px; row-gap: 5px }`.

Neighbouring slots' zones overlap and share a `data-hand-position` (card i's after-zone and card
i+1's before-zone are both `i+1`). That's the point: the gap between the last card of one wrapped
row and the first card of the next is droppable from **both** sides of the line break.

**History of the shape.** The earlier layout (in-flow zones with -35px margins, plus a
`.hand-drop-zone-leading` taken out of flow on a `position: relative` `.hand-cards`) fixed the
row-alignment bug but left the line break droppable from one side only. Both `.hand-drop-zone-leading`
and `.hand-cards { position: relative }` are gone. The general lesson still holds: an element in
flex flow that exists once per hand (not once per card) skews the wrapped grid; keeping every
zone absolute inside its own slot removes the whole class of bug.

**Invariant: `.hand-slot` is `position: relative` only and must never become a stacking context.**
The zones' `z-index: 10` has to compete with neighbouring slots' cards; a `transform`, `opacity < 1`,
`filter`, `z-index`, or `isolation` on `.hand-slot` would trap each zone under the next slot's card.
This bites animations in particular: the slide/drop keyframes must stay on `.card-container`,
never move up to `.hand-slot`.

**Highlighting**: only the hovered zone gets `.drag-over`. Lighting up its twin was dropped —
two overlapping translucent fills would double the colour, an appearance change.

**No-op zones are refused (`1a26d31a`)**: the two zones beside a dragged card (positions
`draggedFromPosition` and `draggedFromPosition + 1`) would leave it where it is, and Jess found
them lighting up confusing. `isDropBesideDraggedCard()` in `game.js` names that rule;
`handleDragOver` returns **before** `preventDefault` for those zones, so they never get
`.drag-over`, the browser shows its no-drop cursor, no `drop` fires, and on macOS the drag image
slides back on release. `handleDrop` checks the same helper as a backstop. The helper is true only
for a numeric `draggedFromPosition`, so the hand-symbol (string sentinel) can still drop anywhere.
Refusal is native browser feedback, not an animation — don't add a "rejected" style for these zones
without a design decision.

**Testing gotcha: Playwright's simulated drag fires `dragover` only on mouse moves.** A pointer
that arrives at a zone gets `dragenter` and then nothing until it moves again (real browsers fire
`dragover` continuously, every few hundred ms). Anything keyed on `dragover` — `.drag-over`, the
refusal above — needs a 1px nudge after arrival; `verify-hand-drop-zones-no-op.spec.ts`'s `dragTo`
does this. Also: asserting "nothing is lit" can pass before any `dragover` has fired, so that spec
arms a neighbouring zone first and then watches it go dark on the refused one.

**Layout side effect**: a gap takes no width at the end of a flex line, so at some widths a row
fits one more card than under the old in-flow zones.

No CSS keyframes/transitions, no `WhatHappened` field. It's recorded here because the zones live
inside the same flex-wrap hand grid that hosts the card-move/card-drop animations.

## New shape: a draggable non-card element sharing the hand's drag-and-drop wiring (2026-08-11)

The `.hand-symbol` (hand image + card count, rendered by `hand-components.ts`, always
**last** in `#hand-cards`) is now draggable into any `.hand-drop-zone`, alongside real
`.card-container` cards. This is the first element in the hand row that participates in
drag-and-drop **without being a `GameCard`** — a new shape worth naming, since every
prior drag-and-drop mechanism in this file assumed the dragged thing has a
`data-hand-position` and a server-side `WhatHappened`-driven repositioning story.

**Why it's purely cosmetic, not GameState.** Reordering the hand-symbol has no server
counterpart — no route, no `GameState` mutation, no `WhatHappened`. It's a client-only
"easter egg." That decision shapes everything below: since the server always re-renders
`.hand-symbol` last (`hand-components.ts` never changed), any client-side move must be
**reapplied after every full `#game-container` swap**, and the position has to live
somewhere client-side that survives navigation within the tab: `sessionStorage`, keyed
per-game (`hand-symbol-position:<gameId>`, `handSymbolPositionKey()` in `game.js`).

**How it hooks into the existing drag machinery (`game.js`):**
- `setupHandCardDragAndDrop()` now also wires `dragstart`/`dragend` on `.hand-symbol`
  (same listeners as real cards), and calls a new `restoreHandSymbolPosition()` at its
  top — so the reposition is reapplied on every `htmx:afterSwap` and on
  `DOMContentLoaded`, exactly the two triggers that already call this function.
- `handleDragStart` detects the symbol via `draggedCard.classList.contains("hand-symbol")`
  and short-circuits to a sentinel, `draggedFromPosition = HAND_SYMBOL_SENTINEL`
  (`= "hand-symbol"`), **before** the existing `parseInt(dataset.handPosition)` and
  animation-class cleanup — the symbol has no `data-hand-position` and never carries
  `card-moved-*`/`dropped-from-*` classes, so running that cleanup on it would be a no-op
  at best and a `NaN` position at worst.
- `handleDrop` checks the sentinel **first**. Instead of the real-card path's
  `htmx.ajax(... /move-hand-card ...)`, it calls `placeHandSymbolAtZone()` — a plain DOM
  `insertBefore` beside the zone's `.hand-slot` (before the slot for a before-zone, after it
  for an after-zone; never inside the slot) — and writes the zone's `data-hand-position` to `sessionStorage`. No
  network request, no server round-trip, no swap.
- `restoreHandSymbolPosition()` reads the stored position, clamps it to the
  highest `data-hand-position` present (hand can shrink/grow between saves — draw, discard,
  mulligan; zone count is now 2 per card, so it can't be derived from `dropZones.length`),
  and re-inserts the symbol via `placeHandSymbolAtZone()` at the first zone with that position. Silently no-ops if there's no stored value,
  no `gameId`, no symbol in the DOM, or no drop zones — all soft-fail, matching this
  codebase's general best-effort-client-state style.

**Consequence for future non-card draggables**: this is now the template. A future
draggable, non-`GameCard` element in `#hand-cards` should follow the same three-part
shape — (1) a sentinel value for `draggedFromPosition` distinguishing it from a real
`data-hand-position` integer, checked first in both `handleDragStart` and `handleDrop`;
(2) a plain DOM move instead of the `/move-hand-card` POST, since there's nothing in
`GameState` to mutate; (3) a restore-after-swap function reapplying the client-only
position, called from the same `setupHandCardDragAndDrop()` entry point that already
fires on `afterSwap`/`DOMContentLoaded`. Don't invent a second `WhatHappened`-shaped
mechanism for a UI element that has no server state.

**CSS**: `.hand-symbol.dragging` added as a sibling selector to `.card-container.dragging`
(same declarations: opacity 0.5, `scale(0.95)`, `cursor: grabbing`) — not nested, so it's
one shared drag-feedback rule for two different draggable element types. `.hand-symbol`
also gained `cursor: grab` at rest, matching the affordance real cards already had via
`[draggable="true"]` (cards don't need an explicit `cursor: grab` rule — check why before
copying one over reflexively; here it was added because `.hand-symbol` had no prior cursor
rule at all).

**Known gap (not addressed in `d35c2492`)**: once the symbol is moved between two slots,
the neighbouring zones (absolute, `z-index: 10`, ±45px) overlap it from both sides, shrinking
its grab area to a strip in the middle.

**Test**: `test/verification/verify-hand-symbol-reposition.spec.ts` drags the symbol,
asserts DOM order changed and that real cards' `data-hand-position` values are untouched
(the sentinel path never touches them), then draws a card via `.draw-button` and confirms
the symbol re-inserts at its stored slot while the newly drawn card still appends after
the last real card — i.e. the restore and the server's real-card rendering don't collide.
