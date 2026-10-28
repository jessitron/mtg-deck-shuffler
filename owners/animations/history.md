# Animations History

## Timeline

### Card Flip Animations (attempted, reverted, succeeded)

- `9c59a3e` - "Improve card flip animation with proper image transition timing" — tried JS-driven flip timing
- `db5885a` - Reverted the above
- `c8bf381` - "Revert 'Add card flip animations using WhatHappened structure'" — tried using WhatHappened for flips, abandoned
- `546b20f` - "Implement animation for flip card feature" — successful CSS transition approach
- `9e03881` - "Fix flip animation to properly show both faces during flip"
- `0ea1616` - "Update commander display to show both faces for two-faced commanders"

**Lesson**: Card flip animation was attempted multiple ways. The WhatHappened approach (server-driven) was reverted. The current CSS transition approach (class toggle) works.

### Card Play Exit Animation

- `0090968` - "Accept. The copy works, the animation doesn't" — acknowledged the play animation was broken
- `a0c72de` - "Modify being-played animation to move cards toward Table instead of disappearing" — changed from vertical disappear to diagonal drift toward table area
- `e904a8c` - "Fix being-played animation for two-faced cards by targeting nested flip container images"

- `943ece6` - "Remove broken card play exit animation" — removed all play exit animation code (CSS, JS class application, HTMX swap delays). Clipboard copy on play preserved.

**Outcome**: The play exit animation was broken for a while and was fully removed. The client-driven exit animation pattern (JS class + HTMX swap delay) was abandoned. If exit animations are desired in the future, a different approach will be needed.

### Hand Rearrangement Animations

- `6c01dfd` - "Add moveHandCard method with tests for drag-and-drop hand rearrangement"
- `7467447` - "Add /move-hand-card endpoint for drag-and-drop hand rearrangement"
- `a9bf37f` - "Make card images draggable instead of card containers"
- `27d9daa` - "I got it animating well when dropped"
- `30afca8` - "tweak animation speed"

### Deck Selection Animations

- `446315e` - "Add staggered fade-in animation to precon tiles" — CSS custom property for stagger delay
- `8097bbd` - "Add smooth animation to deck selection width transition"
- `3970e53` - "Skip fade-in animation on precon tiles during search" — disabled animation during active search

### Hamburger Menu (game-screen chrome relocation)

- Moved Undo, Action History, Restart Game, Choose Another Deck, and the debug/game-state block into a hamburger menu at the top of the game screen. Edited `game.js`'s `htmx:beforeSwap`/`afterSwap` handlers (scroll restore unchanged; added `syncMenuToggleAria()`).
- **Lesson (see architecture.md)**: re-applying an `.open` class to `#game-menu` in `afterSwap` raced the HTMX **settle phase** and got reverted. Fixed by storing open state on `document.body` (`body.game-menu-open`) instead of on the swapped-in menu element.

### Developer Mode (body-anchored visibility)

- Added an undocumented developer mode: the secret URL `/dontdie` sets a `devMode` cookie; `formatPageWrapper` then renders `<body class="dev-mode">`. The debug block (`.menu-debug`) in the hamburger menu is `display:none` by default and revealed only under `body.dev-mode` (plus an "Exit dev mode" link → `/dontdie/off`).
- **Lesson (see architecture.md)**: this is a second instance of the "anchor swap-surviving state on `body`, not on swapped content" principle — and the cleanest one, since the state is known at full-page render and set server-side, so CSS handles everything with **no `afterSwap` JS** (contrast `body.game-menu-open`, which is toggled by JS).

### Trainer chat drawer (dev mode) — REMOVED

> **Removed in the Trainer chat rip-out** (the whole window is being re-implemented
> from scratch). The `.advisor-chat` drawer, its width/`flex-basis` transition, the
> `body.advisor-chat-open` state, the `.game-layout` flex row, and `public/trainer-chat.js`
> are all gone. The game page now renders the playmat directly (no flex sibling) — the
> element then called `.page-container`, since `7487393` `class="playmat playmat-game"`.
> The surviving body-anchored swap-surviving examples are `body.game-menu-open` and
> `body.dev-mode`. The two sub-sections below are kept as historical record.

(Formerly "Mulligan Advisor chat drawer" — the chat agent was the **Trainer**; the Advisor was the deterministic recommender function. Both are gone as of 2026-07-26, and the vocabulary has been dropped from the glossary — it belongs to the future recommendation service's bounded context, not this app's.)

