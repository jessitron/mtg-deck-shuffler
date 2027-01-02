---
name: fleet-design-language
kind: capability
scope: fleet
---

# The fleet design language

## The Charge

**When someone adds UI anywhere in the fleet, it looks like it was always there.** Shuffler
and Tabletop are one app with two faces. New buttons, panels, fields, states and canvas
shapes adopt the fleet's language instead of importing a foreign one. The failure is slow:
each violation looks reasonable alone, and the app drifts into widgets from four design
systems. Grepping the Shuffler's CSS for precedent finds Material/Bootstrap drift — the
statistically obvious precedent is the wrong one.

**Two layers.** *Craft* (every ship, no exceptions): text has breathing room, things align,
colours come from tokens, every interactive element has a visible focus state, no raw
Material/Bootstrap hex. *Identity* (shared): the tokens, typefaces and shapes below, pulled
toward on both ships. Shared identity is not identical screens; tldraw constrains the canvas
(see tldraw limits).

## Standing decisions — do not reopen

1. **Pull toward the standard.** New UI uses the tokens and square corners even next to
   drifted code; the app looks briefly mixed rather than replicating drift. "The button
   beside it is Material orange" is not a reason. Forbidden hexes: `#4caf50 #2196f3 #ff9800
   #e91e63 #9c27b0 #3f51b5 #673ab7 #607d8b #f44336 #007bff #28a745 #6c757d #007acc`. If no
   token fits, that's a decision to surface, not a hex to invent.
2. **One token dictionary: `packages/design-tokens/tokens.css`**, both ships. Never
   re-declare a shared token in a ship, not even as a fallback — a copy turns a loud
   broken load into a silent near-miss. If a tldraw shape will need the value, it's fleet.
   Add a token and sweep its literals in one commit: more tokens are welcome.
   Ship-only `:root`s: `styles.css`, `docs.css`, `game.css` (`--playmat-one/-two` stay
   Shuffler — whether playmat colours are fleet identity is unratified).
3. **Three typefaces, named by role.** `var(--font-chrome)` (Orbitron) for nav, buttons,
   headings, labels, fields. `var(--font-content)` (Ovo) for prose and **card names**.
   `var(--font-display)` (Risque) only for site-page hero words. No fourth face, and never
   write the face name in a rule — only `monospace`/`inherit` survive as literals.
4. **Corners: "soften what you press."** Chrome is square. Pressables get
   `var(--radius-soft)` (4px), just enough not to be pointy. The test is "do you touch it",
   not "is it small" — a zone boundary on the canvas is `0`. Physical objects keep real radii: cards (10px on the
   200px card; `w * 0.05` on canvas), count discs (50%), the playmat (80px `/game`, 20px
   `/prepare` — radius is a matter of scale). **Sleeves are square**, like the
   real thing; the card image inside a sleeve stays rounded. Don't restore a sleeve
   radius citing the physical-objects rule. Items of the `/tt/` card menu are square: flat
   rows, filled only when lit, in a square panel. The exemption goes no further: the
   Reload modal's button keeps `--radius-soft`.
5. **Borders are flat `solid`.** No `groove`/`outset`/`inset` anywhere: no
   chunky 3D vocabulary. `black` (the keyword) is the play pages' frame colour:
   don't substitute `--deep-space` or a near-black hex.
6. **Buttons.** Press physics is `.pushable-flat` (`styles.css`): rest −4px, hover −6px
   with a springy cubic-bezier, press −2px, a two-layer `box-shadow` bevel; each site keeps
   its own fill. The Big Fat CTA (`.begin-button`: white fill, chunky `10px solid`
   light-pink border, one per page) is its own kind, not a bigger primary. Secondary =
   `--deep-space` fill + `--light-pink` text. An exclusive pair marks the active side with
   a 4px `--dark-pink` `::after` underline (`.hero-button.active`, `.table-look-selected`) —
   elevation alone was too subtle. Not for ordinary buttons.
7. **One focus ring, declared once:** `3px solid var(--light-pink)`, `outline-offset: 3px`,
   the global `:focus-visible` rule in `styles.css` on `a, button, input, select, textarea,
   summary, [tabindex]`. No per-component focus rules; never `outline: none`. Sanctioned
   exceptions: the two full-viewport modal overlays flip the offset to `-3px`
   (`playmat.css`); the counter disc's in-place editing `<textarea>` (tldraw owns that
   state). Tabletop DOM controls copy the exact values in a scoped inline `<style>`.
