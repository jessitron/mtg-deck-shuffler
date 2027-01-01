# CLAUDE.md — the Shuffler

Guidance for Claude Code when working in `apps/shuffler/`. Fleet-level guidance
(owners, workflow, telemetry key sourcing) is in the repo-root `CLAUDE.md`.

**All paths in this file — and every path in `apps/shuffler/notes/` — are relative to
`apps/shuffler/`.** So `src/app.ts` means `apps/shuffler/src/app.ts`. Commands
(`./run`, `./verify.sh`, `./deploy.sh`, `npm start`) are run **from `apps/shuffler/`**;
`npm run build` and `npm test` also work from the repo root, where they pass through
to the workspace.

This ship's seamap: `SEAMAP.md` (in this directory).

Architecture, boundaries and invariants live in the domain map: `../../notes/fleet-domain-map.html`.

**Don't work around a problem that actually belongs in another ship.** If a bug's root
cause lives in the Tabletop or the Spine, fix it there — don't paper over it locally (e.g.
loosening a timeout in one ship instead of having another send a heartbeat, which is what
actually happened once, between the Tabletop and the Spine). Cross-ship work doesn't need a
stop-and-ask: say you're crossing into that ship, then fork a subagent to make the fix there
— it should read that ship's own `CLAUDE.md` before touching anything. Never make another
ship's edit inline yourself, and never settle for a symptomatic fix here when the real fix
is elsewhere.

## Project Overview

MTG deck shuffler web app for remote Magic play. Loads precon Commander Decks from MTGJSON or custom decks from Archidekt, displaying card info for remote gameplay via Mural/Miro and Discord.

**Application Flow**: Home → Deck Selection → Deck Review → Play Game

## Architecture

- **Frontend**: HTML with HTMX for interactivity. Custom JS for tracing and HTMX-incompatible interactions.
- **Templating**: Two systems for page *bodies*, one shared page shell:
  - **EJS templates** (`views/`): Informational and pre-game pages. Use `res.render("template-name")`.
  - **TypeScript functions** (`src/view/`): Active gameplay pages returning HTML strings. Use `res.send(formatSomethingHtmlPage(...))`.
  - **The `<head>` comes from one place** for both: `formatHtmlHead` in
    `src/view/common/html-layout.ts` (tokens.css first, fonts, browser-tab-id + tracing
    bootstrap). EJS pages reach it through `views/partials/head.ejs`, a thin adapter
    exposed via `app.locals`; that adapter is also the one spot that adds `site.css`
    (which must never reach `/game`).
- **Backend**: Express.js server
- **Build**: TypeScript → JavaScript in `dist/`

## Testing Guidelines

- Use generators in `test/generators.ts` for Deck objects. For PersistedGameState, instantiate GameState with generated Deck and call methods.
- (Fleet-wide rule, repeated here because it matters: no mocks, only fakes.)
- **Jest can't import `src/app.ts`** (TS1343 on `import.meta`), so a test that hits a route
  has to be a Playwright spec under `verify.sh`.
- To test a span helper, export the pure function that maps inputs to attributes and test
  that; don't `jest.spyOn` the tracing library.

## UI Style

**Before adding or changing any UI, consult the design owner** —
`owners/fleet-design-language/`, consulted per `owners/PROTOCOL.md` (context, review, update).
Look at **`/design`** first: the component gallery renders every component using the
app's own stylesheets, so it can't drift from the app. Add a specimen there in the same
commit that adds a component.

The short version:

- **Square corners except on physical round elements** (cards, playmats, count discs) — with
  one decided refinement not yet swept into the CSS: **soften what you press.**
  `--radius-soft: 4px` on pressables, `0` on flat surfaces, physical objects keep their real
  radii (Jess, 2026-08-06). *The line falls at "do you touch it", not at "is it small."*
  **The token exists** in `packages/design-tokens/tokens.css` (shared, because a tldraw shape
  passes a radius from TypeScript where no stylesheet reaches) — but the 13 radius values
  still in the CSS are drift awaiting that sweep, not precedent.
  Both play pages put a playmat on screen: `class="playmat playmat-prepare"` on `/prepare`,
  `class="playmat playmat-game"` on `/game`. Same domain object, **one appearance, two
  scales** — the `/game` one used to be called `.page-container`, which hid that fact
