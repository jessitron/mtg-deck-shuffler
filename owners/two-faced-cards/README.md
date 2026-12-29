---
name: two-faced-cards
kind: feature
---

# Two-Faced Cards — a fleet-scoped feature owner

## The Charge

**A card has faces; face is state, not identity.** Identity is `cardDefinitionId` — the
exact printing, all faces. Which face is showing travels with the card instance and is
never part of identity.

**Face is two axes, never one bit:**

| Axis          | Values            | Means                               | Shows                       |
| ------------- | ----------------- | ----------------------------------- | --------------------------- |
| **face**      | `front` \| `back` | which **printed side** is chosen    | that side's image           |
| **face-down** | yes \| no         | **concealment** — identity hidden   | card back or sleeve         |

- `face: "back"` is unreachable on a one-faced card. A one-faced card turned over is
  face-down.
- A two-faced card can be played face down; the chosen `face` rides underneath.

**Vocabulary differs by ship — the asymmetry is the point:**

|                | Shuffler                                          | Tabletop                                                     |
| -------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Word           | "flip"                                            | **Transform**; separately **Turn Face Down / Up**            |
| What it is     | private inspection of the other printed face      | Transform: swap printed face. Turn Face Down: concealment    |
| One-faced card | cannot flip; no affordance; `flipCard()` throws   | cannot Transform; can Turn Face Down                         |
| An event?      | no — flip is a UI concern                         | physical gestures (`card.transformed`, `card.turnedFaceDown` spans) |

Never write "flip" in Tabletop code, UI, telemetry, tests or docs. Fleet-wide summary:
`notes/fleet-domain-map.html` § Translations at the borders.

**Not every card comes from Scryfall.** `cardSource: "archidekt-custom"` cards have a
UUIDv5 `cardDefinitionId` (of `archidekt-custom:<id>`) and Archidekt-hosted images. Nothing
is derivable from their id; their stored URLs are the only images. They can be two-faced
and can be commanders. Face rules are unchanged for them.

## Standing decisions — do not reopen

1. **The card image is the source of truth.** `CardDefinition` holds identity plus
   `twoFaced`, `cardTypes`, optional `imageUris`/`backImageUris`, optional `cardSource`. No
   per-face text (`backFace`, `manaCost`, `oracleText`, `cmc`). Image URLs are the
   exception because they *are* the image.
2. **`twoFaced` means "a second image exists"**, not "two entries in the faces array".
   Split, adventure, aftermath, flip and `prepare` layouts have two faces in the data and
   one image: `twoFaced = false`, but all parts' types go into `cardTypes`.
3. **Concealment is depicted, never enforced.** Identity and both URLs stay in tldraw
   `props` on a face-down card. Everything one player can do, any
   player can do. Never gate Transform, turn-over or peek on who controls or owns
   a card. `owner` is a fact, not a permission.
4. **`face` rides only events that reveal or choose a face.** `card.played`,
   `card.played-face-down`, `card.discarded` carry it. `card.returned`, `undo.*`, and
   `seat.joined` commanders carry none (a card removed from play has no face up), nor does
   `card.moved` (a move reveals nothing). Ask that question for every new card event kind.
5. **Face-down is its own event kind, `card.played-face-down`**, not a flag on
   `card.played` (it is a different thing in the game). Keep the schemas separate.
6. **Tabletop Transform is table-local.** The Shuffler keeps its own `currentFace`; no
   inbound `card.transformed` toward the Shuffler. Divergence accepted.
7. **Leaving the table resets both axes** to `face: front, faceDown: false`. On the
   Tabletop this happens on library entry (`cardZoneEntry.ts`) and on the command snap
   (`commanderSnapPartial` in `cardCommandZoneSnap.ts`, on every gated snap: "face-up"
   means front face up). A commander that reaches the command zone without the snap keeps
   its face. The Shuffler does the same in `mulligan()` and `newGame`. No `hand` zone exists
   on the Tabletop; if one is added, it needs the reset too.
8. **No `twoFaced` flag on the wire or the shape.** `backImageUrl !== null` ⇔ a printed
   back exists. See watch point 1 for what that costs the sender.
9. **Sleeve is never smuggled into `backImageUrl`.** `sleeveColor` is its own prop. "Card
   back" (the generic picture, `CARD_BACK`) is not "back face" (a printed side).
10. **Shuffler prep-page flip is stateless and one-way.** The page tells the modal which
    face to open on; flipping in the modal leaves the page alone. Don't build two-way sync.

## Where it lives

### Shuffler (`apps/shuffler/`)