8. **The playmat is one object, one appearance, two scales.** Shared look in the bare
   `.playmat` rule (`playmat.css`); only radius and layout under `.playmat-game` /
   `.playmat-prepare`. No shadow on either. Placement rules key off the bare `.playmat`.
9. **Appearance in the shared sheet, placement in the page sheet.** A component on both
   play pages declares its looks once as a bare class in `playmat.css`; page sheets say only
   where it sits (`.game-title` is the worked example). Never write appearance as a
   descendant rule — moving the element silently unstyles it.
10. **Player-chosen colour is domain data**, exempt from the hex ban (`sleeveColor`, deck
    `primaryColor`/`secondaryColor`, card art), applied as inline style. Sleeve colour is
    the player-identity signal; there is no separate player-colour concept. Sleeve = flat
    hex rectangle, margin `w * 0.03`, no border/sheen; face-down = bare sleeve.
11. **`/game` chrome reads the seat's colours**, the
    purpose of `--playmat-one` etc. `--seat-primary/-secondary` (+
    `--seat-text-on-*`) are inline on `.playmat-game`. Chrome only: never the semantic
    `.card-action-button`/`.modal-action-button`, never `.end-game-actions`.
12. **The seat label is one line: `${playerName} 〜 ${deckName}`**, player first, deck name
    verbatim, in `var(--font-chrome)`. Any future player+deck pairing copies this. On `/t/` it
    has the deck's darker identity colour (`darkerColor()`), fallback `var(--deep-space)`, and
    a long name may crowd the neighbour (accepted). On `/tt/` it sits on a square box that hugs
    the words and hides the grain, no wider than the mat (then an ellipsis): the deck's darker
    colour on its lighter one. Under a contrast of 4.5 (28 of the Shuffler's 72 pairs), the
    words get just enough black to reach it; when both colours are dark, the box is the darker
    one and the words get white. Without both colours: `--deep-space` on `--light-pink`.
    `--mana-G` is a false friend: a colour-pie identity token, never chrome or text green. No
    green chrome token exists.
13. **A canvas card keeps resize (aspect-locked) and free-rotate.** Players make
    creatures bigger than lands, and angle a card a little to show that it's attacking —
    170 is the *default* card width, not every card's. Furniture is locked; cards aren't.
    The Tabletop's `/tt/` page owes both.
14. **Table-look picker (`/prepare`):** the custom colour stays native `<input
    type="color">` — don't propose a custom picker. Swatch press physics (rest 0, hover
    −2px) is a third behaviour, for swatches only. Mat swatches frame black,
    sleeve chips dark-pink, on purpose.
15. **Stage it, don't argue it.** Where two treatments exist, this owner doesn't pick: it
    stages both on `/design` and Jess decides by eye. Block an appearance change that rides
    along on an approved placement/markup change, even if Jess may pick it once staged.
16. **Another player's cursor is a creepy clawed hand** (`/tt/`, `Cursors.tsx`), reaching in
    from the upper left: someone else leaning over your table. Hands stay above every card and
    the library portal; a card's menu, then the status notice, then the Reload modal are higher,
    because a hand would hide their words. Never an arrow or the friendly pointing hand, which read as your own cursor. The index fingertip is the exact point; the
    name tag sits at the wrist, clear of the hand. One size at every zoom. Everyone's hand is
    `--deep-space` with a `--light-pink` outline; the name tells players apart, not sleeve
    colour. Players customizing it, mirroring included, is the direction.
17. **A held card on `/tt/` casts a shadow, for everyone, its holder too**
    (`shadowOfAHeldCard`): `0 26px 40px rgba(0, 0, 0, 0.8)` in table units, so it zooms with
    the card, and it falls down the screen however the card is turned. It is that dark and deep
    because walnut and a black card border hide a lighter one at the whole-table zoom. Nothing else changes: no scale,
    tint or transition. A press that isn't a drag yet has none. My own held card is above the
    ones others hold, and those are above the cards waiting in a library.
