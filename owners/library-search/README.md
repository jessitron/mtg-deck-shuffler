---
name: library-search
kind: feature
---

# Library Search — a Shuffler feature owner

This file is everything this owner knows. It records what is true now and what must stay
true. History lives in `git log -- owners/library-search/`.

## The Charge

**When a card says "search your library for a Forest," the player can find it.** The library
modal lists every card whose `location.type === "Library"`, alphabetical by default, with an
optional Group by Type view. Clicking a name overlays the card modal. Library search is the
*browse* step; the card modal is the *act* step. Together they are the whole flow.

Library search **displays**; it never changes the library. Showing a list must not reorder,
shuffle or mutate anything.

## Standing decisions — do not reopen

1. **Display order is not library order.** `GameState.listLibrary()` returns position order
   (0 = top) and must stay that way: draw, Put on Top and Put on Bottom depend on it. The
   routes sort their own mapped copy. Never make `listLibrary()` sort by name.
2. **Alphabetical is the default; position order is one click away.** `?order=position`
   shows `listLibrary()`'s order. Jess asked for the toggle directly after alphabetical
   shipped alone; don't remove either side. Reason for the default: you're finding a card,
   not reading positions, and you shuffle afterward anyway.
3. **Sort key is the canonical card name** (`card.name`; `"Front // Back"` for a two-faced
   card), never a face name. A flipped card doesn't move in the list. See
   `notes/GLOSSARY.md` "Card vs Face".
4. **No rules enforcement.** No auto-shuffle after a search, no restriction on what you can
   pick. The player shuffles by hand.
5. **`cardTypes` is pre-unioned at ingestion** across every face and part (transform, MDFC,
   split, adventure, prepare). The routes and template never merge faces. A multi-face card
   appears in every group its parts belong to.
6. **One EJS template for both pages, grouping done inline in it.** No separate grouping
   module.
7. **Focus handling is generic.** `public/modal-focus.js` traps focus, sets `inert`, and
   restores focus for every `#modal-container`/`#card-modal-container` consumer. The library
   template only carries static `role="dialog" aria-modal="true" tabindex="0"` on
   `.modal-overlay`. Write no library-local focus code.
8. **The order toggle's look is a candidate**, staged on `/design` with `badge-candidate`.
   Consult `owners/fleet-design-language/` before reusing or restyling it.

## Where it lives (`apps/shuffler/`)

| Concern | Location |
|---|---|
| Game route | `GET /library-modal/:gameId` in `src/app.ts` — `fromPersistedGameState` → `listLibrary()`; card modal URLs carry `?expected-version=` |
| Prep route | `GET /prep-library-modal/:prepId` in `src/app.ts` — `createPrepViewHelpers(prep).libraryCards`; no version |
| Mapping | both routes map to `{ name, gameCardIndex, cardTypes, colorIdentity }`, then sort by `name.localeCompare` unless `order === "position"` |
| Template | `views/partials/library-modal.ejs` — `buildModalUrl(groupBy, order)`, `KNOWN_TYPE_ORDER`, `typeIcon()`, grouping |
| Entry, game | `#library-search-button` in `src/view/play-game/library-components.ts` |
| Entry, prep | `#prep-library-search-button` and `.library-stack-clickable` in `views/partials/playmat-prepare.ejs` |
| Auto-open | `public/modal-query-params.js`: `?openLibrary=true[&groupBy=type][&order=position][&openCard=N]` |
| Group-scoped nav | `src/navList.ts`: `resolveNavListNavigation()`, `navListQueryParam()` |
| Card modal actions | `formatModalCardActionsForLibrary()` in `src/view/play-game/game-modals.ts`: "Look at", "Put in Hand". Prep card modal is view-only |
| Type icons | CSS masks on `data-icon`, files in `public/icons/card-types/`; Land icons tinted from `colorIdentity` via `--mana-W/U/B/R/G` (gradient when multicolor) |
| CSS | `public/playmat.css` (modal, toggles, `.card-type-*`, list) and `public/prepare.css` (also styles `.library-search-list`, `.library-card-item`; prep loads both) |