| Concern | Location |
|---|---|
| Types | `CardDefinition` (`twoFaced`, `cardTypes`, `imageUris`, `backImageUris`, `cardSource`) in `src/types.ts`; `GameCard.currentFace` in `src/port-persist-state/types.ts` |
| Who is two-faced | `src/port-deck-retrieval/twoFacedLayouts.ts`: `isDoubleSidedLayout(layout)` (`transform`, `modal_dfc`, `reversible_card`, `double_faced_token`) and `isDoubleSidedCustomCard(hasBack, backImageUrl)`. The single decider. |
| Adapters | Archidekt (`twoFaced = faces.length === 2 && isDoubleSidedLayout`; `convertCustomCard` for custom cards), MTGJSON (`isDoubleSidedLayout`; `cardTypes` resolved via `otherFaceIds`, needs AllIdentifiers) |
| Images | `getCardImageUrl(card, format, face)` prefers stored URLs; falls back to `constructCardImageUrl(scryfallId, …)` for scryfall cards only (`src/domain-types.ts`). Fetched at ingestion by `src/port-card-images/` (`enrichDeckWithImages`; back from `card_faces[1]`). Stored because bare constructed URLs 404 for new cards. |
| Scryfall HTTP | `fetchScryfall()` in `src/scryfall-http.ts` — sets the `User-Agent` Scryfall requires. Never bare `fetch` for Scryfall. |
| Card cache | `SqliteCardRepositoryAdapter`: `card_types`, `image_uris`, `back_image_uris`, `card_source` columns |
| Flip state | `GameState.flipCard()`; routes `POST /flip-card/:gameId/:i` (inline) and `POST /flip-card-modal/:gameId/:i` (re-renders the whole modal, threads `navList`) |
| Prep flip | `GET /prep-card-modal/:prepId/:i?face=` and `GET /prep-flip-card/:prepId/:i?face=` — stateless |
| Rendering | `formatCardContainer()` branches on `twoFaced` → `formatFlippingContainer(gameCard, flipRequest)` in `src/view/common/shared-components.ts`. `FlipRequest = {page:"game", gameId, expectedVersion?} \| {page:"prep", prepId}` |
| Modal utility links | `formatCardModalUtilityLinks(card, face)` in `src/view/play-game/game-modals.ts`, used by all three modal routes. Copy passes `cardDefinitionId` + face; Gatherer hidden for custom cards |
| Copy proxy | `/proxy-image` looks up the stored URL; `fetchScryfall` for scryfall, plain `fetch` for custom |
| Library grouping | reads `gc.card.cardTypes` (pre-unioned at ingestion) |
| Play face down | "Play Face Down" on the hand card modal only (`formatModalCardActionsForHand`) |
| CSS | flip mechanics in `public/game.css`, `public/prepare.css`; modal flip button in `public/playmat.css` |

Flip container DOM — three levels, which CSS and animations must reach through:

```
div.flip-container-with-button
  div.flip-container-outer [.card-flipped when back showing]
    div.flip-container-inner
      img.two-sided-back
      img.two-sided-front
  button.flip-button
```

### Events (`contracts/payloads/*.v2.json`, senders in `apps/shuffler/src/port-tabletop/types.ts`)

- Identity: `card: { cardDefinitionId, instanceId, cardSource? }`. `cardSource` sent only
  when not scryfall (`cardSourceField()`); absent means scryfall.
- Face-carrying payloads require `face`, `frontImageUrl`, `backImageUrl` (string or null),
  `cardName`, `owner`, `isCommander`.
- `card.returned.v2` and `card.moved.v1` declare `"face": false`, so a sender copying
  `card.played`'s shape fails validation. Use the same pattern for every faceless card event.
- Concealment is not in any payload field; it is the event kind.

### Tabletop (`apps/tabletop/`)

- The card is a custom `mtg-card` shape (`src/shared/mtgCardShape.ts`,
  `src/client/shapes/MtgCardShapeUtil.tsx`). Face-relevant props: `cardDefinitionId`,
  `cardSource`, `frontImageUrl`, `backImageUrl: string | null`, `face`, `faceDown`,
  `sleeveColor: string | null`, `cardBackImageUrl: string | null`. `sleeveColor` and
  `cardBackImageUrl` are baked from seat memory at mint (sleeve is a game constant).
- Props changes go through `mtgCardShapeMigrations` — add a step, never start a new
  sequence; `down` must work for old clients mid-deploy.
- Mint sites all go through `mtgCardShape()` in `src/server/tableFurniture.ts`:
  `card.played`, `card.played-face-down` (mints `faceDown: true`), `card.discarded`,
  `seat.joined` commanders (hardcoded `face: front`, `faceDown: false`) and their ghosts.
- Rendering in `MtgCardShapeUtil.component()`: sleeved + faceDown → sleeve rectangle;
  sleeved face-up → image inside a square-cornered sleeve frame; unsleeved face-up → image
  for `face`; unsleeved faceDown → `cardBackImageUrl`, else flat `#3a3a3a`. The library pile
  (`MtgZoneShapeUtil`) must render the same way as that seat's face-down cards.
- Gestures: `src/client/CardContextMenu.tsx` is the only gesture that writes `props.face`
  and `props.faceDown`; the zone arrivals in decision 7 reset them as `onTranslateEnd`
  partials. "Transform" shows when any selected card has `backImageUrl !== null`; "Turn face
  down/up" applies to any card. Menu mechanics belong to `owners/tabletop-shape-mechanics/`.