18. **The `/tt/` page's ground is a rich brown wooden table** with a visible grain that pans and
    zooms with the cards. One drawing, `packages/design-tokens/table-wood.svg`, serves both
    ships; never copy it or redraw it in CSS. tldraw's `/t/` stays off-white. On the wood, zone
    outlines and labels are `--light-pink` (7.6:1), at rest and lit; dark marks read poorly.
    The plain gray face-down card means the Tabletop has neither a sleeve colour nor a card
    back: something went wrong, so it may look dumb. A returned card waits in its library over
    the open portal, because a face-down sleeved card is the colour of its pile.
19. **A `/tt/` mat whose picture is missing or doesn't load** keeps its black frame and gets the
    first of these that the sleeve stands out from (contrast 3): the default playmat, the
    deck's secondary colour, black or white. Without a sleeve it's the default playmat. The Tabletop bundles that playmat, because the
    Shuffler may be what's down.
20. **A card's menu on `/tt/`** has the status notice's look: a square `--deep-space` panel,
    `--dark-pink` border, one size at every zoom, no shadow or animation. It opens with a corner
    at the pointer and covers at least 12px of its card. When the card turns away from under it,
    or is mostly off the page, a line of round `--light-pink` dots edged in `--deep-space` goes
    from the menu to the exact middle of the card, above the other players' hands and under the
    menu and the status notice.
21. **Messages on `/tt/` (`TableStatus.tsx`).** One to know about is a notice: top left, 12px in,
    14px text, or 12px in a window at most 500px high. That corner is bare table in the opening
    view, and the width cap keeps it so. Presses go through. "Joining" sits in the middle. When the
    Spine is behind, the words are about the returned cards if any wait, else the game's log.
    **One the player must act on is a modal**, and Reload is the only one: a native `<dialog>` with
    `showModal()`, a square panel in the notice's colours, 18px text, over `rgba(0, 0, 0, 0.6)`. Its
    button has the focus, and Escape doesn't close it.

## Decided, not shipped — and awaiting Jess

Not open questions; don't re-derive them.

- **Card-modal action buttons:** two families, colour carries meaning — *this moves the
  card* vs *this is a tool*. Today's seven Material hues (and the `.face-down-button` grey)
  are drift until that lands.
- **Radius sweep:** ~13 hand-written radii in Shuffler CSS (2px–10px) are drift, not
  precedent; they converge on `--radius-soft` or `0`.
- **Text inputs:** `.candidate-input` (`design-candidates.css`): 2px `--deep-space`,
  Orbitron, one rule with a size variant. `.table-look-color-input` already matches but
  keeps `--radius-soft` (pressed, not typed into).
- **Staged on `/design`, awaiting sign-off — don't cite as precedent:** counter disc
  (`#counter-disc`), life-counter corner radius (`#life-counter`; whichever wins also
  applies to the labelled split-radius branch), library order toggle, a card's custom
  `indicator()` (undecided; block it if it rides along), "Look at" vs "Look At" casing.
- **Deferred:** converging the `.join-table-fields` panel (looks foreign; expected);
  removing `.cool-command-zone-surround` entirely.
- **Known risk:** `--light-pink` ring is ~1.35:1 on white (`.modal-dialog`). A
  `--deep-space` halo would need `box-shadow`, which erases `.pushable-flat`'s bevel. Jess's
  call, not a local patch.
- **Known risk:** at the whole-table zoom on `/tt/`, a hand covers much of the small card it
  holds. Jess hasn't been asked; don't shrink the hand or mark the card to fix it. Stage it.

## tldraw limits

Recorded, not fought. Add new ones here. They bind `/t/`; the `/tt/` page has no tldraw.

- **Stock `geo`/`text` `font` is an enum with no Orbitron.** On-brand canvas text needs a
  self-rendering shape; `var(--font-chrome)` in an inline style inside `HTMLContainer`
  resolves (unshadowed DOM inherits `:root`).
- **The global focus ring can't reach a canvas shape**; tldraw owns selection indication.
  Persistent DOM controls on a shape still need focus (decision 7).
- **A locked shape is never a drop target** (`getDraggingOverShape` filters `isLocked`
  first). "Furniture reacts to what's over it" must be a derived render (`useValue`), never
  a hook writing a prop.
- **An opaque picture over a zone hides its interior** (the library's card-back `image`
  shape). Zones arm with `MtgZoneShapeUtil`'s outward `box-shadow` ring first; the library
  arms in viewport space above it (`LibraryPortalOverlay.tsx`, `InFrontOfTheCanvas`).
