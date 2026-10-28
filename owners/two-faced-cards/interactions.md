# Two-Faced Cards Interactions

This is the most cross-cutting feature in the app. Two-faced cards add complexity to almost every feature that touches card display, data, or persistence.

## Depends On

### Scryfall (image URLs + image API)

- Image URLs are **stored** on the card (`imageUris`/`backImageUris`), fetched from Scryfall at ingestion via `src/port-card-images/` (`ScryfallCardImagesGateway` → `POST /cards/collection`). `getCardImageUrl(card, format, face)` prefers the stored URL; `constructCardImageUrl(scryfallId, format, face)` is the fallback.
- Both faces still share the same `cardDefinitionId`. At render the back is read from `card.backImageUris`; at ingestion it comes from `card_faces[1].image_uris`. When stored URLs are absent (legacy data, Scryfall miss), the back falls back to the constructed `face=back` path — so the old "same id, swap the path segment" behavior still exists as the fallback.
- **Why stored:** bare constructed `normal` URLs 404 for freshly-released cards; Scryfall only serves them at the versioned URL (`...jpg?<timestamp>`).
- Scryfall requires a real `User-Agent` (else 400 — Node's default `User-Agent: node` is rejected by their Cloudflare front end, on the image CDN as well as the API). All outbound Scryfall calls go through `fetchScryfall()` in `src/scryfall-http.ts`, which sets it; `/proxy-image` shipped without one and 400'd every card copy until JES-136. Use `fetchScryfall`, not bare `fetch`, for any new Scryfall request.
- If Scryfall's path scheme changes, the stored URLs still work (verbatim from Scryfall); only the fallback `constructCardImageUrl()` in `src/domain-types.ts` would need updating.
- **Only scryfall cards depend on Scryfall.** Archidekt custom cards (`cardSource: "archidekt-custom"`) carry Archidekt-hosted URLs, skip `enrichDeckWithImages`, never hit `constructCardImageUrl`, and `/proxy-image` fetches them with plain `fetch` (no `fetchScryfall`).

### Archidekt custom cards (`cardSource`)

- `convertCustomCard` in `ArchidektDeckToDeckAdapter.ts` builds them from the deck API's `customCards`; id is `uuidv5("archidekt-custom:<id>")` (`src/uuidv5.ts`); two-faced via `isDoubleSidedCustomCard(hasBack, backImageUrl)`.
- One URL per face, copied under every `ImageFormat` (`IMAGE_FORMATS`), so any `getCardImageUrl(card, format, face)` lookup finds a stored value.
- Every Scryfall-specific path must branch on `cardSourceOf(card)`: `getCardImageUrl`, `enrichDeckWithImages`, `/proxy-image`, the Gatherer link.

### Card Repository

- `SqliteCardRepositoryAdapter` stores `card_types` as JSON text column (no `back_face`/`mana_cost`/`cmc`/`oracle_text`), and `card_source` (nullable, ALTER-added; NULL = scryfall)
- The cards table is a gitignored cache; on startup an old-schema table (lacking `card_types`) is DROPped and recreated
- Hydration/dehydration in `src/port-card-repository/hydration.ts` preserves `currentFace`

### Deck Adapters

- **Both adapters share `src/port-deck-retrieval/twoFacedLayouts.ts`** (`isDoubleSidedLayout()` / `DOUBLE_SIDED_LAYOUTS`) — the single source of truth for what's flippable
- Archidekt adapter: `twoFaced = faces.length === 2 && isDoubleSidedLayout(layout)`. `cardTypes` = union of all faces' types. Single-image layouts (`prepare`, `adventure`, `split`, `aftermath`, `flip`) are NOT two-faced but still contribute all their parts' types to `cardTypes`.
- MTGJSON adapter: `twoFaced = isDoubleSidedLayout(layout)`; `cardTypes` = union of the card's types + all `otherFaceIds` faces' types (any layout)
- MTGJSON requires AllIdentifiers data to resolve other faces by UUID (for `cardTypes` and the double-sided guard)
- Archidekt custom cards have no layout: `twoFaced = isDoubleSidedCustomCard(hasBack, backImageUrl)` (same file); `cardTypes` = whitespace split of `frontTypes`/`backTypes`

### Modal System

- Card modal (`views/partials/card-modal.ejs`) receives `currentFace` and renders the flip button conditionally
- Game flip uses `POST /flip-card-modal/` replacing `#card-modal-container`
- Prep flip uses `GET /prep-card-modal/` with `?face=` query parameter
- The Gatherer + Copy utility block comes from one helper, `formatCardModalUtilityLinks(card, face)` (`src/view/play-game/game-modals.ts`), called by all three modal routes (`/card-modal`, `/prep-card-modal`, `/flip-card-modal`). It opens `<div class="card-modal-utility-buttons">` and the caller appends the flip button and closes the div. Change it there, not per route.

### Prep vs Game Id Spaces

- `prepId` (`game_preps`) and `gameId` (`game_states`) are **independent** auto-increment sequences — the same number can name both a prep and an unrelated game
- `validateStateVersion` treats a missing `expected-version` as valid, so a stray game-route call is not caught by the optimistic lock
- Therefore prep surfaces must call prep routes. `FlipRequest` (`{page:"game"|"prep"}`) makes the asking page explicit rather than letting a prepId masquerade as a gameId

### Optimistic Locking

- Both flip routes use `requireValidVersion` middleware
- Flip changes state version (via persist), so stale clients get version errors

## Depended On By

### Library Search (tight coupling)

- Type grouping reads `gc.card.cardTypes` directly at `src/app.ts` (game library modal ~lines 523-528 and prep library modal ~lines 825-830) — no per-request merge, since `cardTypes` is pre-unioned at ingestion
- If `cardTypes` stops being the full union (e.g. an adapter only stores the front type), grouping silently loses groups
- Multi-face cards show in multiple type groups (e.g., Creature and Planeswalker)

### Card Display (every card rendering path)

- `formatCardContainer()` branches on `card.twoFaced` to decide between simple `<img>` and `formatFlippingContainer()`
- Any new card display context must handle the two-faced branch
- The flip container has nested divs that affect CSS selectors — animations targeting `.mtg-card-image` need to reach inside `.flip-container-inner`

### Commander Display

- `formatCommandZoneHtmlFragment()` calls `formatCardContainer()` which handles two-faced commanders
- Commander cards can be two-faced (e.g., Nicol Bolas, the Ravager)

### Card Modal Navigation

- Modal flip preserves `navList` for group-scoped navigation
- Game: `navList` passed in POST body, threaded through to new flip button's `hx-vals`
- Prep: `navList` passed as query parameter in flip button's `hx-get` URL
- If navigation changes, both flip routes need updating

### Game State Persistence

- `PersistedGameCard` includes `currentFace`
- `GameState.flipCard()` mutates `currentFace` on the GameCard
- State migration (v3→v4) defaults `currentFace` to `"front"` for legacy data

### Copy-to-Clipboard

- The modal's Copy button calls `copyCardImageToClipboard(event, cardDefinitionId, face)` (`public/game.js`) with the modal's current face, rendered server-side by `formatCardModalUtilityLinks`. The client no longer parses id or face out of an image URL — that parse always picked the front face, and a custom card's Archidekt URL has no Scryfall id in it to parse. The card name is no longer interpolated into the `onclick`, which also removed an unescaped-apostrophe break.
- The `/proxy-image` route (CORS proxy for copy) **looks up the card** from `cardRepository` to use its stored URL, falling back to `constructCardImageUrl(cardId, "png", face)` when the card isn't cached. It records `card.definition_id` and `card.source` on the span.
- `/proxy-image` fetches scryfall cards via `fetchScryfall()` — see the Scryfall section above — and non-scryfall cards via plain `fetch`. Covered end-to-end (both faces, live CDN) by `test/verification/verify-proxy-image.sh`

### Being-Played Animation

- CSS animation for cards being played must target images inside the flip container's nested structure

### Test Infrastructure

- Test generators (`test/generators.ts`) generate `cardTypes` and a `twoFaced` boolean (no `CardFace`/`backFace`)
- `nicolBolas` fixture in generators is a ready-made two-faced card for tests

### The Tabletop port (card.played sender, JES-127)

- `src/port-tabletop/types.ts` `buildCardPlayedEvent` is the ONE door where a GameCard is serialized for the table. As of cards-come-and-go ticket 08 (2026-08-23), `buildCardPlayedEvent`, `buildCardPlayedFaceDownEvent`, and the new `buildCardDiscardedEvent` all share one private helper, `cardFaceFields(gameCard)`, for the `face`/`frontImageUrl`/`backImageUrl` computation — see watch point 19 and 25.

## Watch Points

These are specific things that could break two-faced cards if changed elsewhere:

1. **CardDefinition changes**: `CardDefinition` is intentionally minimal — identity fields, `twoFaced`, `cardTypes`, plus the optional `imageUris`/`backImageUris` (image URLs) and `cardSource` (absent = scryfall; read via `cardSourceOf`, never `card.cardSource` directly). Don't re-add per-face card _text_ (`manaCost`/`oracleText`/`cmc`/`backFace`); the card image is the source of truth and a future "is this hand worth keeping?" feature should read canonical data from MTGJSON/Scryfall. Image URLs are the deliberate exception — they're read on every render and _are_ the image. If you add a field, both adapters and the SQLite cache schema must populate it. **An optional field with a graceful fallback (like `imageUris`) does NOT require a version bump** — see watch point #9 and the "optional fields" exception in `DESIGN-persistence-versioning.md`.

2. **New card display contexts**: Any new place that renders a card image must handle `twoFaced === true`. Use `formatCardContainer()` rather than building card HTML directly.

3. **CSS selector depth**: The flip container has 3 levels of nesting (`flip-container-outer` → `flip-container-inner` → `img`). CSS rules targeting `.mtg-card-image` or card animations must account for this depth.

4. **Modal re-render on flip**: The modal flip route re-renders the ENTIRE modal. If the card modal template adds new data requirements, the `/flip-card-modal/` route must also provide them.

5. **HTMX swap targets**: The inline flip button's `outerHTML` target differs by page — `#card-N-outer-flip-container-with-button` in a game, `#card-N-container` on the prepare screen (because the container's modal URL carries the face there). Changing either ID scheme, or adding wrapper elements, breaks inline flip on that page. Both come from `formatFlippingContainer`.

