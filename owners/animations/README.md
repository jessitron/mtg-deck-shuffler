---
name: animations
kind: feature
---

# Animations Feature

*Paths under `.scratch/` in this knowledge base cite specs and tickets retired to git history. `git log --all --oneline -1 -- <path>` finds the commit that deleted one; `git show <sha>^:<path>` reads it.*

**Owner**: Animations Agent

Animations provide visual feedback for card actions during gameplay and page transitions. They help players understand what just happened — a card was drawn, played, shuffled, or rearranged.

## Why It Exists

In physical Magic, card actions are inherently visible — you see the card move from your hand to the table. In this digital app, HTMX swaps replace DOM content instantly, so without animations the player has to mentally reconstruct what changed. Animations bridge that gap.

## Quick Links

- [Architecture](./architecture.md) - How animations work with HTMX, CSS, and JS
- [History](./history.md) - How animations evolved, what was tried and abandoned
- [Interactions](./interactions.md) - Connections to other features
- [Files](./files.md) - All files involved, grouped by role

## Users

Same as the app: people Jessitron invites for remote MTG games. Animations serve new players especially — experienced users already know the layout, but newcomers need visual cues to understand card movement.

## Design Philosophy

- **CSS-driven**: Animations use CSS `@keyframes` and `transition`, not JS animation libraries. This keeps them performant and declarative.
- **Class-based triggers**: Server-side TypeScript adds CSS classes based on `WhatHappened` (what changed in game state). The browser animates on render.
- **No animation library**: No FLIP, no View Transitions API, no GreenSock. Pure CSS + minimal JS class application.
  - Careful with "no FLIP": what's banned is *measuring an unknown delta at runtime*. A local
    catch-up transition off a **known constant** delta (the Tabletop's ±90° tap swing) is the
    same mechanism as the card flip and is explicitly allowed. See architecture.md.

## Animation Inventory

| Animation | CSS Class | Status | Duration | Trigger |
|-----------|-----------|--------|----------|---------|
| Card slide left/right | `.card-moved-left`, `.card-moved-right` | Working | 0.5s | `WhatHappened.movedLeft/Right` |
| Card drop from side | `.dropped-from-left`, `.dropped-from-right` | Working (a bit weird) | 0.5s | `WhatHappened.dropppedFromLeft/Right` |
| Library shuffle | `.shuffling` on `.library-stack` | Working | 1.5s | `WhatHappened.shuffling` (from `shuffle()` and `mulligan()`) — class is never removed; see architecture.md |
| Deck tile fade-in | `.precon-tile` with `fadeInTile` | Working | 0.4s + stagger | CSS animation-delay on load |
| Card flip | `.card-flipped` on `.flip-container-outer` | Working | 0.8s | CSS transition on class toggle |
| Button shimmer | `.start-game-button:hover::before` | Working | 0.8s | CSS hover pseudo-element |
| Hand-symbol drag reorder (easter egg) | `.hand-symbol.dragging` (opacity/scale, shared with `.card-container.dragging`) | Working | instant DOM move, no keyframe | drag/drop onto any `.hand-drop-zone` (lands beside that zone's `.hand-slot`); position kept in `sessionStorage`, not `WhatHappened` |

Everything above is **Shuffler-side** (`apps/shuffler/`). The one Tabletop animation:

| Animation | Where | Status | Duration | Trigger |
|-----------|-------|--------|----------|---------|
| Tap / untap swing (90°) | Tabletop, `MtgCardShapeUtil` `component()` | **Working** (`65276e6`, physics ticket 15) | 0.5s ease-out (Jess overrode this owner's 0.8s lean) | `props.tapped` changing on the synced `mtg-card` shape (toggled by `onClick`; tldraw's rotate handle stays reserved for free rotation, never repurposed for tap) |
| Hosted counter's tap catch-up (rotation + orbit) | Tabletop, `MtgCounterShapeUtil` `component()` | **Working** (`6713421` rotation-only, extended `2026-08-12` with orbit compensation) | 0.5s ease-out, matching the card's own swing | Host card's `props.tapped` changing, read via `useValue` inside the counter's shape util |

It uses **WAAPI `element.animate()`** rather than a CSS transition, because the Tabletop
still has no ship-local stylesheet (`tabletop-css-tokens` in `TODO.md`). This owner's
`-review` approved that as within the spirit of "CSS-driven, no animation library" — it's
the platform's declarative animation API with constant keyframes, not a JS animation
library. Decisions: `.scratch/tabletop-physics/issues/05-rotate-to-tap.md`,
implementation ticket `.scratch/tabletop-physics/issues/15-tap-animation.md`.
Counter catch-up landed in `ce10da28`.