- **`.tl-image` escapes any padded wrapper** (absolute, `inset: 0`). A frame around an image
  styles its `<img>` directly; reuse `.tl-image-container` only for `pointer-events`.
- **No per-viewer rotation** on a shared board. Player areas stay upright for everyone.
- **Toasts render in tldraw's stock chrome** (`COPY_DISABLED_TOAST`) — restyling would be the
  Tabletop's first ship-local CSS rule.
- **Canvas text baselines are measured, not derived.** `NAME_TEXT_BASELINE` in
  `cardLayout.ts` (30) is measured off the `mtg-title` `<input>`; counters sit on it. It
  depends on font, size and box height — remeasure when any changes.
- **Geometry that must hold across zoom is computed in TS from `props.w`/`props.h`.** A
  fixed px drifts as the canvas zooms; a CSS `%` radius draws an ellipse on a non-square box.
- **A self-rendering shape needs its own `toSvg`** or it vanishes from exports.
- **Canvas `measureText` lies before the webfont loads.** The counter-disc fit estimates
  width; the round clip nibbling corners is accepted.
- Temporary diagnostic tools are not subject to this owner's supervision.

## Where it lives

| Concern | Location |
|---|---|
| Shared tokens | `packages/design-tokens/tokens.css` — Shuffler serves it at `/fleet/tokens.css` (`app.ts`, `import.meta.resolve`); Tabletop imports it in `src/client/main.tsx` |
| Fonts (delivery) | Google Fonts `<link>` in `formatHtmlHead` (`src/view/common/html-layout.ts`) and `apps/tabletop/index.html` — the only places a face is named |
| Shuffler page shell | `formatHtmlHead`: tokens first, `styles.css`, then page sheets. EJS pages via `views/partials/head.ejs` (adds `site.css`, per-view `additionalStyles`/fonts); TS pages via `formatPageWrapper` (`/playmat.css`, `/game.css`, Ovo) |
| Global rules | `styles.css`: reset, `.pushable-flat`, focus ring |
| Both play pages | `playmat.css`: bare `.playmat`, library stack, command zone, `.game-title` looks, modals, card modal |
| One page | `game.css` (`.playmat-game`, hand, menu, seat-colour overrides), `prepare.css` (`.playmat-prepare` grid, table-look panel), `site.css`, `deck-selection.css`, `docs.css` |
| Gallery | `/design` → `views/design.ejs`; specimens use app stylesheets; `design-candidates.css` (proposals only), `design-gallery.css` (museum chrome and mocks of settled Tabletop components, never copied into the app) |
| Table look | `src/table-look.ts`: `colorsForPlaymat`, `luminance` (BT.601, the one Shuffler copy), `SLEEVE_QUICK_PICKS` (mirror `--mana-*`), `loadPlaymats()` scans `public/images/playmats/`, `DEFAULT_PLAYMAT_PATH`. `sleeveTintStyle` in `shared-components.ts` |
| Canvas shapes | `apps/tabletop/src/client/shapes/`: `cardRender.tsx` (card + sleeve), `MtgZoneShapeUtil.tsx` (zones, sleeve pile), `MtgCounterShapeUtil.tsx`, `MtgLifeCounterShapeUtil.tsx`, `MtgTitleShapeUtil.tsx`, `LibraryPortalOverlay.tsx` |
| Shared tabletop page | `apps/tabletop/src/client/sharedTabletop/`: `CardPicture.tsx`, `ZonePicture.tsx` (zones, glow, `PortalDisc`), `DepartingCards.tsx`, `Cursors.tsx`, `TableStatus.tsx`, `CardMenu.tsx`, `menuSpot.ts` (the menu's place and its line), `seatLook.ts` (title colours, missing mat; WCAG luminance for both "lighter" and contrast), `default-playmat.webp`, `useWood.ts` (the ground), titles and the held card's shadow in `SharedTabletopPage.tsx`. Values match `/t/`'s shapes, except zone outlines and labels, and titles |
| Public rule | `apps/shuffler/CLAUDE.md` → "UI Style". The Tabletop's has no such section |

The Tabletop has **no ship-local stylesheet**. Its looks are inline `CSSProperties` with
`var()` tokens. Whoever writes the first Tabletop-only rule decides where it lives — never
by starting a `:root` there.

## Watch points

1. **HTMX fragments can't bring CSS.** A class a fragment uses must exist in a sheet the
   host page already loads.
2. **Duplicated blocks:** modal styles and library-list styles (`playmat.css` +
   `prepare.css`), flip container (`game.css` + `prepare.css`), flip button
   (`playmat.css` `.modal-action-button.flip-button` vs `prepare.css` `.flip-button` —
   already diverged). Edit both or delete the duplicate. `/prepare` loads `playmat.css`.
3. **`outline` belongs to focus.** Decorative `outline` on anything focusable is clobbered
   on focus; use `border`/`box-shadow`. Swapping `outline` for `border` is not free: the box
   shrinks by twice the width.
4. **A new stylesheet** goes through `additionalStyles` (EJS) or `additionalStylesheets`
   (`formatPageWrapper`), **and** into `design.ejs`, **and** `APP_STYLESHEETS` in
   `verify-design-gallery.spec.ts`. `site.css` must never reach `/game`.
5. **A new component gets a `/design` specimen in the same commit.** A second way to do an
   existing thing becomes a `.choice` block for Jess. Tabletop mocks are labelled mocks in
   their `section-note` and staged on their own ground: `.stage-white` for `/t/`,
   `.stage-wood` for `/tt/`, never `.stage-dark`.
6. **Recipes hand-copied across files drift silently:** counter-disc chip (`game.css`
   `.hand-count`, `.counter-mock`, `MtgCounterShapeUtil.tsx`); sleeve (`cardRender.tsx`,
   `MtgZoneShapeUtil.tsx`, `sharedTabletop/CardPicture.tsx`, `.card-mock-sleeved-face`); zone box, armed glow
   and portal (`MtgZoneShapeUtil.tsx`, `LibraryPortalOverlay.tsx`, `sharedTabletop/ZonePicture.tsx`, `.wood-zone`, `.departing-mock__portal`; outline and label colours differ on purpose between `/t/` and `/tt/`); seat title (`Title` in `SharedTabletopPage.tsx`, `.wood-title`, whose colours in `design.ejs` are worked out by `titleLook`); held card's shadow
   (`shadowOfAHeldCard`, `.held-card-mock__card`, upright and tapped); cursor hand
   (`CREEPY_HAND` in `Cursors.tsx`, `claw` in `design.ejs`, `.cursor-mock`; its outlines
   overlap, so without `paint-order: stroke` pink lines cross the palm); status
   (`TableStatus.tsx`, `.table-status-mock`, `.table-modal-mock`); card menu and its line (`CardMenu.tsx`, `.card-menu-mock`, `.card-menu-mock-line`); focus values (`styles.css` plus
   inline `<style>` in `MtgLifeCounterShapeUtil`, `MtgTitleShapeUtil`, `DiagnosticButton`, `TableStatus`, `CardMenu`, and
   `.card-menu-mock__item--lit`);
   BT.601 dark test (`table-look.ts` `luminance` and `isDarkHex` in
   `MtgLifeCounterShapeUtil.tsx`); `#bb5277` as the colour input default; identity hexes in
   `notes/fleet-domain-map.html`'s `:root`; the default mat art (`playmat.css` `.playmat`,
   `DEFAULT_PLAYMAT_PATH`, the Tabletop's `default-playmat.webp`, and its mean colour,
   `DEFAULT_MAT` in `seatLook.ts`). Change one, change all.