- **`d0fa14d`** - A right-side chat drawer (`.advisor-chat`) for the Trainer, opening with a **0.25s CSS transition (dev mode)**.
- **Layout (final shape):** the drawer is a **real flex sibling** of the playmat inside a `.game-layout` flex row (`formatGamePageHtmlPage`). Opening animates the drawer's **width / `flex-basis` from 0 to 380px**; the playmat (then `.page-container`, today `.playmat-game`; `flex: 0 1 auto`, `min-width: 0`) shrinks to make room and stays centered via `margin: 0 auto`. An inner `.advisor-chat-inner` holds a fixed 380px width so the content doesn't reflow while the outer width animates. (An earlier cut used a `position: fixed` `translateX(100%)` off-canvas overlay with a `margin-right` push on `#game-container` and `body.dev-mode { overflow-x: hidden }` to suppress the resulting horizontal scrollbar — all replaced by the flex-sibling approach, which needs no overflow hack.)
- **Third instance of the body-anchored swap-surviving pattern**: open state is `body.advisor-chat-open` (joins `body.game-menu-open` and `body.dev-mode`). The drawer is rendered once **outside `#game-container`** (but inside `.game-layout`), so its content + open state both survive game-state swaps with **zero `afterSwap` JS** — visibility/width are pure CSS off the body class.

### Trainer chat: backend conversation state + auto-open + End Chat (dev mode)

- Trainer conversation state moved to a backend in-memory store (`src/mulligan/trainerConversationStore.ts`); the drawer rehydrates on full page load and now **auto-opens** when a conversation exists — `formatPageWrapper` renders `body.advisor-chat-open` server-side (via `active-game-page.ts`), a fourth no-JS instance of the body-anchored pattern (alongside `dev-mode`).
- `body.advisor-chat-open` is now driven three ways, all on `body`: inline `onclick` ("Improve this"), server-rendered auto-open, and **removed by a global `trainer-chat-ended` listener** in new `public/trainer-chat.js`, fired by an `HX-Trigger: trainer-chat-ended` response header from `POST /mulligan-advisor/end-chat`. The header approach is required because the eval modal's form is detached by its OOB swap before the form's own `after-request` could run.
- New "End Chat" evaluation modal (`src/view/play-game/trainer-eval-modal.ts`) renders into the shared `#modal-container` with the standard `.modal-*` classes — **no open/close animation** (matches the library modal). `public/trainer-chat.js` also reformats a "minutes ago" label every 60s (not an animation, just text).

### CSS Organization

- `ca27f4c` - "Separate game styles from home page styles"
- `f95319d` - "Complete CSS cleanup: separate game and shared styles" — game.css created from styles.css
- `9539966` - "Extract shared playmat component styles into playmat.css"

### Mulligan / Opening Hand

