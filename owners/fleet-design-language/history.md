# History

This file is cleared occasionally to save context. It mostly exists to satisfy the agent's need to record its work.
If you really need the details, find more in git history.

## 2026-10-27 — Reveal becomes Look At (`315a614c`, merge `bc015d4e`)

Vocabulary rename, no appearance change: `.reveal-button` → `.look-at-button`, grid-area
`reveal` → `look-at` (in `game.css` and the `design.ejs` specimen's inline
`grid-template-areas`), `#revealed-cards-section`/`.revealed-cards-area` →
`#look-at-section`/`.look-at-area`, `revealed-cards-components.ts` → `look-at-components.ts`.
The button label is sentence-case "Look at", against this owner's Title Case recommendation;
left open as choice 9 in open-choices.md for Jess.

## 2026-10-27 — hand drop zones across a line break (`d35c2492`)

Each hand card now sits in a `.hand-slot` with absolute drop zones on both sides at ∓45px;
the 10px spacing moved from in-flow zones (80px, −35px margins) to `column-gap`. Same
footprint, same `.drag-over` look (its known drift — Material green, 20px radius,
decorative outline — left untouched, still in open-choices' cleanup list). This owner's
review blocked twin highlighting: lighting both overlapping zones would double the
translucent fill. Side effect accepted: the wrap point can shift ~10px, since a gap takes
no width at a line end, and the old lone-trailing-zone wrap glitch is gone.