7. **Shared tokens: rename or remove breaks two apps silently.** Grep both `apps/` trees.
   Add any new shared token to both ships' `SHARED_TOKENS` in `verify-fleet-tokens.spec.ts`
   and a swatch on `/design`.
8. **Mat preview sets `background-image` longhand**, never the `background` shorthand, which
   wipes the shared `cover`/`center`.
9. **Seat-colour override:** set custom properties on `.playmat-game`, not
   `#game-container` (outerHTML-swapped every update). New seat-coloured sites use
   `var(--seat-primary, <old fixed value>)` and derive shadow with
   `color-mix(in srgb, <bg> 65%, black)`. A library-grid button needing semantic colour
   must opt *out* of `.playmat-game .library-buttons button`. Buttons sharing one class
   get grid placement by id.
10. **`.hand-slot` must not form a stacking context** (no `z-index`, `transform`,
    `opacity`, `filter`, `will-change`, `overflow` clip) or the next card covers the drop
    zone. `column-gap: 10px` and the zones' `∓45px` move together. Lighting both twin
    zones doubles the fill — an appearance change.
11. **Top-strip chrome on `/game` is a sibling of `#game-menu`** (in `.game-header-row`),
    never a child — nesting swallows the menu-dismiss click.
12. **Fixed grid tracks clip text.** Use `minmax(…, auto)` where text can wrap.
13. **Escape user text** (deck names) with `escapeHtml` from `shared-components.ts`.
14. **A modal-shaped consumer on the Shuffler** copies the overlay shape: `.modal-overlay`/
    `.card-modal-overlay`, `tabindex="0"`, `role="dialog" aria-modal="true"`, inside
    `#modal-container`/`#card-modal-container` — then `modal-focus.js` traps focus for free.