6. **Prep flip gaining persistence**: Currently prep flip is stateless (query param) on both surfaces — the card modal (`/prep-card-modal/?face=`) and the inline commander (`/prep-flip-card/?face=`). When this changes, the prep page will need a persistence mechanism for flip state, and **both** prep routes will need to read/write it.

   Note the one-way coupling is **deliberate, not a gap**: the page passes its face to the modal, but flipping in the modal leaves the page alone (Jess, 2026-07-27: "If I flip the card in the card modal, I actually don't want that to change the state on the page"). Don't "fix" it into two-way sync. Guarded by `verify-prep-commander-flip.spec.ts`.

6a. **New prep card surfaces**: Anything new on the prepare screen that renders a two-faced card inline must pass `flipRequest: { page: "prep", prepId }` to `formatCardContainer()`. Omitting it falls back to the game flip route with `gameId` — the JES-90 bug (see "Prep vs Game Id Spaces" above). Note that `renderPrepCommanderCard`'s regex rewrite of `/card-modal/` → `/prep-card-modal/` does **not** cover the flip button, and can't: the flip URL encodes the target face, so it has to be built where `currentFace` is known.

6b. **Don't reach for `hx-vals='js:…'` to pass the face**: it looks like the obvious way to read the `card-flipped` class at click time, and it breaks. `hx-vals` is inherited by descendants (the flip button is one), and htmx appends GET params to an existing query string, producing `?face=back&face=front`. Express reads a repeated key as an array, so a `req.query.face === "back"` check silently falls through to the front face. The face travels in the re-rendered container's URL instead. Full reasoning in [architecture.md](architecture.md#data-flow-flip-on-prep-page).

7. **New deck adapters**: Must determine `twoFaced` via a decider in `twoFacedLayouts.ts` — `isDoubleSidedLayout(layout)` for layout-bearing sources, `isDoubleSidedCustomCard(hasBack, backImageUrl)` for Archidekt custom cards — and a non-Scryfall source must set `cardSource` and store an image URL for every format it will be asked for (no construction fallback exists for it) and set `cardTypes` to the union of ALL faces'/parts' types. Do NOT infer two-faced from "two faces in the data" — split/adventure/prepare cards have two faces but one image (so `twoFaced=false`) yet still contribute both parts' types to `cardTypes`.

8. **Precon deck regeneration**: Required whenever the deck file format changes (bump `PERSISTED_DECK_VERSION` — see [`apps/shuffler/notes/DESIGN-persistence-versioning.md`](../../apps/shuffler/notes/DESIGN-persistence-versioning.md)). When regenerating, AllIdentifiers data must be available for the MTGJSON adapter to resolve other faces. Without it, the adapter throws an error. AllIdentifiers.json now exceeds Node's max string length, so `fetch-mtgjson-precons.ts` stream-parses it with `stream-json` (commit `5b3e5b5`) rather than `fs.readFile` + `JSON.parse`. If you touch `loadCardDatabase()`, keep it streaming — a whole-file read will throw `RangeError: Invalid string length`.

9. **Game/prep state version**: `currentFace` is persisted on `PersistedGameCard`. Persisted state is version-gated and older versions are **rejected**, except where a migration exists: `PERSISTED_GAME_STATE_VERSION` (now **13**) and `PERSISTED_GAME_PREP_VERSION` (4), and `fromPersistedGameState` / the prep routes throw `IncompatibleStateVersionError` / `IncompatiblePrepVersionError` (clear 410 page) for older versions. (8→9 added `mulliganStage`/`mulliganCount` to the envelope; 9→10 removed them again — the mulligan stage/count are now DERIVED from the event log via "deal opening hand"/"mulligan" events; 10→11 made those events atomic with their `moves` so a mulligan is one undoable event; 11→12 renamed `PersistedGameCard.scryfallId` → `cardDefinitionId`, prep 3→4 likewise; 12→13 renamed location type `"Revealed"` → `"LookAt"`, and v12 games are migrated on load by `migratePersistedGameState` in `apps/shuffler/src/port-persist-state/migrate.ts` — no face fields touched.) **If you change the card-data or persisted shapes again, follow the runbook: [`apps/shuffler/notes/DESIGN-persistence-versioning.md`](../../apps/shuffler/notes/DESIGN-persistence-versioning.md)** — a `CardDefinition` field change normally means bumping all three version constants, **unless** the field is optional with a graceful fallback (like `imageUris`/`backImageUris`), in which case old data stays valid and no bump is needed (see the runbook's "optional fields" exception).

   Also: `GameState.mulligan()` resets each returning hand card's `currentFace` to `"front"` as it goes back to the library, so a redrawn two-faced card starts on its front (matching `newGame`). If you add more zone-moving operations that should "reset" a card, consider whether they too should clear `currentFace`.

10. **Single-image multi-face layouts** (`prepare`, `adventure`, `split`, `aftermath`, `flip`): These are deliberately NOT two-faced (no flip button) but DO contribute all their parts' types to `cardTypes`, so they appear under every relevant group in library search (e.g. a Prepared creature shows under both Creature and Sorcery). If a future feature needs both halves shown as images, that's a display feature, not a flip — don't reach for `twoFaced`.

11. **Stale cached deck files**: `twoFaced`/`cardTypes` are baked into `decks/*.json` at download time. Changing adapter logic does NOT retroactively fix already-downloaded decks — they keep their old values until re-downloaded (`npm run deck:download -- <id>` for Archidekt, `npm run precons:fetch-mtgjson -- --convert` for MTGJSON). The deck-file format is version-gated (`PERSISTED_DECK_VERSION`, currently 4 — bumped by the `cardDefinitionId` rename); `LocalFileAdapter` rejects mismatched files, so a format change means regenerating all decks.

12. **Don't collapse `face` and face-down into one bit** (decided 2026-08-07). `face`
    (`front`|`back`) is _which printed side_; face-down is _concealment_, and a two-faced
    card can be played face down — so both axes are reachable in normal play. A one-bit
    "which side is up" model was proposed and **rejected**; don't re-derive it. Corollary
    that catches people: `face: "back"` is **unreachable on a one-faced card** — a
    one-faced card turned over is face-down. If you find yourself wanting `face: "back"`
    for a card with one printed side, you want face-down instead.

13. **"Flip" is a Shuffler-only word; the Tabletop says Transform.** On the
    Shuffler a one-faced card **cannot** be flipped (no affordance; `GameState.flipCard()`
    throws). On the Tabletop a two-faced card Transforms (a physical event) and **any** card
    can Turn Face Down, because it's a physical object. Never write "flip" in Tabletop code,
    UI, telemetry, tests or docs. Do not "fix" the Shuffler to allow flipping one-faced cards,
    and do not port the Shuffler's `twoFaced` gate onto Turn Face Down. Full
    table lives in [tabletop.md](tabletop.md) § "Face and face-down are two axes" (source of
    record); the fleet-wide summary is the "Flip / Transform / Face-down" row of
    `notes/fleet-domain-map.html` § Translations at the borders.

14. **Face-down is modeled only on the Tabletop — and both the gesture and both
    renderings are now built.** Ticket 02 (2026-08-07, `c956949`) gave it a home:
    `faceDown: boolean` in the `mtg-card` shape's `props`. Table-layout ticket 17
    (2026-08-08, `0a768e6` + `bfdc877`) built the sleeved half:
    `MtgCardShapeUtil.component()` renders a **sleeved + faceDown** card as the bare solid
    `sleeveColor` rectangle, with the color **baked into the shape's props at mint time**
    by `cardArrival.ts` (legal because sleeve color is a game constant — see watch point
    17). **Physics ticket 17 (2026-08-09, `eb24a4f`) built the rest**: the shape gained
    `cardBackImageUrl: string | null`, baked at mint from `playerArea.cardBackImageUrl`
    (same game-constant argument), and the **unsleeved** faceDown branch now renders it
    as an `<img>` — falling back to a flat `#3a3a3a` rectangle when no card back was
    baked in (a seat that predates the prop, or redeploy-wiped seat memory). A new
    tldraw `ContextMenu` (`CardContextMenu.tsx`) provides "Transform" (`props.face` swap,
    gated on `backImageUrl !== null`) and "Turn face down"/"Turn face up" (convergent
    `props.faceDown` toggle across the selection) — the first code anywhere in the
    Tabletop to write either field. `faceDown` is no longer hardcoded `false` after
    arrival; it's still `false` at mint (unchanged). Still nothing on `CardDefinition`,
    `GameCard`, `PersistedGameCard`, or in `contracts/` (concealment-wise) — the gesture
    is entirely table-local; a Shuffler "Play Face-Down" button remains dropped to the
    Mural-parity buoy list.

15. **Concealment is depicted, never enforced — and no gesture may be gated on control.**
    The leak question this owner raised (a face-down card's identity is readable by every
    client through synced tldraw props) was resolved by **not guarding it**, on Jess's
    principle in `notes/DESIGN-the-table-vision.md` § Principles: _"everything that can be
    done by one player is doable by any player."_ The Tabletop has **no ownership or
    permission model**. Two standing consequences: identity stays in `props` on a face-down
    card, and **never gate a flip / turn-over / peek on who controls the card** — that
    design space is closed, not unexplored. Related: the old "`gameCardIndex` never leaves
    the Shuffler" rule **was reversed and is now built** (buoy `let-gamecardindex-out`,
    landed 2026-08-10 — see watch point 21) — don't cite the old rule as binding. Full reasoning in [contract.md](contract.md) and [tabletop.md](tabletop.md).

16. **Face state in the card modal is now strongly observable — resolved 2026-08-07.**
    Previously there was no `data-face`, no class, and no face-dependent text in the modal (a
    DFC's `card.name` is the whole `"Front // Back"` string, so the modal title and `alt` are
    identical on both faces), which meant a flip test could pass without a flip. Fixed by
    adding `data-current-face="<%= currentFace %>"` to `.card-modal-overlay` in
    `views/partials/card-modal.ejs` — a pure additive attribute, `currentFace` was already
    threaded into the template. Consequences:
    - **Inline surfaces**: still assert `.flip-container-outer.card-flipped`. It's
      server-rendered, so it's true the moment the htmx swap settles — no animation wait.
      `verify-prep-commander-flip.spec.ts` does exactly this.
    - **In the modal**, assert `.card-modal-overlay`'s `data-current-face` attribute — works
      identically on game and prep. The older indirect observables (`img.modal-card-image`'s
      `src` on both pages; on prep only, the flip button's `hx-get` target face) still work
      and are documented in
      [architecture.md](architecture.md#how-to-tell-which-face-is-showing-observables-for-tests)
      but `data-current-face` is now the first choice, and the only strong one available in
      the **game** modal (whose flip button is a `hx-post` to a toggling route, identical on
      both faces).
    - **The gap this closed**: both `foundFlipCard` loops in
      `test/verification/verify-library-grouping.spec.ts` used to click the modal flip button
      and assert only that the position indicator was unchanged — the property genuinely
      under test (flipping must not renumber group-scoped navigation), but also what a
      swallowed click produces. Both loops now additionally assert
      `await expect(cardModal).toHaveAttribute('data-current-face', 'back', { timeout: 3000 })`
      after the click, in both the game and prep flow, so a swallowed click now fails the test
      instead of passing silently.
17. **tldraw shape-selection/drag mechanics moved to its own owner** (2026-08-07). The
    `onClick`-defers-selection quirk found while fixing `959831c` (drag picking up the
    wrong card) is pure tldraw `SelectTool` mechanics, not a card-face concern — it and its
    watch points now live in `owners/tabletop-shape-mechanics/`. Consult that owner, not
    this one, for anything touching click/drag/selection behavior on `MtgCardImageShapeUtil`
    or its successors (including ticket 02's `mtg-card` rewrite).

18. **Sleeve color is a separate prop, never smuggled into `backImageUrl` — decided
    ticket 11, BUILT ticket 17 (table-layout, 2026-08-08, `0a768e6` + `bfdc877`).**
    `sleeveColor` (optional hex) travels as its own field on `seat.joined` player data
    (not a data: URI, not a Shuffler-served image — it's _player identity_ and counters
    need the raw hex); the Shuffler's `SeatJoinedEvent`/`buildSeatJoinedEvent` carry it,
    sourced from the prep. `cardBackImageUrl` is **omitted when a sleeve is defined** —
    enforced on both ships (`buildSeatJoinedEvent` on the Shuffler, `tableFurniture.ts`
    on the Tabletop) — and `sleeveColor` wins if both arrive; the Tabletop 400s a
    non-`#rrggbb` value. `contracts/payloads/seat.joined.v1.json` now records all of
    this. At card arrival `cardArrival.ts` bakes the seat's sleeve into the `mtg-card`
    shape's props (`sleeveColor: playerArea.sleeveColor ?? null`) — sleeve never enters
    the `card.played` payload; it comes from **seat memory** — legal because **sleeve
    color is a game constant** (chosen pre-game, immutable mid-game; that immutability
    is what dissolved ticket 02's "never bake per-card" rule). This owner's invariant
    held and stays binding: **`backImageUrl: null` ⇔ no printed back exists** is
    untouched; `sleeveColor` is its own nullable prop, mirroring `backImageUrl`.
    Rendering as decided (three branches in `MtgCardShapeUtil.component()`): sleeved
    face-down / library pile = solid sleeve rectangle; face-up sleeved card = image
    centered inside the sleeve frame (proportional padding `w*0.03`; **square corners**
    since `e53a27e`, 2026-08-09 — Jess: "sleeves are rectangular", the ticket-17
    `w*0.05` radius was removed);
    unsleeved cards keep today's look (unsleeved face-down deferred to ticket 06 —
    watch point 14). The "until sleeve selection exists" comment on `cardBackImageUrl()`
    in `apps/shuffler/src/port-tabletop/types.ts` was updated as this watch point asked.
    **No `card.played` rev** — held. Jess's stated future (not v1): a sleeve may someday
    carry an image URL and two colors (front border vs back).

19. **`face` rides only events that show a card; removal events are faceless — decided
    (cards-come-and-go ticket 02, 2026-08-08), and `card.discarded` is now built
    (cards-come-and-go ticket 08, 2026-08-23).** The event vocabulary sorts
    card events into face-carrying and faceless by one question: does this event reveal
    or choose a face? `card.played` and the new `card.discarded.v1` carry `face` (a
    discard shows the card publicly); `card.returned.v1`, `undo.card.played.v1`,
    `undo.card.discarded.v1`, and the `commanders` entries on `seat.joined` carry
    **none** (commanders always arrive in the command zone face up; transforming one
    afterward is table-local). When adding a new card event kind, apply the same
    question — don't cargo-cult `face` onto it. Two corollaries: `card.played.v1`'s
    `zoneHint` narrows to `stack | battlefield` (graveyard traffic moves to
    `card.discarded`), and the commanders' required display fields
    (`cardName`/`frontImageUrl`/`backImageUrl`) make `seat.joined` a **second sender
    site** bound by the `backImageUrl`-derived-from-`twoFaced` rule (see
    [tabletop.md](tabletop.md#watch-points)), with the same test treatment as
    `cardPlayedEvent.test.ts`. They are on-schema and required for every commander;
    `backImageUrl` itself must be present and may be either a string or `null`.

    **Hardened, not just decided (shuffler-spine-sse-subscriber ticket 01, 2026-08-20):**
    `contracts/payloads/card.returned.v1.json` now exists and enforces this rule at the
    schema level — `"face": false` in `properties` explicitly blacklists the field, rather
    than relying on it being merely undeclared under the schema's `additionalProperties:
    true` policy. Guards against a sender that copies `card.played`'s shape by habit. See
    [contract.md](contract.md#cardreturnedv1--the-faceless-removal-events-schema-built).
    Contract-only: no sender or subscriber wired to this schema yet.

    **`card.discarded.v1` built end to end, Shuffler side (cards-come-and-go ticket 08,
    2026-08-23).** `contracts/payloads/card.discarded.v1.json` is `card.played.v1`'s shape
    minus `zoneHint` — required `card`, `face`, `frontImageUrl`, `backImageUrl`,
    `cardName`, `owner`, `isCommander`; optional `gameCardIndex` — since graveyard *is*
    this event's meaning, there's no zone left to hint at. `buildCardDiscardedEvent` +
    `sendCardDiscardedToSpineBestEffort` (`src/port-tabletop/types.ts` /
    `src/port-spine/sendToSpine.ts`) are best-effort, mirroring the `card.played` senders.
    Two call sites switched from `sendCardBeforeMutate(...,"graveyard",...)` to this new
    sender: `POST /discard-card/:gameId/:gameCardIndex` (discard-from-hand) and `POST
    /mill/:gameId` (mill the top library card) in `src/app.ts`. **Corollary landed
    alongside**: `card.played.v1.json`'s `zoneHint` enum narrowed from
    `stack | battlefield | graveyard` to `stack | battlefield` — graveyard traffic now
    only ever travels as `card.discarded`, never as a `card.played` with a graveyard hint.
    `card.played-face-down.v1.json`'s `zoneHint` was narrowed the same way for consistency
    (a face-down play was never a discard anyway). `GameState`/`GameCard` are untouched —
    this is purely which event kind gets sent to the Spine. Tests:
    `test/port-tabletop/cardDiscardedEvent.test.ts` (envelope shape, no `zoneHint`
    property at all — not just narrowed) and `test/port-spine/cardDiscardedContract.test.ts`
    (schema conformance, both a directly-built event and the real
    `sendCardDiscardedToSpineBestEffort` send), mirroring the `card.played` equivalents.
    See [contract.md](contract.md).

20. **The library-entry face/faceDown reset only covers "library" — there is no "hand"
    zone to also cover** (physics ticket 17, 2026-08-09). Ticket 06 phrased the reset
    as "a card returning to hand or library" resets both axes; `MtgCardShapeUtil`'s
    `NON_BATTLEFIELD_ZONES` set (and the wider zone model) has no `hand` zone anywhere
    in this codebase, so the implementation — and the ticket file itself, corrected in
    `ff5d58a` — honestly says "library" only. If a `hand` zone is ever added, this reset
    needs to cover it too; don't assume it already does because the ticket's prose once
    said "hand or library."
    20a. **`CONTEXT-MAP.md` now exists at the repo root (2026-08-10) and carries the
    fleet-wide "Flip / Face-down" translation, sourced from tabletop.md.** `notes/GLOSSARY.md`
    gained an authoritative "Face-down" entry (the two-axis model, corrected during review —
    see below) that other docs, including this KB's own README/interactions/tabletop.md
    backreferences, now point to instead of re-explaining the model inline. tabletop.md's copy
    of the ship-comparison table stays as this owner's own source-of-record detail (deliberately
    not deduplicated). **No code changed** — this is domain/glossary work for the
    `face-down-is-a-real-thing` TODO item, not the wire-level `faceDown` field or a Shuffler
    "Play Face-Down" button (both remain out of scope, tracked separately). - **Correction caught in review**: the GLOSSARY entry's first draft claimed a two-faced
    card "cannot be turned face down" — wrong. Verified in
    `apps/tabletop/src/client/CardContextMenu.tsx`: "Turn face down"/"Turn face up" applies
    uniformly to any selected card regardless of `backImageUrl`/twoFaced; only "Flip" is
    gated on `backImageUrl !== null`. Fixed wording (now in both GLOSSARY.md and
    CONTEXT-MAP.md): Flip and Turn-face-down/up are two separate gestures — a two-faced card
    cannot turn face down _as its Flip action_, but it absolutely can via the generic
    Turn-face-down/up gesture, same as a one-faced card. - `apps/shuffler/src/port-tabletop/types.ts` gained a documentation-only comment after the
    `CardPlayedPayload` doc block, noting no field there models face-down, pointing readers at
    `notes/GLOSSARY.md`/`CONTEXT-MAP.md` (both since superseded — see 20b), and stating this is Tabletop-side physics-map work,
    not a Shuffler TODO. No field, type, or schema changed.
    20b. **`CONTEXT-MAP.md` was deleted and GLOSSARY's Face-down / Transform / Flip entries
    removed (2026-10-11).** The fleet-wide translation is now the "Flip / Transform /
    Face-down" row of `notes/fleet-domain-map.html` § Translations at the borders; the
    detailed table's home is [tabletop.md](tabletop.md) § "Face and face-down are two axes".

21. **`mtg-card` gained `owner` and `isCommander` — table-layout ticket 18 (2026-08-09).**
    `mtg-card.props` gained `owner: string` (seatId) and `isCommander: boolean`
    (`apps/tabletop/src/shared/mtgCardShape.ts`) — first-class, schema'd, synced, granting
    **no capability** (any player can still move any card; the arming/hit-testing side of
    this belongs to `owners/tabletop-shape-mechanics/`, not this owner). This resolves the
    tension `tabletop-physics` ticket 02 left open (no owner/seat field at all) — the design
    ticket (`.scratch/tabletop-table-layout/issues/08-commander-in-command-zone.md`)
    explicitly amended that closed decision: owner is real domain state on the card, not a
    derived/local-only rendering value. `card.played.v1.json` gained both as **required**
    fields, edited in place (no v2) — the same posture as `face`/`frontImageUrl`/
    `backImageUrl` in ticket 12, though those weren't `required`; this is the precedent that
    a required-field addition to v1 was accepted without a schemaVersion bump (see
    [contract.md](contract.md)). `buildCardPlayedEvent`
    (`apps/shuffler/src/port-tabletop/types.ts`) sets `isCommander:
    gameCard.isCommander`. **`owner` is its own explicit parameter of
    `buildCardPlayedEvent`, decoupled from `initiator.seatId`** (seat/session
    attribution ticket 07, 2026-08-19) — the function signature is now
    `(gameCard, instanceId, initiator, owner, zoneHint, tableName)`, not derived from
    `initiator.seatId` internally. The one production call site,
    `sendCardPlayedToSpineBestEffort` (`apps/shuffler/src/port-spine/sendToSpine.ts`),
    still passes `game.seatId` for both `initiator.seatId` and `owner`, so the
    observable payload value is unchanged today — this only decouples the shape,
    paired with ticket 01 (already merged) which made the Tabletop read
    `payload.owner` for placement instead of `initiator.seatId`. The two are free to
    diverge once code passes cards into another seat's `PlayerArea`.
    - **`seat.joined` is now a second sender site bound by watch point 18's
      `backImageUrl`-derived-from-`twoFaced` rule, not just `card.played`.**
      `seat.joined.v1.json` gained an optional `commanders` array (0-2 entries); every
      entry requires `card`, `cardName`, `frontImageUrl`, and `backImageUrl`.
      **No `face` field on a
      commander entry** — commanders always arrive face up; the Tabletop hardcodes
      `face: "front"`, `faceDown: false` when minting (`seatJoined.ts`), matching the
      vocabulary-ticket table above (`commanders` is faceless).
    - **Test treatment**: `apps/shuffler/test/port-tabletop/gateways.test.ts` gained a
      `"buildSeatJoinedEvent commanders"` describe block (0/1/2 commanders, backImageUrl
      derivation, no `face` on the entry) — the same convention `cardPlayedEvent.test.ts`
      established for `card.played`. Any future display field added to one sender site's
      schema should get the equivalent case on both.
    - **Ghost copies are `tabletop-shape-mechanics`' concern, not this owner's** — a locked,
      faded (`opacity: 0.3`) second `mtg-card` minted per commander, with a
      `` `ghost:${instanceId}` `` instance id so it never collides with the real card's dedup
      key (watch point above: dedup is on `props.instanceId`). Noted here only because it
      shares the card shape and the `owner`/`isCommander` props.

22. **`gameCardIndex` now rides `card.played`, for real — `let-gamecardindex-out`, built
    2026-08-10.** The old ban (watch point 15's history) is not just lifted in principle
    anymore; it's a live, populated field. `card.played.v1.json` gained optional
    `gameCardIndex: integer` as a **top-level sibling** of `card`/`face`/`zoneHint`/etc —
    not nested inside `card`, not required. `CardPlayedPayload` in
    `apps/shuffler/src/port-tabletop/types.ts` made it a **required TS field**, and
    `buildCardPlayedEvent` populates it from `gameCard.gameCardIndex` on every send — so
    every `card.played` event now actually carries the card's alphabetical rank in the
    initial decklist array (not library order, which is shuffled). `seat.joined.v1.json`
    gained the identical optional top-level field for schema symmetry, but **nothing
    populates it** — `seat.joined` has no single "the card" concept to hang an index on
    (asymmetric with `card.played`, the same shape of asymmetry this KB already tracks for
    `face` on commander entries). `apps/tabletop/src/server/cardArrival.ts` and
    `seatJoined.ts` accept the optional field in their local payload interfaces but the
    Tabletop **does not consume it anywhere** — no new prop on `mtg-card`, no rendering
    change. If a future ticket wants the Tabletop to _use_ `gameCardIndex` (e.g. showing a
    decklist position), that's new work, not something this change already wired up.
23. **A schema constraint can drift from what the real sender sends — the `owner.minLength`
    bug (2026-08-16).** `card.played.v1.json`'s `owner` field had `minLength: 8`, sized for
    the pre-Spine short-GUID `seatId`. Once `sendCardPlayedToSpineBestEffort`
    (`apps/shuffler/src/port-spine/sendToSpine.ts`) started setting `owner:
String(game.spineSeatNumber)` — a bare 1-4 seat number — every real `card.played` event
    started failing Spine ingestion validation, silently (best-effort send, so it just logged
    a warning). Fixed: `minLength` loosened to `1`. **The general lesson**: a field's schema
    constraint must be checked against what the actual sender populates, not against the
    history of what it used to populate — and the Shuffler now has a test for this
    specifically (`apps/shuffler/test/port-spine/cardPlayedContract.test.ts`, using
    `apps/shuffler/test/port-spine/contractValidation.ts`), the Shuffler's first
    contract-conformance test on an event it _sends_ (the Tabletop and Spine only ever
    validated on _receipt_ before). If you change what any `card.played` field's sender
    populates, or the schema's constraint on it, run this test — it's the fast way to catch
    a mismatch before a live Spine does.

24. **A sibling event kind, `card.played-face-down`, mints a card concealed from birth
    (card-played-face-down tickets 01–03, all landed).** Same payload shape as
    `card.played` (identical required fields), different `name` — a deliberate separate
    event kind, not a `faceDown` flag on `card.played` (Jess: "this isn't a variant of
    'play,' it's a different thing, game-wise"). The Tabletop's `spineEventDispatch.ts`
    routes both names to `applyCardArrival`; `contractValidation.ts` registers a second
    payload validator (`"card.played-face-down:1"`); `cardArrival.ts` peeks at the
    envelope name before validating and mints `faceDown: true` instead of the previous
    hard-coded `false` — no other field changes, nothing is nulled for concealment
    (identity and both image URLs still travel in `props`, per this owner's "concealment
    is depicted, not enforced" rule). No shape-type or render change was needed; the
    existing `faceDown` branch in `MtgCardShapeUtil.component()` already covered it.
    **Fixing this surfaced a fleet-wide contract bug**: `envelope.v1.json`'s `name`
    pattern didn't allow hyphens, so `card.played-face-down` itself failed envelope
    validation — widened to allow `-` in name segments (backward compatible, affects the
    Spine and both TS apps). Full detail in [contract.md](contract.md) and
    [tabletop.md](tabletop.md).
25. **`card.played-face-down` is a third sender site bound by the `backImageUrl`-derived-
    from-`twoFaced` rule — built card-played-face-down ticket 03, 2026-08-21.**
    `apps/shuffler/src/port-tabletop/types.ts` gained `CardPlayedFaceDownPayload` +
    `buildCardPlayedFaceDownEvent` alongside `CardPlayedPayload`/`buildCardPlayedEvent`
    — a deliberate field-for-field duplicate (per `.scratch/card-played-face-down/spec.md`,
    kept separate so the two event kinds can diverge later without a retroactive schema
    bump), but the face/image computation itself (`face`, `frontImageUrl`, and the
    `twoFaced`-gated `backImageUrl`) is factored into one shared private helper,
    `cardFaceFields(gameCard)`, called by both builders. **If you add a fourth
    face-carrying sender site, extend `cardFaceFields` (or replace it with something both
    call) rather than re-copying the `twoFaced ? … : null` gate a third time** — this is
    now the second time watch point 19/#18's sharp edge showed up as copy-paste risk (the
    first was `seat.joined`'s `commanders` array, watch point 21). **Ticket 08 (2026-08-23)
    followed this advice for the fourth face-carrying sender site**: `buildCardDiscardedEvent`
    also calls `cardFaceFields(gameCard)`, so `card.played`, `card.played-face-down`, and
    `card.discarded` now all share the one computation in `src/port-tabletop/types.ts`.
    `seat.joined`'s `buildSeatJoinedCommander` (`src/port-spine/join/SpineJoinAdapter.ts`, a **different
    file**) still carries its own independent copy of the `twoFaced ? ... : null` gate,
    not a call to `cardFaceFields` — "four sender sites share the rule" does not mean all
    four call one function; two functions implement it today (`cardFaceFields` for the
    three `port-tabletop/types.ts` builders, `buildSeatJoinedCommander` for
    `seat.joined`), and both must be kept honest against `card.twoFaced`. Trigger: a "Play Face
    Down" button on the hand card modal only (`formatModalCardActionsForHand`,
    `apps/shuffler/src/view/play-game/game-modals.ts`) — not on Look At (formerly Revealed), per spec.md —
    sends `req.body["face-down"] === "true"` through `sendCardBeforeMutate` →
    `sendCardPlayedToSpineBestEffort`'s new trailing `faceDown` param
    (`apps/shuffler/src/port-spine/sendToSpine.ts`), which picks the builder. `GameState`/
    `GameCard`/`game.playCard()` are untouched — concealment is not domain state on the
    Shuffler, only which event kind got sent. See [contract.md](contract.md) for the
    schema and the "why a separate event kind, not a flag" rationale. With tickets 01–03
    all landed, the full loop (Shuffler button → Spine → Tabletop mint) is live end to
    end.

26. **`card.played.v1`/`card.played-face-down.v1`'s `zoneHint` is now marked
    `"deprecated": true` in the contract, still required — `zonehint-deprecation`,
    2026-08-23.** Every played card has landed on the Stack regardless of `zoneHint`
    since 2026-08-16 (`applyCardArrival` in `apps/tabletop/src/server/cardArrival.ts`
    always calls `stackCardPosition`), and `card.discarded.v1` never carried the field
    at all — so no receiver has read `zoneHint` for a while; this change only makes that
    inertness explicit in the schema and removes the now-pointless read-side plumbing.
    Senders keep populating it (`zoneHintForPlay()` in
    `apps/shuffler/src/port-tabletop/types.ts` is unchanged — still computed, still
    threaded into `buildCardPlayedEvent`/`buildCardPlayedFaceDownEvent`), so this is a
    read-side-only change: `apps/shuffler/src/app.ts`'s `sendCardBeforeMutate` no longer
    sets a `"zone.hint"` span attribute; `apps/tabletop/src/server/cardArrival.ts` no
    longer destructures `zoneHint` off the incoming envelope or sets a `"zone.hint"` span
    attribute, and its now-unused local `ZoneHint` type and `CardPlayedPayload.zoneHint`
    field were deleted (`CardPlayedPayload` is now just a type alias for
    `CardArrivalPayloadCommon`, which never had `zoneHint`). No behavior change. The field
    was later removed from the wire entirely (schemas, Shuffler builders, test payloads);
    see `contract.md`'s "`zoneHint` removed" section.

27. **Card identity is `cardDefinitionId`, fleet-wide — a clean break (branch
    `card-definition-id`: `c9b5e942` contracts, `70b10265` Tabletop, `0a6c52dd` Shuffler).**
    The field that names our card identity is `cardDefinitionId` everywhere:
    `CardDefinition`, `PersistedGameCard`, the card repository's `card_definition_id`
    column, the `mtg-card` shape prop, and `card.cardDefinitionId` in the v2 schemas. The
    value is still a Scryfall printing id, so `scryfallId` stays only where it names
    Scryfall's id: `constructCardImageUrl`'s param, `src/port-card-images/`, MTGJSON types.
    **Don't reintroduce `scryfallId` as our identity name**, and when you pass a
    `cardDefinitionId` to a Scryfall edge, the rename happens at that call.
    - **No reader accepts v1** card-bearing events (Spine rejects as `UnknownEvent`,
      Tabletop answers 400 / `arrival.outcome=invalid` + `log.warn`). `face` rules are
      unchanged in v2. See [contract.md](contract.md).
    - **Shuffler persistence:** game state 12, prep 4, deck 4 (`PersistedDeck.version` stays
      2). Older state is rejected, not migrated; prep adapters throw
      `IncompatiblePrepVersionError` before hydrating, and `/prep-table-look` maps it to
      404. The card repository's stale-schema check tests for `card_definition_id`. The
      198 deck files were rewritten (key + version) with `cardTypes` unchanged, so
      `twoFaced`/`cardTypes` survived — no re-download.
    - **Tabletop:** the stored-shape rename runs as a tldraw props migration
      (`mtgCardShapeMigrations`, `RenameScryfallId: 1`, in `src/shared/mtgCardShape.ts`) —
      see [tabletop.md](tabletop.md). `POST /api/tables/:slug/cards/return` takes
      `cardDefinitionId`.
    - Span attribute is `card.definition_id` on both ships.

## Not Related To

### Sleeve carries to the game screen (`sleeve-carries-to-game`, 2026-08-09)

The `/prepare` picker's sleeve color and playmat image path now ride onto the game itself:
`GameState.newGame()` gained two trailing optional params (`sleeveColor`, `playmatImagePath`),
snapshotted from `prep.sleeveColor`/`prep.playmatImagePath` at both `/start-game` and
`/restart-game` call sites in `src/app.ts`, stored as new optional fields directly on
`GameState`/`PersistedGameState`, and rendered: `formatLibraryStack()` takes an optional
third `sleeveColor` param and (via new helper `formatLibraryCardBack()`) renders a sleeved
back as a flat `background-color` rectangle instead of the `CARD_BACK` `<img>`;
`formatGamePageHtmlPage()` writes the picked playmat as an inline
`style="background-image: url(...)"` on `.playmat.playmat-game`.

**This is orthogonal to two-faced cards, confirmed rather than assumed**: no changes to
`CardDefinition`/`CardFace`, `getCardImageUrl`, or any event-contract face field. The
sleeve/playmat fields live on `GameState`/`PersistedGameState` (game-wide table look), not on
`GameCard`/`PersistedGameCard` (per-card face state) — a two-faced card's `currentFace` and
flip button are untouched, and `formatCardContainer`/`formatFlippingContainer` (the
two-faced-card rendering path) were not touched by this change. `formatLibraryStack()` renders
the library **pile** (three generic card backs), which was already "Not Related To" two-faced
cards' back **face** before this change (see the Card Back section below) — sleeving the pile
doesn't change that.

**No naming collision, confirmed by grep before implementing**: the Tabletop already has an
unrelated `sleeveColor?: string` on `apps/tabletop/src/server/rooms.ts`'s seat-joined player
data (table-layout ticket 17, see [tabletop.md](tabletop.md) watch point 17) — a _different
type_, arriving over the wire from a _different_ Shuffler send site
(`buildSeatJoinedEvent`/`SeatJoinedEvent`, not touched by this change). This change's
`sleeveColor` is Shuffler-only, read straight off `prep`/`game` for local rendering; it has no
wire representation and isn't sent anywhere. Same field name, same eventual source (the prep's
sleeve pick), two independent call sites — worth knowing if a future ticket wants to unify
"the Shuffler's own library rendering" with "what the Tabletop was told at seat.joined."

**No persistence version bump** — `PERSISTED_GAME_STATE_VERSION` stayed at **11**. Both new
fields are optional with a graceful fallback (undefined ⇒ render exactly as before), the same
"optional fields" exception already used for `tableName`/`playerName`/`seatId`/`cardInstanceId`
and (in this owner's own history) `imageUris`/`backImageUris`. Confirmed the actual constant
value in code (`src/port-persist-state/types.ts`) before relying on it in tests, rather than
assuming from the last KB entry that mentioned a version number.

**Sleeve-corner CSS rule extended to the Shuffler's library stack**, matching the Tabletop's
square-corner precedent (table-layout ticket 17, `e53a27e`, 2026-08-09 — "sleeves are
rectangular"): `.library-card-back.sleeved` in `public/playmat.css` zeroes `border-radius` and
suppresses the `::before` pseudo-element, so a sleeved library pile reads as flat rectangles
like the Tabletop's sleeve rendering, not like the rounded `CARD_BACK` image it replaces.

Tests: `apps/shuffler/test/GameState-tableLook.test.ts` (round-trip through persist/reload,
and the no-pick case leaves both fields undefined), `apps/shuffler/test/view/active-game-page.test.ts`
(playmat background-image present/absent), and cases added to
`apps/shuffler/test/view/library-components.test.ts` (sleeved vs unsleeved library stack HTML).

### Card Back (library face-down rendering)

The MTG card back image (`/images/mtg-card-back.jpg`, `CARD_BACK` constant) is the generic card back shown for library cards. It is unrelated to two-faced cards' **back face**: don't confuse "card back" (the picture) with "back face" (the second printed side of a two-faced card).

Note the 2026-08-07 nuance: the _concept_ of a face-down card **is** this owner's territory (it's the second axis alongside `face` — see watch points 12–15), but `CARD_BACK` today is only library-stack decoration, not modeled state. When face-down becomes real, `CARD_BACK` (or a sleeve image) is what renders it — the picture stays a rendering detail, the concealment is the state.

Ticket 02 settled _where the picture lives_ on the Tabletop as "not on the card" — `faceDown` resolving against the seat's `cardBackImageUrl` — because baking per-card would mean rewriting every shape when someone changes sleeves mid-game. **Table-layout ticket 11 (2026-08-08) amended this, and ticket 17 built it the same day**: sleeve color is a game constant (never changes mid-game), so per-card baking is legal — the Tabletop server bakes the seat's `sleeveColor` into the shape's props at mint time (`cardArrival.ts`), dodging the client-side seat-lookup gap. `cardBackImageUrl` remains the rendering for _unsleeved_ seats only. See watch point 17.

Also note (KB gap closed 2026-08-08): the **library furniture image is a second consumer of the card back** — whatever renders a seat's face-down cards (sleeve rectangle or standard back) must render its library pile the same way. Ticket 17 honored this: `mtg-zone` props gained `sleeveColor: string | null` (set only on a sleeved seat's library zone), `MtgZoneShapeUtil` renders a sleeved pile as the bare sleeve rectangle, and both renderings share `LIBRARY_PILE_INSET = 12` from `apps/tabletop/src/shared/mtgZoneShape.ts`.

### Deck Selection Search

The text filter on the deck selection page (`deck-selection.js`) is a UI filter for finding decks, not cards. Unrelated to two-faced card display or data.