Grouping: `KNOWN_TYPE_ORDER` is Creature, Planeswalker, Instant, Sorcery, Enchantment,
Artifact, Battle, Land; unknown types follow alphabetically; a card with no types goes to
"Other". Cards land in groups in the order the route sent them, so a sorted array is sorted
within each group for free.

## Watch points

1. **The two toggles are orthogonal.** `buildModalUrl` always carries both `groupBy` and
   `order` forward, and writes only `order=position` (alphabetical is implicit). A change to
   one toggle's URL that drops the other param silently resets it. A new modal param must
   reach four places: both routes, `buildModalUrl`, and `modal-query-params.js` (which must
   use its direct-ajax path whenever any param is present, for game and prep).
2. **The two routes are copies.** Any change to params, mapping or sorting goes in both
   `/library-modal` and `/prep-library-modal`.
3. **navList keeps prev/next inside a type group.** The grouped view appends
   `navList=<indices>` to each card-modal URL, choosing `?` or `&` by whether the template
   already has a query string — the prep template has none, the game one has
   `expected-version`. Every card-modal route must thread navList through prev/next and
   flip: `/card-modal` and `/prep-card-modal` read it from the query, `POST
   /flip-card-modal` from the body, the prep flip from its `hx-get` URL. Without navList,
   nav falls back to zone order.
4. **`gameCardIndex` is the modal-link key.** Never swap in `cardInstanceId` (that's the
   table-facing identity).
5. **New deck sources must fill `cardTypes`** with the union of all faces' types, or cards
   fall into "Other". Archidekt custom cards build it from `frontTypes`+`backTypes` and
   exclude supertypes, matching Scryfall; if supertypes leak in, a "Legendary" group
   appears. `colorIdentity` is optional; without it Land icons are untinted. Deck files
   bake `cardTypes` at download — regenerate precons after an adapter change.
6. **Modal stacking.** The library modal lives in `#modal-container` (shared with table,
   history, debug and error modals; closed by `GET /close-modal`, Escape or overlay click).
   The card modal overlays it in `#card-modal-container`. z-index: game menu panel 500 <
   `.modal-overlay` 1000 < `.card-modal-overlay` 2000. Keep the library modal above the
   menu. Renaming either container or the shared `.modal-*` classes breaks this feature.
7. **The card modal's library actions are the "pick" half.** Changing or removing
   `formatModalCardActionsForLibrary`'s actions changes what a search can accomplish.
8. **The prep stack is clickable; the game stack isn't.** `formatLibraryStack()` is shared,
   and on the game page the stack takes draw/drag gestures. Make prep-only changes in
   `playmat-prepare.ejs`, not in `formatLibraryStack()`.
9. **Stale persisted versions** answer 410 Gone with the "older, incompatible format"
   message, like the game and prep pages; they are not span errors. Version-12 games are
   migrated on load, so they still open. `verify-library-modal-old-version.spec.ts` covers
   both routes.

## How tests observe it (`apps/shuffler/test/`)

- `verification/verify-library-alphabetical-order.spec.ts` — default alphabetical order,
  ungrouped and within groups, after a shuffle, game and prep; the Order Toggle block covers
  switching to Position and surviving the Group by Type toggle.
- `verification/verify-library-grouping.spec.ts` — group headers, group-scoped nav, flip
  preserving navList (game and prep).
- `verification/verify-prep-library-click.spec.ts` — prep stack opens the modal.
- `verification/verify-modal-focus.spec.ts` — focus trap, opened via `.search-button`.
- `navList.test.ts` — navList parsing.
- Stable selectors: `#library-order-alphabetical`, `#library-order-position`,
  `#library-group-by-type-toggle`, `#library-modal-close`, `.card-type-header`,
  `.card-name-link`.