15. **`.hand-drop-zone.drag-over` is drift in three ways** (Material green, 20px radius,
    decorative outline) and the only Shuffler "armed" look. Its *shape* — restate the
    boundary, tint the interior — is good; its values are not. Don't port it.
16. **A bare-`.playmat`-keyed placement rule in `prepare.css` leaks onto `/design`** (whose
    stages carry the real `.playmat` class). Add it to the reset in `design-gallery.css`.
17. **Animations share `game.css`** — consult the animations owner too. Canvas tap motion
    is 0.5s ease-out, matching the Shuffler's card-motion tempo (flip is 0.8s); don't
    invent a third tempo.
18. **`.dev-only` hides, it doesn't style**: dev-mode UI wears the ordinary component plus this
    class. The rule is in `game.css` alone, so on other pages the element shows to everyone. Keep
    its `body:not(.dev-mode)` form; a bare `.dev-only` loses to `.table-section .pushable-flat`.
19. **The wood is a bitmap on the page, on purpose.** `useWood.ts` draws the SVG once; as a live
    background its filters rerun at each zoom step, and Firefox crawls. Its `TILE` is the
    drawing's size and `PLAIN_BROWN` its mean colour (not a token): change them with the
    drawing. A new drawing must tile.
20. **A card menu's lit item is its focused one**, so the mouse moves focus and the lit item
    wears the focus ring for the mouse too: Chrome's `:focus-visible` matches focus moved by
    script. If the lit item goes (Transform, when another player turns the card face down), the
    first item is lit. Don't add a `:hover` look, which would light a second item. The ring reaches 6px
    past an item: the 10px padding and 6px gaps are its room. An outline grows its element's
    radius, so a rounded item would put a third corner inside the square panel. The menu's 12px
    over its card is no more than its border and padding, so the pointer never opens it on an item.

## How tests observe it

- `verify-design-gallery.spec.ts`: stylesheets return 200; card 200×278; `.begin-button`
  border `solid`; focus ring 3px `rgb(221, 199, 221)` at 3px offset — **poll** with
  `toPass`, since `transition: all` animates `outline-width`. A deliberate change updates
  the spec in the same commit.
- `verify-fleet-tokens.spec.ts` (both ships), `html-layout-fleet-tokens.test.ts`,
  `scripts/check-fleet-tokens.sh`: tokens resolve non-empty (assert plumbing, not hexes),
  none re-declared in `styles.css`, Orbitron fetchable. `SHARED_TOKENS` covers
  `--armed-glow`, which the Tabletop's armed-zone ring (`MtgZoneShapeUtil.tsx`) and
  library portal (`LibraryPortalOverlay.tsx`) read. Browsers fetch fonts lazily, so a
  ship with no Orbitron surface must `document.fonts.load` before `check`.
- Also: `verify-game-seat-colors`, `verify-prep-picker`, `verify-modal-focus`, and the
  Tabletop's `verify-shared-tabletop` (a notice covers no zone or seat title at seven window sizes; the Reload modal is centered, holds the focus and outlasts Escape; fingertip on the point, hand up and left of it; a held card's shadow, upright and tapped; the wood moves with the mat; the menu's lit item has the ring; a title's two colours and its width; a missing mat's default picture or plain colour; the dotted line after another player's tap).
- The Tabletop's unit tests sweep the looks: `sharedTabletopLooks.test.ts` (any two title colours
  reach 4.5; a missing mat's plain colour reaches 3 against any sleeve) and `sharedTabletopMenuSpot.test.ts` (the
  menu lies over its card and on the page; when the line shows, and where it ends).
- Visual changes need a rendered screenshot; CSS text can't prove text breathes or aligns.