- Dedup and removal look cards up by `props.instanceId`, never by
  `cardDefinitionId + face`. One MDFC transformed is still one instance.
- The shared tabletop (`/tt/<name>`) keeps `face`, `faceDown` and both URLs on `Card`, set in
  `server/sharedTabletop/spineFeed.ts`; sleeve and card back on `Seat`. `client/sharedTabletop/CardPicture.tsx` draws
  cards, and the library pile through the same `CardBack`. It owes Transform, Turn Face Down and decision
  7's reset: a card left lying on a library keeps its face. A refused return is no exit: same face.

## Watch points

1. **`backImageUrl` must be gated on `card.twoFaced`**, never on whether `backImageUris`
   happens to be stored. Gating on storage makes a two-faced card whose image fetch missed
   arrive with `null` — silently untransformable. Two implementations hold this rule:
   `cardFaceFields()` (shared by the three builders in `port-tabletop/types.ts`) and
   `buildSeatJoinedCommander()` in `src/port-spine/join/SpineJoinAdapter.ts`. A new
   face-carrying sender calls `cardFaceFields`, not a fresh copy of the gate.
2. **New card display contexts** must handle `twoFaced`. Shuffler: `formatCardContainer()`.
   Tabletop: honor `face`, never assume front, on both tabletops. The sync harness's `TableState`
   (`apps/tabletop/test/sync/tableState.ts`; `sharedTabletop/simulatedSharedTabletop.ts` fills it too) folds both
   axes into `face: front|back|down`; split it before either gesture joins the harness's actions.
3. **New prep surfaces** must pass `flipRequest: { page: "prep", prepId }`. `prepId` and
   `gameId` are independent sequences, and `validateStateVersion` accepts a missing
   version, so a prep id sent to a game flip route mutates an unrelated game.
4. **Don't pass the face via `hx-vals='js:…'`.** It's inherited by the flip button, htmx
   appends to the existing query string, Express reads `?face=back&face=front` as an array,
   and the route serves the front face. The face travels in the re-rendered container's URL.
5. **HTMX swap targets differ by page**: `#card-N-outer-flip-container-with-button` in a
   game, `#card-N-container` on prep (its modal URL carries the face). Renaming either ID
   or adding a wrapper breaks inline flip.
6. **Modal template changes**: `/flip-card-modal/` re-renders the entire modal, so it must
   supply any new template data and keep threading `navList`.
7. **New deck sources** must use a decider in `twoFacedLayouts.ts`, set `cardTypes` to the
   union of all faces' types, and — if not Scryfall — set `cardSource` and store a URL for
   every `ImageFormat` (there's no construction fallback).
8. **Every Scryfall-specific path branches on `cardSourceOf(card)`**: `getCardImageUrl`,
   `enrichDeckWithImages`, `/proxy-image`, the Gatherer link. Read through `cardSourceOf`,
   never `card.cardSource` directly.
9. **Persisted shape changes** to `CardDefinition` or `PersistedGameCard` follow
   `apps/shuffler/notes/DESIGN-persistence-versioning.md`. An optional field with a graceful
   fallback needs no version bump. `currentFace` must survive any migration.
10. **Deck files bake `twoFaced`/`cardTypes` at download.** Adapter changes don't fix
    existing `decks/*.json`; regenerate. `fetch-mtgjson-precons.ts` must keep stream-parsing
    AllIdentifiers (a whole-file read throws `RangeError: Invalid string length`).
11. **Zone-moving operations** that "reset" a card should consider resetting
    `currentFace` (Shuffler) or both axes (Tabletop), per decision 7.
12. **Schema constraints vs real senders**: run
    `apps/shuffler/test/port-spine/cardPlayedContract.test.ts` and its siblings after
    changing any sender field or schema constraint. Display fields added to one sender
    site get the matching test case on the others (`cardPlayedEvent.test.ts`,
    `gateways.test.ts` › `buildSeatJoinedEvent commanders`).
13. **A new Tabletop gesture that writes `face`/`faceDown`** follows `CardContextMenu`'s
    `commit()` pattern: `markHistoryStoppingPoint` + `updateShapes`, so it undoes as one step.
    Don't add a selection clear; `clearStaleSelectionOnPointerDown` handles that centrally.

## Observing face state in tests

- Inline (game and prep): `.flip-container-outer.card-flipped`. Server-rendered, so it's
  present when the swap settles. Both images are always in the DOM; image presence proves
  nothing.
- Card modal (game and prep): `.card-modal-overlay[data-current-face]`. The game modal's
  flip button is identical on both faces, so a click-only assertion can pass on a
  swallowed click; assert the attribute.
- Fixture: `nicolBolas` in `apps/shuffler/test/generators.ts` is a ready two-faced
  commander.