- **The playmat's shared looks live in the bare `.playmat` rule in `public/playmat.css`**
  (art, `border: 10px solid black`). Page modifiers carry only layout and `border-radius`
  (80px game / 20px prepare — radius is a matter of scale, Jess 2026-08-07). The three
  selectors are equal specificity; both pages now load `playmat.css` before their own
  modifier sheet (as of 2026-08-07), so a property added to the bare rule is overridden by
  the modifier on both pages, consistently. Keep each property in one place, never both —
  that discipline matters regardless of load order
- **Never write a raw hex.** Use a token. The fleet's shared ones — the identity palette,
  `--narrow-border`, the mana colours, the three `--font-*` roles and `--radius-soft` —
  live in `packages/design-tokens/tokens.css`
  (`@fleet/design-tokens`), served here at `/fleet/tokens.css` and loaded by the Tabletop
  too, so the two ships share one dictionary. They are **not** mirrored in
  `public/styles.css`, which now holds only `--background-color`. Material and
  Bootstrap defaults already in the CSS are drift, not precedent — don't copy them
- **Orbitron for chrome, Ovo for content** (card names are content). Risque only on site
  pages. No fourth typeface. **Write the role token, never the face:**
  `font-family: var(--font-chrome)` / `var(--font-content)` / `var(--font-display)`, from
  `packages/design-tokens/tokens.css`. All 39 literals were swept onto these on 2026-08-07;
  the only `font-family` literals left in the CSS are `monospace` and `inherit`. The
  typeface *names* still appear in the two `<head>` sources (the Shuffler's one shell,
  `formatHtmlHead` in `src/view/common/html-layout.ts`, and the Tabletop's `index.html`) —
  that's the Google Fonts `<link>` fetching the files, which no token can reach, so a new
  page needs **both** the token in its CSS and its `additionalFonts` entry
- **Every interactive element gets a visible `:focus-visible` state — and it's already
  written** (`shuffler-design-choices` choice 5): one global rule in `public/styles.css`
  draws `3px solid var(--light-pink)` at `outline-offset: 3px` on every `a`, `button`,
  `input`, `select`, `textarea`, `summary` and `[tabindex]`. **Don't add per-component focus
  rules, and never write `outline: none`.** If a new control isn't one of those tags, give it
  a real tag or a `tabindex` so the global rule reaches it. `outline` is now the focus
  channel app-wide — use `border` or `box-shadow` for decoration on anything focusable
- **Every button presses the same way** (`shuffler-design-choices` choice 1): `.pushable-flat` in
  `public/styles.css` — `translateY(-4px)` at rest, `-6px` on hover (springy, 250ms),
  `-2px` on press (34ms snap), plus a matching box-shadow bevel. No `outset`/`inset`
  borders for press feedback. Colors stay per-site (own fill, own darker shadow color) —
  don't reach for `.pushable-flat`'s default dark-pink just because it's the class name
- **The Big Fat CTA is its own button kind, not a big primary button.**
  `.begin-button` (BEGIN, Shuffle Up) keeps white fill + the signature chunky `10px
  solid` light-pink border — only the press physics above are shared with other
  buttons. Don't recolor it to match primary/secondary buttons elsewhere
- The card is the layout unit: **200 × 278**
- The site pages (/, /choose-any-deck) have different styles from the play pages
  (/prepare, /game)
- `playmat.css` is shared by game and prepare; `game.css` and `prepare.css` are
  page-specific; `site.css` is the site pages; `styles.css` is global (reset, `.pushable-flat`,
  the focus ring, `--background-color`) — the **shared tokens live outside the ship**, in
  `packages/design-tokens/tokens.css`, served at `/fleet/tokens.css`. Watch for the
  modal, flip, and library-list blocks, which are currently duplicated across files
- **Appearance in the shared sheet, placement in the page sheet.** A component on both play
  pages declares how it *looks* once in `playmat.css`, as a **bare class selector**; each
  page sheet says only where it *sits*. `.game-title` (the deck-title plaque) is the worked
  example. Don't write `.some-parent .the-component` for appearance — it unstyles the
  component the moment it moves

## Key Files

**Application Core**:

- `src/app.ts` - Express routes and middleware
- `src/server.ts` - Server initialization and dependency creation
- `run` - Shell script that sources `.env` and runs the app. Jess uses this

- `Dockerfile` - Multi-stage build; its build **context is the repo root** (npm workspaces keeps the lockfile there)
- `deploy.sh` - Build, push to ECR, apply `k8s/`. Run from `apps/shuffler/`. Ends by checking that the live
  pages render (`scripts/check-shuffler-pages.sh`), and fails if they don't

**Views** (EJS templates):

- `views/index.ejs`, `docs.ejs`, `about.ejs`, `choose-any-deck.ejs`, `prepare.ejs`
- `views/partials/` - Shared components (header, footer, head, deck-selection-precon, deck-selection-archidekt)

**Views** (TypeScript):

- `src/view/play-game/` - Active game screen components
- `src/view/common/` - Shared components and layout
- `src/view/debug/` - Debug utilities
- `src/view/error-view.ts` - Error page

**Styles**:

- `packages/design-tokens/tokens.css` (**repo root, not this ship** — the fleet's shared tokens, served at `/fleet/tokens.css`), `public/site.css` (site-wide), `styles.css` (global reset, `.pushable-flat`, the focus ring, `--background-color`), `playmat.css` (shared by game and prepare), `game.css`, `prepare.css`, `deck-selection.css`, `docs.css`
- `/design` → `views/design.ejs` — the component gallery (see UI Style above).
  `public/design-candidates.css` holds proposals not yet adopted; `public/design-gallery.css`
  holds gallery chrome and mocks of settled Tabletop components, and must never be copied into the app

## Development Commands

**Build & Run:** (from `apps/shuffler/`, except where noted)

- `npm run build` - Compile TypeScript (also works from the root)
- `npm run clean` - Remove `dist/` (also works from the root)
- `npm start` - Build and run
- `PORT=3344 ./run` - Run with `.env` (preferred). Must be from `apps/shuffler/`
- `npm install` - Run this **from the root**; the lockfile lives there

Use `PORT=3344` to avoid conflict with Jess's testing server on the default port.
To run the whole fleet (Spine + Tabletop + Shuffler together), use `./run` from the
repo root — see the root `CLAUDE.md`.

**Deck Management Scripts:**

- Updating the precon list (`precons:fetch-mtgjson`, `decks:backfill-images`, `decks:backfill-set-names`): see "Downloading precon decks" in `README.md`. Use `--skip-existing` to keep the diff clean.
- `npm run deck:download -- <deckId>` - Download a specific Archidekt deck by ID
  - Example: `npm run deck:download -- 14669648`
  - Saves to `decks/deck-<deckId>.json` in internal format (includes Scryfall image URLs)
- `npm run card:inspect -- <deckId> <nameSubstring>` - Dump raw Archidekt `oracleCard` data for matching cards
  - Example: `npm run card:inspect -- 23735063 Studious`
  - Useful for diagnosing layout/faces issues (e.g. why a single-faced card is treated as two-faced)

## Testing

Verify changes with (from `apps/shuffler/`):

- `npm run build`
- `npm run test`
- `PORT=3344 ./run` - Verify app starts, click through to what you changed
- `./verify.sh` - Playwright verification (builds, starts on a random high port, runs the specs)
  - Forwards its arguments to `npx playwright test`, so `./verify.sh verify-yo-fast-start`
    runs just the specs matching that name — full server lifecycle, one spec's runtime
- **Hit-testing the hand needs a tall viewport.** The hand sits below Playwright's default
  720px, where `elementFromPoint` returns null — a spec can "fail" on old and new code
  alike. Use `test.use({ viewport: { width: 1280, height: 1600 } })`. And Playwright's
  simulated drag fires `dragover` only on mouse moves, so nudge 1px after arriving at a
  drop zone (`dragTo` in `verify-hand-drop-zones-no-op.spec.ts`)

**The suite traces itself.** `test/harness-telemetry/` holds a Playwright reporter that sends
spans about the *run* — one trace per run, a span per spec, test and step (every `page.goto`,
every `waitForTimeout`) — to service **`mtg-fleet-verify`**, team `modernity`, env `local`.
`verify.sh` prints the run id; group by `verify.run.id` to isolate one run. Things to know:

- **The service name is written in code, not from `OTEL_SERVICE_NAME`**, and nothing telemetry-ish
  is `export`ed after `.env` is sourced — exporting it would rename the app server too and
  silently move its spans. **Never swap the provider for `NodeSDK`**: it merges env-detected
  resource attributes on *top* of explicit ones, so `.env` would reclaim these spans. The
  reasoning is in `harnessTracing.ts`; there's a regression test for it.
- **Trace context is deliberately NOT propagated into the browser.** The app's
  `ParentBasedSampler` would honor a sampled remote parent and bypass `BackgroundChatterSampler`,
  tracing every static asset at 100%. Harness and app spans correlate by run id and time instead.
- **Telemetry is never fatal and never blocking**: no `.be`, a bad key, or a hung exporter all
  leave the suite's exit code alone. A bare `npx playwright test` with nothing sourced stays silent.
- **Each run gets its own fresh SQLite file** (`VERIFY_DB_PATH` in `verify.sh`, passed to the
  server as `SQLITE_DB_PATH`, deleted in the exit trap). Every run starts cold and reproducible,
  never touching `./data.db` (the file `./run` uses) — a cold start costs no more than a warm
  one, so this is free.

## Environment & Persistence

Requires `apps/shuffler/.env` for OpenTelemetry config. SQLite persistence by default — `data.db` is created in the server's cwd, so `apps/shuffler/data.db`. Set `PORT_PERSIST_STATE=in-memory` for ephemeral state.

**Stale writes**: a mutation that sends `expected-version` (the game's event-log length) gets 409 when it doesn't match; a request with no `expected-version` is applied without the check (`expectedVersionFromRequest` in `src/app.ts`, `src/apply-game-command.ts`).

**Save, then announce**: `applyGameCommand` loads, changes, and saves a game with no network wait in between, and tells the Spine afterward. A wait between the load and the save would let another change land there and be overwritten.

Changing the shape of anything persisted (a `CardDefinition` field, `Deck`, `PersistedGameState`, `PersistedGamePrep`)? Follow `apps/shuffler/notes/DESIGN-persistence-versioning.md` — it covers which of the version constants to bump and how to fail loudly on old data.

## Table Mode (Tabletop integration)

Games can join a table on the Tabletop (`apps/tabletop`) by way of the Spine
(`services/spine`). The domain rules — no direct Shuffler↔Tabletop call, every played card
lands on the Stack, join idempotent per `joinRequestId`, carry the Spine's `tableUrl`,
Spine calls best-effort — are in the domain map. Prep screen takes optional table name + player name; the Shuffler mints a short-GUID `seatId` at
join and records all three on BOTH `PersistedGamePrep` and `PersistedGameState`
(optional fields, no version bumps). `/restart-game` carries them forward.

- **Routes**: `POST /play-card/:gameId/:gameCardIndex` and `POST /discard-card/:gameId/:gameCardIndex`.
  Solo mode (no table): clipboard flow, untouched.
  The `card.played` payload names no zone (see the map). Discard sends `card.discarded`.
- **Joining a table is one call to the Spine**: `/start-game`, `/restart-game`, and
  `/yo` all call `joinSpineBestEffort()` (`src/table-sync/sendToSpine.ts`) once,
  carrying identity (`gameId`, table name, player name) *and* the full seat
  decoration (deck name, playmat, card-back, sleeve, resolved primary/secondary
  colors, commanders, and this game's own `gameUrl`). The Spine administers the whole
  act — creates the table if needed, assigns a seat, mints `seat.taken` + `seat.joined`
  into its own log, and notifies the Tabletop itself over HTTP — and hands back
  `{tableId, seatNumber, tableUrl}`. There is no `TabletopPort`, `HttpTabletopGateway`,
  or `FakeTabletopGateway` in this ship; `src/port-tabletop/` holds only the
  `card.played` envelope shape (`buildCardPlayedEvent`) that both
  `sendCardPlayedToSpineBestEffort` and the Spine join's decoration payload build
  against. Best-effort (see the map): failure is a span attribute + `log.warn`, and the
  call is still **awaited** before the `/game` redirect. The call happens *after* `GameState.newGame()` so
  `game.listCommanders()` has minted `cardInstanceId`s to send; `game.recordSpineJoin()`
  then stamps the returned `spineTableId`/`spineSeatNumber`/`tableUrl` onto the
  already-built `GameState` before it's persisted. `TableInfo`, `GameState`, and the
  persisted game/prep all carry `tableUrl` alongside `spineTableId`/`spineSeatNumber`
  (optional, no version bump). The `/game` page's "Go to Table" link uses the stored
  `tableUrl`; `TABLETOP_PUBLIC_URL/t/<name>` is only a fallback, for a game that never
  got one.
- **Env**: `TABLETOP_PUBLIC_URL` (fallback "at table" link when a game has no
  stored `tableUrl`; default `https://table.jessitron.honeydemo.io`) and
  `SHUFFLER_PUBLIC_URL` (lets the Tabletop hotlink the standard card-back image as an
  absolute URL, and builds each seat's `gameUrl`; default
  `https://mtg.jessitron.honeydemo.io`).
- **Spine (`src/port-spine/`)**: the join sends `gameId` as `joinRequestId` (idempotence:
  see the map). `/start-game` and `/yo` always join (one
  join per fresh game). `/restart-game` guards on `!tableInfo.spineSeatNumber`
  before calling `/join` — a restart normally carries the previous game's
  `spineTableId`/`spineSeatNumber`/`tableUrl` forward unchanged (same seat, no new
  Spine call) and only re-joins when the original join never succeeded. Alongside
  the join, `/play-card`/`/discard-card` also send `card.played` to the Spine's
  event log, addressed to that real tableId, with `initiator.seatId` set to
  `game.seatId` — the real seat GUID
  `seat.joined` minted (via `recordSpineJoin`), **not** `String(spineSeatNumber)`
  (the bare 1-4 table position — the Tabletop compares `initiator.seatId` against
  the seat it saw join, and a table position never matches a seat GUID). Also
  best-effort. **`src/port-spine/` is split by capability, not by direction**
  (Jess, 2026-09-06) — every other port in this ship is named for a capability, and
  "inbound/outbound" would name a transport fact:
  - **`port-spine/join/`** — table administration. `JoinTablePort` (`types.ts`) speaks the
    Shuffler's domain: `join(JoinTableRequest)` answering a `SeatAtTable`. The abstract
    `SpineJoinAdapter` owns the translation into the Spine's `/join` wire vocabulary
    (`spineWire.ts`), including the seat-decoration builders; `HttpSpineJoinAdapter` (real)
    and `FakeSpineJoinAdapter` (tests, and the in-memory seat-allocation policy — one table
    per name, seats 1-4, idempotence by the request's `joinRequestId`) subclass it and supply only submission.
    `HttpSpineJoinGateway` is a thin, domain-ignorant `POST /join`. The request and response bodies are published contracts (`contracts/requests/join.v1.json`, `contracts/responses/join.v1.json`); `test/table-sync/contractValidation.ts` validates them in `test/port-spine/join/`.
  - **`port-spine/events/`** — the event bus, **one port for both directions**.
    `SpineEventsPort` (`types.ts`) carries the send half —
    `announceCardPlayed`/`announceCardReturned`/`announceCardDiscarded`, taking a `TableSeat`
    and a `GameCard` — with the abstract `SpineEventsAdapter` owning the translation into the
    `port-tabletop` envelope builders, `HttpSpineEventsAdapter`/`FakeSpineEventsAdapter`
    supplying only transport, and `HttpSpineEventsGateway` doing the thin
    `POST /tables/:id/events`. The receive half is **one more method on the same port**:
    `followTable(tableId, listener, appliedThrough)` — "deliver me the events at this
    table, resuming after what I applied". `SpineEventsAdapter` owns the reconnect/backoff/
    cursor orchestration above a second gateway, `HttpSpineStreamGateway` (the SSE read
    loop); `FakeSpineStreamGateway` is its gateway-level double. See the SSE bullet below.

  All three gateways wrap every failure in the shared `SpineGatewayError`
  (`port-spine/SpineGatewayError.ts`), so undici's errors and HTTP status codes stop there.
  `table-sync/sendToSpine.ts` above them holds only the best-effort guards, the Shuffler-side
  URL and colour resolution, and the failure telemetry.
  **Env**: `SPINE_URL`, default `http://localhost:4600`.
  **Envelope version**: both the Spine and the Tabletop validate against
  the same `contracts/envelope.v1.json` — `sendEvent` posts the full
  `EventEnvelope` unchanged, `traceparent` included. That field is optional
  (tracing is best-effort, never a reason to reject an event) and redundant
  for this single-event HTTP POST — undici's OTel auto-instrumentation
  already injects a live `traceparent` header on every outbound `fetch()` —
  but it's load-bearing once events travel over the Spine's outbound SSE
  stream (no header there) or a future batched `sendEvent`. Don't set a
  `traceparent` header by hand: undici appends its own after any explicit
  headers, unconditionally, so a hand-set value would only risk a duplicate
  or stale one.
  **Known parallel gap**: the Tabletop still just trusts whatever `seatId` the
  Shuffler makes up for *it* — that side isn't gated by the Spine yet either.
- **Identity**: each GameCard gets a `cardInstanceId` GUID (minted in `newGame`,
  mint-on-load for old saves). `gameCardIndex` crosses the Shuffler's boundary freely
  — `card.played` sends it (`buildCardPlayedEvent`, `src/port-tabletop/types.ts`);
  the index only decodes to a card's rank in the public decklist, which a
  trust-based table doesn't need guarded.
- **The receive half of the event bus: the Shuffler's own Spine SSE subscriber** (`src/port-spine/events/`, mirroring the
  Tabletop's `spineSubscriber.ts`/`spineEventDispatch.ts`) is the reverse leg — a card
  dragged off the Tabletop's canvas onto the library portal reaches the Shuffler as a
  `card.returned.v2` event. `gameSubscriptionRegistry.ts` holds one live subscription per
  active game, in-memory, keyed by `gameId`; both `GET /game/:gameId` (full page load) and
  `GET /game-section/:gameId` (`app.ts`) open it idempotently whenever the persisted game
  has a `spineTableId` but no live registry entry — the same single check covers first
  load, HTMX re-fetch, and "came back after a while" (server restart, new tab).
  Nothing above the port speaks SSE. `SpineEventsPort.followTable(tableId, listener,
  appliedThrough)` is the whole inbound contract. `listener.catchUp` gets everything missed,
  together, before any live event; `listener.applyEvent` gets each live event in arrival order.
  Both answer `{ applied: boolean }` — true once the events have durably landed
  (applied, or deliberately passed over: another seat, our own echo, a duplicate, a kind we
  don't act on), false when the apply threw and the table should deliver them again.
  **The application never tracks a reconnect cursor.** `SpineEventsAdapter` reads the `seq`
  off each event it delivered and advances its own high-water mark, sending it as
  `lastEventId` on **every** connect, zero included: the Spine (`services/spine/lib/sse_stream.rb`)
  replays nothing to a connection without one. It holds the replay until the gateway says
  `onCaughtUp` (the heartbeat that follows a replay); a connection that breaks sooner has
  delivered nothing. An event that can't be applied, live or missed, costs the connection: the
  adapter reconnects with backoff (250 ms, doubling to 5 s) and that event comes back in the next
  catch-up with everything after it, so no later event moves the cursor past it. It retries for as long as a
  tab is open, because what fails is the game or the disk, and the later events would fail too. The one failure that belongs to the event, a return
  naming a card index this game doesn't have, is passed over as `card_return.outcome: "no-such-card"`
  (a missed one often has a verdict first: `another-game` or `never-arrived`). Deliveries run on one promise chain per subscription.
  **Missed events can't be applied one by one.** The log may hold a return and then the same
  card played again, or the returns of the game this one restarted (same seat, same decklist
  indexes). `table-sync/missedReturns.ts` judges each missed return against what follows it and where the
  Shuffler has the card, and only an `outstanding` one moves a card. A commander counts as
  away while it sits in the command zone, since `seat.joined` put its card on the tabletop.
  `table-sync/catchUpWithTable.ts` applies them under one root span, "sse catch-up"; each
  return to our seat gets a child span whose `card_return.outcome` is the verdict. Other replayed
  events get no span: `scripts/is-anyone-playing.mjs` would take a replayed `card.played` for play.
  Below the adapter, `HttpSpineStreamGateway.ts` is the thin transport: streamed `fetch`,
  `data: <json>\n\n` frames, and the same heartbeat-aware bounded
  `headersTimeout`/`bodyTimeout` `undici` `Agent` as the Tabletop's (this is the Shuffler's
  first `undici` dependency, pinned to major version 7 to match what Node vendors internally,
  same reasoning as the Tabletop's pin). **One gateway instance is held for the adapter's
  whole life** — it owns that `Agent`, so a per-attempt instance would leak a connection pool
  per retry during a Spine outage. `FakeSpineStreamGateway.ts` is its scriptable in-memory
  double (emit a frame, end the stream, simulate a drop — no socket), and it fakes the
  *transport*, so it stands where a gateway stands; `FakeSpineEventsAdapter` is the
  port-level fake for both directions and takes a stream gateway.
  `appliedThrough` is the durable resume seed: a subscription that was fully torn down (every
  browser tab closed, which a page refresh does, or a server restart) starts from the highest `spineSeq` already recorded
  on the game's own `GameEventLog` (`ensureGameSpineSubscription` scans `persistedGame.events`),
  or from the start of the table's log when there is none — every Spine event that mutates a game is a real `MoveCardEvent`
  carrying that `seq`, not a side-channel field. `seq` is legitimately domain data here: it's a
  field of the published envelope contract, typed on the validated `Envelope`, and persisted.
  It's the reconnect *protocol* that stops at the adapter, not the value.
  `cardReturnedDispatch.ts` is
  this ship's **first manual span** — `"sse subscription: card.returned"`,
  `SpanKind.CONSUMER`, parent context extracted from the envelope's `traceparent`, a
  `card_return.outcome` attribute on every branch (`applied`/`duplicate`/`invalid`/the
  `applyGameCommand` outcome kind/`error`), and a nested `SpanKind.INTERNAL` "move returned
  card to Look At" span only when the event is actually applied — the fleet's SSE event
  standard (`apps/tabletop/CLAUDE.md`), now with a second consumer. Dedup is on the
  envelope's event id, same as the Tabletop's; a redelivered event is a no-op.
  `incomingEventValidation.ts` is this ship's first *inbound* contract
  gate (validates what arrives, mirroring the Tabletop's `contractValidation.ts`) —
  distinct from `test/table-sync/contractValidation.ts`, which only validates what this
  ship *sends*. `face` is never read from the payload (the schema blacklists it) — the
  card keeps whatever `currentFace` it already had.
  **Env**: `CONTRACTS_DIR` overrides `incomingEventValidation.ts`'s default
  `contracts/`-relative path (works locally without it; the Docker image flattens the
  workspace to `/app`, so the `Dockerfile` sets `CONTRACTS_DIR=/app/contracts` and copies
  the directory in directly, mirroring the Spine's own `CONTRACTS_DIR`).
- **Browser push + tab lifecycle**: `GET /game-events/:gameId` (`app.ts`) is a native
  browser `EventSource` route — one connection per open tab, unlike the game-wide Spine
  subscription above. `active-game-page.ts` stamps `#game-container` with
  `data-spine-table-id` (only present for a table-mode game); `game.js` opens one
  `EventSource` per full page load when that attribute is present and, on message,
  dispatches `document.body.dispatchEvent(new CustomEvent("game-state-updated",
  {bubbles:true}))` — the same event `#game-container`'s own `hx-trigger` already listens
  for, so a returned card re-fetches through the identical path any other
  externally-triggered update uses (no entrance animation — known, accepted; an
  SSE-triggered swap can also land mid-gesture during a player's own unfinished
  hand-reorder drag — the browser just cancels that drag, no state corruption, per
  `owners/animations`). `gameSubscriptionRegistry.ts` tracks the open browser streams per
  game (`addBrowserStream`/`removeBrowserStream`, separately from the Spine-subscription
  map, since a tab can open before any Spine subscription exists — e.g. a solo game);
  `cardReturnedDispatch.ts` calls `broadcastGameStateUpdated` after a `card.returned` is
  actually applied. When the last open tab for a game disconnects, `removeBrowserStream`
  tears down that game's Spine subscription — the next `GET /game/:gameId` or
  `GET /game-section/:gameId` hit re-opens it. The route deliberately holds **no
  lifetime-spanning span** (the connection lives as long as the tab does) — suppressed via
  `isGameEventsStreamPath` (`game-events-route-filter.ts`), wired into
  `@opentelemetry/instrumentation-http`'s `ignoreIncomingRequestHook` in `tracing.ts`; open
  and close are `log.info`'d instead, and (having no active span) land as standalone log
  rows with no trace/span id.
- **Three-ship verification**: `test/verification/verify-tabletop-integration.spec.ts`
  spawns both a real Spine (`bundle exec puma`, `services/spine/`, started with `-t 5:20` —
  the default 5-thread pool is exhausted once this file's own describe blocks have opened a
  couple of long-lived real Spine SSE subscriptions each, and a later block's short request
  can then queue behind them long enough to time out) and the real Tabletop
  (`apps/tabletop/dist` — build it first), proving `card.played` reaches the canvas with
  zero direct Shuffler→Tabletop HTTP call anywhere in the code. `verify.sh` gives each its
  own random port (`SPINE_URL`/`TABLETOP_URL`) per run; `playwright.config.ts`'s `two-app`
  project (depending on `chromium`) keeps this spec from running alongside
  `verify-table-mode.spec.ts`'s Spine-unreachable case, which needs that same `SPINE_URL` to
  have nothing listening on it. A third describe block (shuffler-spine-sse-subscriber ticket
  05) closes the loop the other way: it drives the Tabletop's real
  `POST /api/tables/:tableSlug/cards/return` (the library-portal swallow's server-side leg)
  directly rather than simulating ticket 12's canvas drag — that drag's own mechanics are
  covered by the Tabletop's own `verify-library-portal.spec.ts` against a fake Spine, and a
  real mouse-simulated drag proved unreliable across three concurrently-spawned real
  processes in one headed browser — and asserts the card lands in the Shuffler's Look At
  zone via the real Spine and the Shuffler's own subscriber.
- **Static check**: `test/no-direct-tabletop-shuffler-http.test.ts` (Jest) scans the
  Tabletop's own source for any `fetch()` call naming the Shuffler, so a future direct
  Tabletop→Shuffler shortcut on this event trips a test rather than only a code review.

## Data Sources & Adapters

- **MTGJSON**: `https://mtgjson.com/api/v5/AllDeckFiles.tar.gz` (precons with release dates)
- **Archidekt API**: `https://archidekt.com/api/decks/{deckId}/` (custom decks)
- **Scryfall**: image URLs fetched at ingestion via `POST /cards/collection` and stored on the card (`imageUris`/`backImageUris`). `getCardImageUrl()` prefers the stored URL and falls back to `constructCardImageUrl()` (bare CDN path) — the bare path 404s for freshly-released cards, which is why we store the versioned URLs.
  - **Always call Scryfall through `fetchScryfall()` (`src/scryfall-http.ts`), never bare `fetch`.** Node's default `User-Agent: node` gets a **400** from Scryfall's Cloudflare front end — the API *and* the image CDN. The 400 looks like our bug even though the URL is fine; see `notes/AGENT-NOTES.md`.
  - `test/verification/verify-proxy-image.sh` checks `/proxy-image` against the live CDN (both faces). Needs network, so it's a script rather than a jest test.

**Adapters** in `src/port-deck-retrieval/`:

- `mtgjsonAdapter/` - MTGJSON → internal format
- `archidektAdapter/` - Archidekt → internal format (enriches with Scryfall images when given an images port).
  Also reads the deck's `customCards` (user-made cards): `cardSource: "archidekt-custom"`, a UUIDv5
  `cardDefinitionId`, the Archidekt image URL stored under every `ImageFormat`, never sent to Scryfall.
  `getCardImageUrl` never builds a Scryfall URL for them. Fixture: `test/decks/14716273.json`.
- `localFileAdapter/` - Read `decks/` files
- `compositeAdapters/` - Combine adapters with fallback

**Card images** in `src/port-card-images/` (`CardImagesPort`): `ScryfallCardImagesGateway` (batched, throttled, 429-retrying), `FakeCardImagesGateway`, and `enrichDeckWithImages()`. Wired into the Archidekt adapter at runtime (`server.ts`) and into the deck scripts.

## Observability

Fleet-level Honeycomb setup (environments, MCP server, `.be`-before-`.env` key
sourcing) is in the root `CLAUDE.md`. Shuffler specifics:

- **Sampling**: `src/telemetry-sampler.ts` keeps 1% of "background chatter" — health-check
  probes (by user agent, and the `/health` route) and static assets (by file extension) —
  and 100% of everything else. Kept at 1% rather than dropped so you can still confirm from
  traces that the app is up and serving. Unit tested in `test/telemetry-sampler.test.ts`.
- **Express middleware spans are off** (`ignoreLayersType`), so a normal trace is the root
  server span plus `request handler - <route>`, not eight spans of parser middleware.
- **`/health`** is the probe endpoint (k8s liveness/readiness and the ALB) — deliberately
  the cheapest route in the app.
- **Datasets**: server spans go to `mtg-deck-shuffler`; web/browser spans go to
  `mtg-deck-shuffler-web`. **The verify suite traces itself** to `mtg-fleet-verify` — see
  Testing below.
- **Logging**: `src/log.ts` — `log.info/warn/error(message, attributes, error?)`. Each
  record goes to stdout and to Honeycomb, carrying the trace/span id of the active span.
  **Reach for a span attribute first**; a log is for when there's no span to hang it on
  (startup, shutdown, callbacks, timers). Wired up by
  `logRecordProcessors` in `src/tracing.ts`; tested in `test/log.test.ts`.
- **Logs are not sampled.** A LogRecord doesn't inherit its span's sampling decision and we
  don't want it to — if the health check starts failing we want every log explaining why,
  not the 1% the sampler kept. What keeps volume affordable is not logging on the hot path.
- **`src/scripts/*` keeps `console.*` on purpose.** Those are CLI tools, not the server;
  their output belongs on the terminal. Don't sweep them into `log.ts`.
- **`log.ts` is duplicated in the Tabletop deliberately** — there is no shared telemetry
  package and we chose not to create one. (The old reason — "the workspaces glob is
  `apps/*`/`services/*`, and a shared package is a new build surface for two Dockerfiles" —
  **no longer holds**: `packages/*` is in the glob and `@fleet/design-tokens` pays that build
  cost already. The reason that still holds is the next sentence, and it's the load-bearing
  one.) The two copies are also on
  different OTel version lines with genuinely incompatible APIs; see `notes/AGENT-NOTES.md`.
  Don't "helpfully" extract them.

Update this file when anything in it changes.