- Added the mulligan / opening-hand feature. `GameState.mulligan()` returns `{ shuffling: true }`, so the new `POST /mulligan/:gameId` reuses the existing library-shuffle animation with **no new `WhatHappened` fields or CSS classes**.
- `hand-components.ts` renders a Mulligan button (`.mulligan-row > button.mulligan-button`) as a sibling above `#hand-cards` during the hand-acceptance stage. It does not alter `.card-container`, hand-drop-zones, or card markup, so the drag-and-drop animation-class cleanup in `game.js` is untouched. `game.css` gained `.mulligan-row`/`.mulligan-button` layout rules only (no keyframes/transitions).
- `startGame()` now auto-draws seven cards, so the first game render shows a full hand (no animation involved — it's the initial render).

### Mulligan Advisor (dev-mode fragment, no animation) — REMOVED

> **Removed 2026-07-26**, along with the rest of the Advisor. `src/mulligan/` (the
> `recommendMulligan` heuristic) and its unit test are gone;
> `formatMulliganRecommendationHtmlFragment` and its call site are gone from
> `hand-components.ts`; every `.mulligan-recommendation*` rule is gone from `game.css`
> (it sat between `.menu-debug` and `.exit-dev-mode`). Nothing animation-related was
> touched — the fragment never had keyframes, transitions, or client JS.
>
> The future hand-recommender is an external service behind a port plus an in-app
> rating/evals UI, so the in-process heuristic was a different shape, not a seed of it.
>
> **The mulligan game mechanic is untouched** — `.mulligan-row`/`.mulligan-button`,
> `GameState.mulligan()`, and the library-shuffle animation it drives via
> `WhatHappened.shuffling` all remain (see "Mulligan / Opening Hand" above).
>
> With this and the Trainer chat drawer gone, the surviving body-anchored
> swap-surviving examples are back to two: `body.game-menu-open` and `body.dev-mode`.
> The sub-sections below are kept as historical record.

- **`1034189`** - `hand-components.ts` rendered a `<div class="mulligan-recommendation">` sibling next to the mulligan button during the hand-acceptance stage (`formatMulliganRecommendationHtmlFragment`). It was **static, server-rendered, read-only text — no keyframes, transitions, or client JS**, so it touched none of the animation machinery (no `WhatHappened` fields, no `game.js` class cleanup).
- `game.css` gained `.mulligan-recommendation` rules gated by `body.dev-mode` (default `display:none`), exactly mirroring the `.menu-debug` developer-mode pattern. Because the gate lived on `body` (never HTMX-swapped) and the fragment re-rendered server-side on every game-state swap, it survived swaps with **no `afterSwap` handling** — at the time, a third clean example of the "anchor swap-surviving state on `body`" principle.

### 2026-07-27: Table mode (JES-127, Tabletop v0 Part B)

- `game.js` gained a second `htmx:beforeRequest` listener keyed on `table-play-button` (table-mode Play/Discard): optimistic "Sent to table" text + disable — same spirit as "Copied!". The clipboard hook (`play-button`) is untouched and never fires in table mode because the server renders the other class.
- New Discard action: `GameState.discardCard` returns the same `WhatHappened` shape as `playCard` (`{movedLeft}`) — **no new animation classes**, `getAnimationClassHelper()` unchanged. Solo Discard buttons carry both `discard-button` and `play-button` so the clipboard flow applies.
- `htmx.config.responseHandling` gained `{code: "502", swap: true, error: true}` — `error: true` is load-bearing: it keeps `event.detail.successful` false so table-mode buttons' conditional `hx-on::after-request` leaves the tabletop-failure error modal (retargeted into `#modal-container`) visible. First discovered as a modal-appears-then-vanishes bug.
- Flake lesson: Playwright-speed clicks on freshly-opened modal buttons can straddle htmx swap/settle (mousedown on a node replaced before mouseup → no click). Specs use retry `toPass()` (verify-discard, verify-tabletop-integration).

### 2026-08-07: Deck-title plaque moved onto the playmat (`2d33c2f`, `20b83aa`)

- The deck title left `.cool-command-zone-surround` and now rests on the mat: centered in
  the mat's top grid row on /prepare, and on /game inside a **new `.game-header-row`** —
  the first child of `#game-container`, holding the plaque and `#game-menu` as **siblings**.
  Border went flat `3px solid black` in `20b83aa` after Jess picked it over `groove` from
  two options staged on /design.
- **No animation interaction, and the reason is worth keeping**: every card animation is a
  self-relative transform (offset → `translateX(0)` in the element's own box), so raising
  `.game-top-row` by roughly the plaque's height couldn't move any animation's target.
  Written up in architecture.md as the general principle — it's what makes layout-move
  reviews cheap.
- **New standing constraint** (interactions.md): nothing may be nested inside `#game-menu`,
  because `game.js` dismisses the menu on `!closest("#game-menu")` *and* `.game-menu` is the
  dropdown's `position: relative` ancestor. `.game-header-row` exists to give top-strip
  siblings a home. `test/verification/verify-deck-title-placement.spec.ts` guards it.
- **New standing hazard** (files.md): `--min-title-slab-height` was defined in `game.css`
  and consumed in the shared `playmat.css`, so it resolved on /game and silently did nothing
  on /prepare. The variable is deleted; the pattern — page-sheet property read by the shared
  sheet — is recorded, since animation durations and offsets are prime candidates for it.
- Also deleted: the `.game-top-row { --min-title-slab-height }` husk, and
  `.cool-command-zone-surround .multiple-cards { margin-left: auto }`. The
  `.section-that-is-horizontally-aligned-with-command-zone` padding-top is now a flat `22px`
  (5px surround border + 10px surround padding + 7px `.multiple-cards` inset border), which
  keeps the library stack aligned with the commander card.
- Checked and settled: the dropdown panel still anchors flush right under the toggle even
  though `#game-menu` shrink-wraps as a flex item, and the row's `gap` does not offset it.

### 2026-08-07: `.page-container` renamed to `.playmat-game` (`7487393`)

- The /game screen's big surface — the animation stage that holds the library stack, command
  zone and hand — is now `<div class="playmat playmat-game">` (`formatGamePageHtmlPage` in
  `src/view/play-game/active-game-page.ts`). `game.css`'s `.page-container` /
  `.page-container>*` became `.playmat-game` / `.playmat-game>*` with **no declarations
  changed**. Symmetrically, /prepare's mat is `class="playmat playmat-prepare"` and
  `prepare.css`'s appearance rule is `.playmat-prepare` (its three descendant *placement*
  rules stay keyed on the bare `.playmat`). `.page-container` no longer exists anywhere.
- **Zero animation interaction, verified**: no keyframes, no `.card-moved-*` /
  `.dropped-from-*` / flip classes, no HTMX swap targets (`#game-container`, the OOB
  `#modal-container` / `#card-modal-container`), no `game.js`, no `WhatHappened` touched.
  Same self-relative-transform reason as the deck-title move above: the mat is only an
  ancestor box, and every card animation is an offset → `translateX(0)` in the element's
  own box.
- **Handle to use going forward**: the game page's mat carries **both** `playmat` and
  `playmat-game`. Bare `.playmat` also matches /prepare's mat, so a rule meant for the game
  stage alone must use `.playmat-game`.

### 2026-08-07: Tap is state, rotation is a delta — tabletop-physics ticket 04 (`3f14d02`)

**A decision, not code.** No source file changed;
`.scratch/tabletop-physics/issues/04-tap-is-state.md` is self-contained and authoritative.
Resolved by grilling with Jess plus this owner, `shuffler-looks-like-itself`, and a throwaway
Playwright prototype (branch `proto/multi-tap`, deleted).

- **The decision**: `props.tapped: boolean` is the stored truth on the Tabletop's `mtg-card`
  shape, never read back out of an angle; the visual is tldraw's real `shape.rotation` written
  as a **delta** (+90 tap / −90 untap, relative to the card's own angle), keeping the existing
  centre-preserving `Vec.Rot` math. Free rotate and resize both stay.
- **I withdrew my own `-context` recommendation.** I had advised boolean + CSS-transform
  rotation inside the card component. On `-review`, after Jess decided the resize handle stays
  live, I withdrew it: CSS-only rotation is invisible to tldraw, so the drawn card and its
  hit-test box / selection indicator / resize handles disagree — *"a lie about where the object
  is, on the gesture players repeat more than any other."* **The withdrawal is the decision.**
  Don't re-issue the superseded advice. Also rejected with reasons: `getGeometry()` box-swap,
  `editor.animateShapes()`.
- **Ticket 05 (`05-rotate-to-tap.md`) inherits four constraints verbatim** — key off
  `props.tapped`, not a ±90 delta sniff; don't animate on first render; comment the
  centre-preserving/transform-origin coupling; no `overflow: hidden` on the path. All four are
  written up in architecture.md.
- **"This is not FLIP"** is recorded because a future reviewer would otherwise veto it citing
  the no-FLIP rule. FLIP's forbidden part is *measuring* an unknown delta; ±90 is a constant.
- **Deliberately not decided**: duration and easing. That's 05's, with the design owner. This
  will also be the Tabletop's first owned styling, and the ship has no CSS source file yet
  (`tabletop-css-tokens` in `TODO.md`).
- **New empirical facts**: undo is per-client in a synced tldraw room (one player's undo syncs
  to peers as an ordinary edit); because the animation trigger is a prop change, undo animates
  the card back for free and remote peers animate identically for free; a tapped card's page
  bounds are the rotated bounds.

### 2026-08-07: Verify suite de-sleeped — every `networkidle` and fixed timeout deleted (`65f12e8`)

**No app code changed** — no CSS, keyframes, `game.js`, HTMX attributes or `WhatHappened`.
Only `test/verification/*.spec.ts`. 225.0s → 106.5s, three consecutive green runs
(113/107/107s) via the new `verify-thrice.sh`.

Three things landed in this owner's territory:

- **`.shuffling` is never removed** — established by grep, not by inference: no JS matches
  `shuffl` at all. The class rides until the next htmx swap re-renders the stack, so animation
  completion is not class-observable and `not.toHaveClass(/shuffling/)` would be wrong and
  would pass instantly. Written up in architecture.md as a general property of *all* animation
  classes here.
- **Both 1800ms mulligan sleeps deleted** (`verify-mulligan.spec.ts`), on this owner's
  reasoning: the 1.5s shuffle animates `.library-card-back` transforms that no asserted
  locator touches, and the class arrives in the same swap as the asserted state, so the
  state assertion *is* the synchronization. Comments left at both sites, plus one marking the
  `Mulligan #2` assertion as load-bearing for the following Ctrl+Z.
- **`{ force: true }` CAUSES the swap/settle flake this KB already warned about** — it
  disables the actionability wait that would absorb the swap. That's the missing half of the
  existing interactions.md entry and is now recorded there. Nine sites still use it; removing
  them was deliberately deferred to `TODO.md` rather than changing two things at once.

The `toPass` retry pattern spread to 4 more sites; measured cost is 13 `toPass` steps / 8.2s
per run, against 125s saved. Reference implementations listed in files.md.

**Left open, and it isn't this owner's**: both flip loops in `verify-library-grouping.spec.ts`
assert the position indicator is unchanged after the flip — the property under test, but a
flip that never happened also passes, so that click is unverifiable and deliberately not
wrapped in `toPass`. Written up as ticket 04; belongs with `two-faced-cards`.

### 2026-08-07: Tap trigger and animation timing settled — tabletop-physics ticket 05 resolved

**A decision, not code.** No source file changed;
`.scratch/tabletop-physics/issues/05-rotate-to-tap.md` is self-contained and authoritative.
The mechanism this owner had already specified (local catch-up counter-transform keyed off
`props.tapped` changing, CSS-transitioned to 0) was unchanged — only the trigger-gesture
question and the duration/easing value were open in `-context`, and both are now settled.

- **Trigger stays plain `onClick`, no new gesture.** The click that already toggles
  `props.tapped` on `MtgCardImageShapeUtil` keeps doing so. tldraw's own
  `onRotateStart`/`onRotate`/`onRotateEnd` hooks (confirmed real in `tldraw@5.2.5`) are
  **confirmed NOT used for tap at all** — the rotate handle stays reserved for free rotation
  ("attacking" per ticket 04), keeping the two gestures visually distinct since tap is never
  read back out of angle.
- **Duration/easing: 0.5s `ease-out`, matching the Shuffler's card-motion slides
  (`slideFromLeft`/`slideFromRight`/`growFromLeft`/`growFromRight`) — not the 0.8s flip
  transition this owner had leaned toward.** Jess overrode that lean deliberately: tap happens
  often mid-turn and reads better snappier than an 0.8s reorientation-style transition.
- Both README.md's animation inventory and architecture.md's "Third mechanism" section are
  updated accordingly; the "deliberately undecided" line in architecture.md is removed since
  it's no longer true.

### 2026-08-07: `{ force: true }` removed from the five card-modal-nav click sites

Resolving the "Removing them is filed in `TODO.md`" line left open by the `65f12e8` de-sleeping
pass above. `force: true` removed from all five sites — `verify-library-grouping.spec.ts` (was
lines 159, 243, 342) and `verify-query-parameter-modals.spec.ts` (was lines 372, 380) — updating
the adjacent comments to stop describing an effect that's no longer there. The `toPass` retry
wrappers were **kept** as a safety net; trying to remove those too is a deliberately separate
follow-up (step 2 in the ticket), not bundled into this change. Verified by running
`./verify.sh verify-library-grouping verify-query-parameter-modals` twice in a row: 19/19 passed
both times, no new flakiness.

**Also closed a KB gap this owner flagged during `-context`**: the "in case of viewport issues
with modal positioning" justification that originally motivated `force: true` was checked and
found to have no trace anywhere in the codebase — no git history, no comment, no documented
viewport constraint. It was unverifiable folk memory carried into the original `TODO.md`
capture, not a real constraint, which is why removing `force: true` was safe. Recorded in
interactions.md so nobody re-adds it on the strength of that phrase alone.

### 2026-08-09: Tap animation BUILT — tabletop-physics ticket 15 (`65276e6`)

The third mechanism (prop-derived local catch-up) is now code, exactly as this KB specified
plus one addition from this owner's `-review`. In
`apps/tabletop/src/client/shapes/MtgCardShapeUtil.tsx` `component()`: a `useLayoutEffect`
keyed on `props.tapped` (with `prevTappedRef` initialized to the first-seen value) runs
**WAAPI `element.animate()`** on `.tl-image-container` — `rotate(∓90deg)` → `0`, 500ms,
`ease-out`.

- **WAAPI, not CSS transition** — the Tabletop still has no ship-local stylesheet
  (`tabletop-css-tokens` still open); this owner's `-review` approved WAAPI as within
  "CSS-driven, no animation library".
- **Owner-review addition**: `el.getAnimations().forEach(a => a.cancel())` before starting,
  so a mid-swing re-tap gets one clean jump instead of stacked transforms. Smooth reversal
  on a fast double-tap is an accepted gap, noted in a code comment.
- All four ticket-05 constraints verified in the code: effect input is `tapped` only (free
  rotation can't fire it); no swing on mount/reconnect; the center-coupling comment
  (constraint 3) is in the code; overflow re-verified against installed tldraw 5.2.5
  (`.tl-shape` is `overflow: visible`, no clipping on `.tl-html-container` /
  `.tl-image-container`).
- **Accepted risk**: the animated element is `.tl-image-container` itself — if tldraw's
  stylesheet ever puts a transform on that class, the animation would override it.
- New Playwright spec `apps/tabletop/test/verification/verify-tap-animation.spec.ts`:
  tap and untap both show a running 500ms WAAPI animation (observable via
  `getAnimations()`); an already-tapped card after reload does not animate; a remote peer
  (second browser context) animates when the prop syncs in. Full suite (23 specs) green.
- Note: unlike every Shuffler animation, this one's *running state* IS observable from the
  DOM — `element.getAnimations()` — which is what the spec uses. The "not observable"
  section above remains true of the Shuffler's class-based animations.
- KB corrections folded in: the implementation ticket is
  `.scratch/tabletop-physics/issues/15-tap-animation.md` (05 landed the state model), and
  the file is `MtgCardShapeUtil.tsx` — ticket 12 replaced the `MtgCardImageShapeUtil`
  image-shape subclass with a genuine custom shape.

### 2026-08-09: Hand grid-alignment bug fixed — leading drop zone taken out of flex flow

**Not an animation bug, but it lives in the same flex-wrap hand grid.** The "before card 0"
`.hand-drop-zone` exists once per hand (not once per row), so as an in-flow flex item its net
+10px width (80px wide, -35px margins each side) was added to row 1's width only — row 1's cards
sat 10px right of every row below it. Fix: new class `.hand-drop-zone-leading` on that one
element, `.hand-cards` made `position: relative`, and the leading zone made
`position: absolute; left: -45px; top: 0; margin: 0` — out of flex flow entirely, so it can't
affect wrapping/alignment, while `-45px` keeps the same visual overlap onto card 0.
`data-hand-position` (drag-and-drop's targeting key) untouched.

New Playwright spec `test/verification/verify-hand-grid-alignment.spec.ts` asserts every wrapped
row's leftmost card shares the same x-coordinate; verified red without the fix (bug reproduced by
stashing it), green with it. Full unit suite (331 tests) and `verify-mulligan.spec.ts` green.

Recorded as a new mechanism in architecture.md ("New mechanism: taking a one-time drop zone out
of flex flow") since it's previously-undocumented territory: a one-time/edge-case element inside
a per-row collection distorting flex-wrap alignment, fixed by removing it from flow rather than by
the body-anchoring pattern used for swap-surviving state.

### 2026-08-11: `htmx:afterSettle` focus-restore bug fixed (`table-look-focus.js`)

The /prepare table-look picker's focus-restore script read `evt.detail.elt` inside its
`htmx:afterSettle` listener to figure out which swatch to refocus after an HTMX swap
(picker was converted to pure HTMX in `cabf85b`). That's unreliable: htmx's internal
`triggerEvent(elt, name, detail)` overwrites `detail.elt` to be the element the event is
being dispatched *on*, and `afterSettle` fires once per element in the swapped fragment
that carries a class/style/width/height attribute during its settle pass — so `detail.elt`
was whichever of those elements was being settled at that moment, not the button the user
actually clicked.

**Fix**: capture the triggering element's selector on `htmx:configRequest` instead (fires
exactly once per request, directly on the real triggering element, before any swap/settle
happens), stash it in a closure variable, consume it later on `afterSettle` to do the
refocus. Written up as a general pattern in architecture.md — any `afterSettle` handler
reading `evt.detail.elt` in this codebase has the same bug.

Also updated `test/verification/verify-prep-picker.spec.ts` to derive its sleeve-color test
fixtures from `sleeveQuickPicksForPlaymat(...)` instead of hardcoded hex values — an earlier
commit ("derive sleeve quick-picks from playmat colors") had already changed which swatches
exist per playmat, so the old hardcoded colors weren't present for the default mat, causing
4 Playwright failures/timeouts. Not this owner's territory (that's `shuffler-looks-like-itself`
/ prep-picker test fixtures), noted here only because it landed in the same change.

### 2026-08-11: Hand-symbol becomes a draggable easter egg

The `.hand-symbol` (hand image + card count, `hand-components.ts`) can now be dragged
into any `.hand-drop-zone` in `#hand-cards`, alongside real cards — purely client-side
and cosmetic, not `GameState`, not `WhatHappened`. `game.js` gained a sentinel
(`HAND_SYMBOL_SENTINEL`) that `handleDragStart`/`handleDrop` check first, before the
existing real-card logic; instead of the `/move-hand-card` POST, the drop does a plain
DOM `insertBefore` and saves the chosen position in `sessionStorage`
(`hand-symbol-position:<gameId>`). A new `restoreHandSymbolPosition()` (called at the top
of `setupHandCardDragAndDrop()`, already invoked on `htmx:afterSwap` and
`DOMContentLoaded`) re-applies the saved position after every full re-render, since the
server always renders `.hand-symbol` last. CSS: `.hand-symbol.dragging` added as a
sibling selector to `.card-container.dragging` (same opacity/scale/cursor rule), plus
`cursor: grab` at rest.

New spec `test/verification/verify-hand-symbol-reposition.spec.ts`: drags the symbol,
confirms real cards' `data-hand-position` is untouched, draws a card, and confirms the
symbol re-inserts at its saved slot while the new card still appends last.

**New shape recorded in architecture.md**: this is the first drag-and-drop participant
in `#hand-cards` that isn't a `GameCard` — no `data-hand-position`, no server mutation.
The three-part template (sentinel in `draggedFromPosition`, plain-DOM move instead of
the `/move-hand-card` POST, restore-after-swap hooked into the existing
`setupHandCardDragAndDrop()` entry point) is the pattern for any future non-card
draggable in the hand row.

### 2026-08-10: Hosted counters animate along with a card's tap (`6713421`) — backfilled

**KB gap, backfilled 2026-08-12**: this landed without a KB update at the time. A counter
riding a card (ticket 18's passenger mechanism) had no `props.tapped` of its own; tldraw's
free-rotation composition kept its *position* correct after a tap, but its DOM node
snapped to the new angle instead of easing, visually disconnected from the card swinging
underneath it. `MtgCounterShapeUtil.tsx` gained the identical WAAPI mechanism as the card
itself — a `useLayoutEffect` watching the **host's** `props.tapped` (read fresh via
`useValue` off the editor, not off the shape argument's `parentId`, which isn't reactive to
reparenting) — replaying the same 500ms `ease-out` rotate-catch-up on the counter's own
container. New Playwright regression: "a counter riding a tapped card animates along with
it" in `verify-tap-animation.spec.ts`. Recorded as the "Third mechanism" section's first
direct extension in architecture.md.

### 2026-08-12: Counter's tap catch-up extended to compensate orbital translation

The rotation-only catch-up above left one thing uncompensated: a counter sits at a fixed
local offset from its host card's center, so when the card rotates ±90° about that center,
the counter **orbits** to a new page position. The counter's own catch-up only fixed its
self-rotation, so it spun smoothly in place while popping sideways to its new orbited spot.

Fixed **analytically**, per this owner's standing "not the banned FLIP pattern" precedent
— no `getBoundingClientRect`/before-after measurement. `MtgCounterShapeUtil.tsx` computes
`offsetLocal` (counter-center minus card-center, in the card's local frame — constant,
since `cardPassengers.ts` always zeroes a hosted counter's local rotation on drop), rotates
it by the card's rotation before vs. after the tap, and scales by `editor.getZoomLevel()`
to get pixels. Combined into the *same* `el.animate()` transform string as the existing
rotation compensation: `translate(dxPx, dyPx) rotate(...)` easing to `translate(0,0)
rotate(0)`. `TAP_ANGLE` was exported from `cardTap.ts` so this file stops duplicating the
constant.

New Playwright test, "a counter's orbit around a tapped card starts from its pre-tap spot,
not a jump" (`verify-tap-animation.spec.ts`): reads the running WAAPI animation's first
keyframe `transform` string directly and regex-extracts `translate(dx, dy)`, rather than
racing bounding-box timing against the 500ms ease-out curve (flaky at small zoom scales).
**This is now the recommended pattern for testing any future WAAPI catch-up transform** —
written up in architecture.md.

The already-accepted double-tap gap (WAAPI restarts from the fixed keyframe, not the
current rendered angle, on a fast re-tap) now covers the translate component as well as
rotation, since both live in the same combined transform. Landed in
`ce10da28`.

### 2026-08-20: `#game-container`'s swap trigger gains an out-of-band server-push source (shuffler-spine-sse-subscriber ticket 04)

**No new animation mechanism — a new *trigger* for the existing one.** `active-game-page.ts`
stamps `data-spine-table-id` on `#game-container` for table-mode games; `public/game.js` opens
one native `EventSource` per full page load against the new `GET /game-events/:gameId` route
(added in `app.ts`) when that attribute is present, and on message dispatches the same
`"game-state-updated"` `CustomEvent` on `document.body` that `#game-container`'s own
`hx-trigger="game-state-updated from:body"` already listens for — reusing the existing HTMX
re-fetch/entrance-animation path unchanged, with no new swap target and no new animation class.

Consulted during planning: this owner (`animations-context`) confirmed the one live risk — an
SSE-triggered swap landing mid-drag during a player's own native-HTML5 hand-reorder drag inside
`#hand-cards` — is not a hazard, since `game.js`'s drag cleanup runs at `dragstart` (not
`dragend`) and `handleDrop`'s `sessionStorage` write only happens on a completed drop; the
browser just cancels an in-flight native drag when its source element is removed from the DOM.
No guard/debounce pattern existed to reuse, and none was added. Verified in a real Playwright run
(two tabs on the same table-mode game, a fake `card.returned` event delivered to a real Spine,
the second tab's Revealed area updates via its own `EventSource` with no manual reload).

### 2026-10-27: Hand drop zones work on both sides of a line break (`d35c2492`)

Each hand card now sits in a `.hand-slot` (`position: relative`, must never become a stacking
context) holding absolute twin zones: `.hand-drop-zone-before` (position i, `left: -45px`) and
`.hand-drop-zone-after` (position i+1, `right: -45px`), 80x278, `z-index: 10`. Neighbouring
twins overlap and share a position, so the gap between the end of one wrapped row and the start
of the next is droppable from both rows. Card spacing moved to `.hand-cards { column-gap: 10px;
row-gap: 5px }`; `.hand-drop-zone-leading` and `.hand-cards { position: relative }` (the
2026-08-09 fix) were deleted — no zone is in flex flow any more, so that bug class is gone.

`game.js`: new `placeHandSymbolAtZone()` puts the hand-symbol beside the zone's slot (before it
for a before-zone, after it for an after-zone); `restoreHandSymbolPosition()` clamps to the
highest `data-hand-position` instead of `dropZones.length - 1`.

Deviation from plan: twin-zone highlighting dropped — only the hovered zone gets `.drag-over`,
since lighting both would stack the translucent fill (an appearance change). Not addressed: a
moved hand-symbol is overlapped by zones on both sides, shrinking its grab area. Specs: new
`verify-hand-drop-zones-line-break.spec.ts` (1600px-tall viewport; waits on
`document.getAnimations()` between drags); `verify-hand-symbol-reposition.spec.ts` targets
`.hand-drop-zone-before[data-hand-position="1"]` because Playwright stalls on the covered twin.

### 2026-10-27: Drop zones beside the dragged card stay dark (`1a26d31a`, `7dd03af5`)

Jess found it confusing that the gaps right beside a dragged hand card lit up — dropping there
changes nothing. `isDropBesideDraggedCard()` in `game.js` (positions `draggedFromPosition` and
`+1`, numeric only, so the hand-symbol is exempt) makes `handleDragOver` return before
`preventDefault`: no `.drag-over`, no-drop cursor, no `drop`. `handleDrop` uses the same helper,
replacing its old `targetPosition === draggedFromPosition` check. Spec
`verify-hand-drop-zones-no-op.spec.ts`; this owner's review asked it to arm a zone before each
refused one, since asserting "none lit" first could pass before any `dragover`. Found while
testing: Playwright fires `dragover` only on mouse moves, so the spec nudges 1px on arrival
(architecture.md, "Testing gotcha").

### 2026-10-27: The Revealed zone is now Look At (`315a614c`, `0e79cbf7`, `87f2d67e`)

Rename only, no behaviour change. `revealed-cards-components.ts` became `look-at-components.ts`;
`#revealed-cards-section`/`#revealed-cards-area` became `#look-at-section`/`#look-at-area`
(classes unchanged), and `game.js`'s scroll stash/restore reads `#look-at-area`
(`lookAtScrollPosition`). Older entries above that say "Revealed" mean this zone.

## Design Decisions

- **No animation library**: Animations are pure CSS. This was never explicitly decided, it just evolved that way.
- **WhatHappened for entrance animations**: Works well. Server tells the view what changed, view applies CSS classes.
- **No exit animations currently**: The client-driven exit animation pattern (JS class + HTMX swap delay) proved fragile and was removed. All current animations are entrance-only (server-driven via WhatHappened).
- **Typo preserved**: `dropppedFromLeft/Right` has three p's. It's in the interface and multiple files. Not worth a rename.

## What Was Tried and Abandoned

- **CSS-only rotation for the Tabletop's tap** (recommended by this owner in `-context`,
  withdrawn by this owner in `-review`, 2026-08-07): invisible to tldraw, so the card's drawn
  orientation and its hit-test / selection / resize geometry disagree. Killed by the decision
  to keep resize handles live.
- Using WhatHappened structure for card flip animations (reverted in `c8bf381`)
- JS-driven flip animation timing (reverted in `db5885a`)
- Client-driven card play exit animation using JS class application + HTMX swap delay (removed in `943ece6` — was broken, never properly worked)
