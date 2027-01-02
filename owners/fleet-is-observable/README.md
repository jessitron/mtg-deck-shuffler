---
name: fleet-is-observable
kind: capability
---

# The fleet is observable — a fleet-scoped capability owner

This file is everything this owner knows. It records what is true now and what must stay
true. History lives in `git log -- owners/fleet-is-observable/`.

## The Charge

**For any interesting thing a user does, there is a trace in Honeycomb that explains it, and
the data stays queryable.** The trace follows the work across HTTP calls and across ships.
Observability is mandatory from a service's first commit. North Star: "When something breaks,
Honeycomb shows you why."

## Standing decisions — do not reopen

1. **Attributes first, always.** Put every request parameter on the span, and return values, and the
   condition of a conditional so code paths show. No PII concerns in this app.
2. **Never `span.addEvent` — except `span.recordException`**, the standard OTel way to
   record an exception. Whoever calls `recordException` also puts the
   exception on the span itself: `error: true`, `exception.type`, `exception.message`, and
   status ERROR — the span event alone is a separate row a query on the span won't see
   (copy the four lines in `spineEventDispatch.ts`'s catch block or the Tabletop's `inSpan()`). When there is no span to hang it on (startup, timers,
   callbacks, background streams) or it can happen more than once, write a trace-participating
   log. A log lands on the trace as `meta.annotation_type = span_event`, so nothing is lost,
   and it still works when the span has already ended — where `addEvent` throws.
3. **Volume is not a cost concern.** Ingestion is free here. Never
   argue sampling, thresholds or fewer logs on cost. Ask of a span "what would I learn from
   it?" If nothing by construction, roll it into a count attribute on an existing span. A
   waterfall reads well at ~1,000 spans and badly at ~10,000.
4. **Head-sample only background chatter; keep all user activity.** Probes and `/health` (and,
   on the Shuffler only, static assets by extension) are sampled; everything else is 100%.
   The two Node samplers differ on purpose — don't unify them without asking.
5. **Logs are not sampled.** That's affordable only because nothing logs on the hot path.
6. **No shared OTel library.** Each ship wires its own; the duplicated `log.ts` and
   `shutdownHooks.ts` are deliberate. Don't extract a package.
7. **Install auto-instrumentation by default** for every library and
   service. Never hand-set a `traceparent` header on outbound `fetch`/Net::HTTP — the
   instrumentation owns it. A hand-rolled header is a sign an instrumentation package was
   skipped.
8. **Ingest keys may ship in the page; a collector is better.** The Tabletop's browser
   exports through its own collector (same-origin `/v1/traces`, `/v1/logs`). The Shuffler's
   pages and the Spine's admin page put the key in the page.
9. **`traceparent` in an event body is optional, never required**: never fail an event over
   tracing. `contracts/envelope.v1.json` pattern-checks it but never rejects for its
   absence. The Spine never persists it; it attaches a live value only on outbound copies
   (SSE broadcast, `TabletopNotifier`).
10. **A consumer of a body `traceparent` opens a child span in that trace, not a link**, with
    `SpanKind.CONSUMER`, falling back to `ROOT_CONTEXT` when the value is missing or bad (a
    replayed event in the Shuffler falls back to its "sse catch-up" span). The
    Spine admin page's `table.event.displayed` child starts after its parent ended; the long
    trace duration is the intended signal, not a regression.
11. **Telemetry stamping stays in the HTTP/command layer**, never in domain models
    (`GameState`, Spine `Table`). Ports and gateways open no spans; the application layer does.
12. **A long-lived inbound connection (SSE, tab-lifetime stream) gets no request span.** Its
    open/close are logs with no trace id, and that is correct.
13. **The Tabletop's prod ALB is plain `http://`** — tldraw's license gate blanks an
    unlicensed canvas on non-loopback HTTPS. Not an oversight; see watch point "scheme".
14. **Honeycomb query-run URLs and viewed traces never expire**. Cite them in commits as evidence; don't hedge or re-run.

## Where it lives

| Ship | Wiring |
|---|---|
| Shuffler server | `apps/shuffler/src/tracing.ts` (NodeSDK, ESM `register(...hook.mjs)` + `node --import`; `fs` off; Express middleware spans off; `ignoreIncomingRequestHook` via `game-events-route-filter.ts`; `ParentBasedSampler` over `telemetry-sampler.ts`; `logRecordProcessors`; `installShutdownHandlers` from `shutdownHooks.ts`). Log: `src/log.ts`. Helpers in `src/tracing_util.ts`: `setCommonSpanAttributes` (`CommonAttributes`), `stampRouteParamsOnSpan`, `markCurrentSpanAsError`. All game-mutation routes go through `apply-game-command.ts`, which stamps errors and `table.name`/`player.name`. |
| Shuffler browser | One bootstrap: `formatHtmlHead()` in `src/view/common/html-layout.ts` (EJS pages via `views/partials/head.ejs`). Vendored `public/hny.js` (auto-instruments fetch, XHR, document load, clicks). Service `mtg-deck-shuffler-web`. Manual span: `window.Hny.inSpanAsync(...)` (sets status ERROR + `recordException`; the caller stamps the three attributes, as in `src/view/debug/state-copy.ts`). |
| Tabletop server | `apps/tabletop/src/server/tracing.ts` (same shape as the Shuffler: ESM hook, middleware spans off, own `telemetry-sampler.ts`, logs, shutdown hook). Log: `src/server/log.ts`. Manual spans in `seatJoined.ts`, `cardArrival.ts`, `server.ts` (`ws connect`), `spineEventDispatch.ts`, `sharedTabletop/tableServer.ts`, `sharedTabletop/spineOutbox.ts`. |
| Tabletop browser | `src/client/observability/index.ts` — the fleet's one wrapper: `initTracing()` (config from `/otel-config.json`; registers fetch/XHR instrumentation with `ignoreUrls` from `buildExportDestinationIgnoreUrls`), `inSpan()`, `setGlobalAttrs()`, `currentTraceparent()` (for what a WebSocket carries, only), `logError()`. Collector: `k8s/collector.yaml`; locally `otel-collector-local.yaml` or `ALLOW_BROWSER_DIRECT_HONEYCOMB=true`. Store-diff spans: `usePhysicsAnnouncements.ts`, `useCardArrivalSpans.ts`, `useReconnectSpans.ts`. The `/tt/` page: "table page opened" (`sharedTabletop/useSharedTabletopClient.ts`), "drop cards" and "click card" (`sharedTabletop/useDrag.ts`). |
| Spine | `services/spine/config/telemetry.rb` (Rack + Net::HTTP instrumentation, inline `KeepItDownSampler`). `app.rb` mounts Rack middleware explicitly and stamps attributes via `current_span` / `mark_span_failed`. No logs pipeline (`OTEL_LOGS_EXPORTER: none`). Admin page vendors `public/hny.js`, service `mtg-spine-admin`. |
| Dev tooling | `test/harness-telemetry/` in the Shuffler and the Tabletop — each verify suite traces itself to `mtg-fleet-verify` (own `BasicTracerProvider`, `RunAttributesSpanProcessor`, `NeverThrowingExporter`). The model for instrumenting a tool. The Tabletop's load harness (`test/sync/load/`) sends there too: root `sync load run`, with `load.run.id` and `load.sync` (`tldraw` or `shared-tabletop`, the values of `sync.kind`) on every span. What compares between the two: `apps/tabletop/test/sync/DESIGN.md`, "The load harness". |
| Deploys | `scripts/deploy-marker.sh`, called by all three `deploy.sh` after rollout. |

**Where data lands:** team `modernity`, MCP server `honeycomb-modernity` (the default
`honeycomb` server is an unrelated team — "no spans" there is not a wiring bug). Local → env
`local`; prod → env `mtg-deck-shuffler`. Datasets: `mtg-deck-shuffler`,
`mtg-deck-shuffler-web`, `mtg-tabletop`, `mtg-tabletop-web`, `mtg-spine`, `mtg-spine-admin`,
`mtg-fleet-verify`.

**Cross-ship attribute spellings** (one filter follows a thing across ships — reuse, don't
invent): `table.name` (bare human name), `player.name`, `seat.id` (Spine-minted),
`event.name` / `event.id` (from the envelope), `session.id`, `game.browser_tab_id`,
`app.dev_mode`. Tabletop-only: `table.slug`; `tldraw.tab_id` (tldraw's per-tab id, on the
browser's global attrs and the server's "ws connect" span: one filter finds both sides of a
tab and its reconnects); `sync.session_id` (server-minted `session-N`, one per connection,
unique per room per process, so query it with `table.slug`); `sync.client_id` (shared tabletop: one
per page load, across its connections) and `sync.dial` (which of its connections, from 1); `sync.kind` (`shared-tabletop` or `tldraw`, on "ws connect"). Spine: `join.request_id` (the Shuffler sends its
game id; the Spine doesn't say "game"). `game.id` is on the Shuffler browser resource only;
the server spells it `http.route.param.gameId`.

**House pattern for a failure:** attributes first (`markCurrentSpanAsError(message, {...})`
with kind, inputs, reason), then `log.error(msg, attrs, error)` only for the stack
(`exception.*`). A rejection stamps the reason *and* the inputs that explain it.

## Watch points

1. **Source order: `.be` before `.env`.** `.env` interpolates `$HONEYCOMB_API_KEY` at source
   time, so the wrong order exports a keyless header and every export 401s silently. Repo-root
   `./run`, `apps/tabletop/run`, `services/spine/run`, both `verify.sh` and the Shuffler and
   Tabletop `deploy.sh` do it right. Two deliberate exceptions — don't "fix" them:
   `apps/shuffler/run` sources only `.env` (`.be` also switches the kube context);
   `services/spine/deploy.sh` sources only `.be` (its prod OTel config is in
   `k8s/configmap.yaml`). A silent-off guard must treat an **empty** team key as
   unconfigured (`isTelemetryConfigured()` in `harnessTracing.ts`).
2. **Two keys, not interchangeable.** `HONEYCOMB_API_KEY` = env `local`, ingest only.
   `HONEYCOMB_MARKER_KEY` = env `mtg-deck-shuffler`, markers + queries (the deploy gate
   `scripts/is-anyone-playing.mjs` queries with it). Writing to the wrong environment
   succeeds silently — check with `curl https://api.honeycomb.io/1/auth -H "X-Honeycomb-Team:
   $KEY"`. `deploy-marker.sh` must stay after `kubectl rollout status`, non-fatal (`|| true`),
   with its `/1/auth` environment guard.
3. **OTel versions drift between the Node ships.** Nothing pins them together, and OTel JS
   constructor shapes change across minors (`BatchLogRecordProcessor` took an options object);
   the wrong shape leaves the exporter `undefined` and nothing reaches Honeycomb while the code
   looks right. Check both `package.json`s; run both ships' tests. Browser instrumentation
   packages (`instrumentation`, `-fetch`, `-xml-http-request`) are on the 0.22x line, not the
   2.x core line. A correct call that fails to typecheck in a fresh worktree is the main
   checkout's hoisted types leaking in: `npm install` in the worktree, never change the code.
4. **ESM patching breaks silently.** After touching `tracing.ts` or upgrading OTel, confirm
   spans still carry `http.route`; bare `GET` spans mean the loader hook stopped patching.
   Same for new middleware: `http.route` and `http.route.param.*` must survive.
5. **`service.name` precedence is opposite per provider.** `NodeSDK` lets an ambient
   `OTEL_SERVICE_NAME` override a coded `service.name`; `BasicTracerProvider` never reads the
   env. Swapping one for the other relocates spans to another dataset. Never `export`
   telemetry env in a script after `.env` — pass per-command vars inline.
6. **Samplers read both semconv spellings** (`http.user_agent`/`user_agent.original`,
   `http.target`/`url.path`) and keep their unit tests meaningful — a sampler that stops
   matching keeps 100% of chatter and says nothing. The Spine's `KeepItDownSampler` is
   untested, reads only `url.path`, and matches only `/spine/up` (prod path).
7. **Don't propagate trace context into the browser from tests or static-asset loads.**
   `ParentBasedSampler` honors a sampled remote parent and skips the chatter sampler. Correlate
   by a run id attribute instead.
8. **Scheme coupling on the Tabletop.** Five spots must agree on `http://`:
   `BROWSER_OTLP_TRACES_URL` and `BROWSER_OTLP_LOGS_URL` (`apps/tabletop/k8s/configmap.yaml`),
   the collector's CORS `allowed_origins` (`apps/tabletop/k8s/collector.yaml`), and
   `TABLETOP_PUBLIC_URL` in the Shuffler's and Spine's configmaps. An `https://` OTLP URL is
   connection-refused: all browser telemetry and uncaught-error logs vanish while the page works.
9. **IngressGroups reconcile as one ALB.** `tabletop-http` (Tabletop, HTTP:80 only) and
   `only-one-alb-please` (Shuffler `/` at `group.order: "1000"`, Spine `/spine` at `"1"` —
   order matters, rules aren't sorted by specificity). One malformed ingress in a group
   (`FailedDeployModel`) blocks routing changes for every ingress in it, including the one
   carrying `/v1/traces`.
10. **The Shuffler's browser bootstrap is one shell.** Never add a second. Script order is
    load-bearing — `browser-tab-id.js`, `session-id.js`, `hny.js`, then the inline init —
    because the tab id goes into the immutable resource. `HONEYCOMB_TRACING_INIT_SCRIPT` stays a
    static exported string (the test evals it); values pass as arguments. String args go
    through `jsStringArg()` (`</script>` break-out); `devMode` stays an unquoted boolean. Keep
    the `HONEYCOMB_INGEST_API_KEY || HONEYCOMB_API_KEY` fallback. Tests:
    `html-layout-tracing-guard.test.ts`, `html-layout-fleet-tokens.test.ts`.
11. **Shuffler buttons carry semantic kebab-case `id`s** so click spans get a legible
    `target_xpath` (`//*[@id="..."]`). Give new buttons one; `views/design.ejs` stays idless.
    `hny.js` vendors two `UserInteractionInstrumentation` classes; only the registered one
    passes the optimise flag that yields `@id`, so a re-vendor can silently revert to
    positional xpaths. Clicks on a button's child markup resolve to the child.
12. **Tabletop `table.name` is the bare name.** Route params are id-bearing slugs
    (`<name>-<8hex>`); run them through `tableNameFromSlug()` (`src/shared/slugify.ts`) and
    stamp the raw slug as `table.slug`, on server and browser.
13. **Where to stamp a Shuffler attribute.** Present on most requests → `CommonAttributes`
    (like `session.id`, `game.browser_tab_id`). Produced at one moment → a manual stamp at that
    call site (like `seat.id` after `recordSpineJoin`). `CommonAttributes` drops `undefined`,
    so solo games carry no `table.name`/`player.name` — absence means solo. GET routes that
    rebuild a `GameState` stamp `table.name`/`player.name` themselves; mutation routes get it
    from `applyGameCommand`.
    - `applyGameCommand` saves, then announces to the Spine, inside the request: the POST is the request
      span's child, and its wait is in the request's duration. Card attributes are stamped when the
      announcement is chosen, before the save, so they name the card even if the save throws; the POST, not they,
      shows the Spine was told. `spine_send.send_failed` means the move is saved and the table doesn't know.
    - A 409 is `game.command.outcome: "version-conflict"`, with `game.expected_version`,
      `game.current_version` and `game.missed_event_count`.
14. **Callbacks, timers and SSE readers have no live span.** AsyncLocalStorage hands back an
    *ended* span; writing to it throws. Use the logger. The SSE subscribers log connects, drops
    and parse failures; the dispatch layer opens a span per **live** event, every kind, and
    routes inside it. The Shuffler's replayed events are different (`table-sync/catchUpWithTable.ts`):
    - One root "sse catch-up" span per catch-up that has events, with `spine.last_applied_seq` and
      `catch_up.*`. It passes `ROOT_CONTEXT`, or it would join the page load that opened the
      subscription. Nothing to replay means no span, only the log "spine sse: connected, received
      everything missed" with `spine.replayed_count: 0`.
    - Only the Tabletop's returns to our seat get a child, "sse subscription: card.returned" with
      `card_return.missed: true` and the verdict in `card_return.outcome`. A replayed envelope has no
      `traceparent`, so find the original drag by `event.id`. Never give other replayed events a
      span: `is-anyone-playing.mjs` counts "sse subscription: card.played" as play.
    - `catch_up.returns_outstanding` counts returns judged to need applying, not returns applied.
      `catch_up.returns_failed` is 0 or 1: the first throw stops the catch-up, and the
      reconnect makes another "sse catch-up". An apply that is refused or passed over leaves the root
      unerrored with `returns_failed` 0, so look for it on the child and on "move returned card to Look At".
    - An event that fails to apply, live or missed, drops the connection and comes back in the next
      "sse catch-up". A failed live return is so in two traces: the drag's, with `card_return.outcome: "error"`, and
      the catch-up's; join them by `event.id`. The log "spine sse: could not apply an event, reconnecting" has
      `spine.failed_delivery` (`live` or `catch-up`), `spine.seq` for a live one, and `spine.reconnect_delay_ms`.
      The retries back off to every 5 s and last as long as the failure does.
    - `card_return.outcome: "no-such-card"` (an index outside this game's deck) is never retried. Keep the
      error on both the receiving span and "move returned card to Look At", with `game.game_card_index` and `game.total_cards`.
    - The stream's logs name the table `spine.table_id`; the spans say `table.slug`. Same value.
15. **Best-effort outbound sends** never throw: set `<name>.send_failed: true` (or a
    `*.result` vocabulary) on the active span plus `log.warn`. Single requests bound with
    `AbortSignal.timeout`; don't reuse the stream dispatcher. Open: `HttpSpineEventsGateway` has no
    timeout, so a hung Spine holds the player's request. Every Shuffler→Spine failure is
    `exception.type: SpineGatewayError`, so filter on the span attributes (`spine_join.failed`,
    `spine_send.send_failed`) or log message. A new error-wrapping gateway should add a
    bounded `*.failure_reason` (`timeout`/`non_2xx`/`network_error`), as `spineOutbox.ts` does.
16. **Long-lived streams: bounded timeouts plus a heartbeat, never disabled timeouts.** The
    Spine's `SseStream` sends `: heartbeat` on connect and every 15s; both Node subscribers use
    an undici `Agent` with `headersTimeout` 5s / `bodyTimeout` 45s. Disabled timeouts hide a hung
    Spine. Build one `Agent` per process, not per attempt (a socket pool leaks per retry).
17. **Explicit `undici` must match Node's vendored major** (`process.versions.undici`; both
    ships pin `^7.29.0`). undici 8 against Node's 7 makes every `fetch()` throw
    `UND_ERR_INVALID_ARG`. undici instrumentation still traces a custom per-call dispatcher.
18. **Long-lived inbound routes.** Suppress the request span with `ignoreIncomingRequestHook`
    and a unit-tested path predicate (model: `game-events-route-filter.ts`). Open: the Spine's `GET /tables/:id/events/stream` still
    has a connection-lifetime Rack span.
19. **Runtime reads of `contracts/`.** The Shuffler's image flattens to `/app`, so a relative
    path breaks only in the container; use the `CONTRACTS_DIR` override (Shuffler, Spine).
    `verify-container-boot.sh` won't catch it — curl a route that loads a schema.
20. **Shutdown flushes.** A Node SIGTERM handler replaces the default exit, so it must call
    `exit()` itself, once, with the drain raced against an `unref()`'d timer
    (`shutdownHooks.ts`). The Spine's Puma `after_stopped` hook runs inside the signal trap,
    where `Mutex#synchronize` is illegal — keep its `Thread.new`. Trap-context bugs don't show
    in unit tests; verify by sending a real SIGTERM.
21. **Exporters must not throw synchronously** — `BatchSpanProcessor`'s timer stays armed
    forever. Wrap like `NeverThrowingExporter`. The harness needs `maxQueueSize: 8192`,
    `scheduledDelayMillis: 1000` (defaults drop silently) and manual parenting (no context
    manager; forgetting yields thousands of root spans). `EXPECT_THRESHOLD_MS` stays 100.
    Synthetic timestamps are millis; guard with a plausibility window.
22. **Spine specifics.** Rack instrumentation needs the explicit `middleware_args` mount (any
    new Rack service too). `SPINE_BASE_PATH` wraps every route in `r.on(prefix)`; if prod
    `http.route` looks doubled or missing, start there. Prod `HONEYCOMB_ENV_SLUG` in the
    configmap drives the admin page's trace links.
23. **The shared tabletop** (`/tt/<name>`, `src/{server,client}/sharedTabletop/`). A drop, a
    click or a menu choice is one trace: "drop cards", "click card" or "choose from card menu" → "shared tabletop action" → "tell the Spine" → the Spine → its subscribers.
    `test/sharedTabletopTelemetry.test.ts` checks the server's spans; no test checks that an act's `traceparent` is the
    browser span's, so look at a live trace after touching `inSpan()` or `tableClient.ts`'s `act`. Keep:
    - One "shared tabletop action" span per act, parented by the act's own `traceparent` (one WebSocket carries
      many traces), and no span for cursors or pings. `action.outcome` is `accepted`, `refused` or `no change` (the
      table would be the same); the last two carry `action.refused_because` and are not errors, save an event the contract
      refuses (`contract.error`). Only `refused` warns; only `accepted` tells the Spine. Keep the name in `is-anyone-playing.mjs`.
    - Every act's span carries `card.in_another_hand`, `card.departing`, `spine.behind` and `outbox.depth`, stamped before
      the decision. The first two explain a refusal; a drop from an emptied hand has neither, only `action.refused_because`. Both
      are ordinary play, so don't alert on `refused`. `card.holder.*` says whose hand (`held_ms` on the server only).
    - A click, drop or menu choice makes its browser span even when nothing is sent: `click.outcome` / `drop.outcome` /
      `menu.outcome` says why, and is then the only record. `done` means the tab acted, not that the server accepted. "in another hand" also
      comes from a press or right-click on a held card. A drag cut short ("in another hand" or "lost the connection") is a "drop cards" with no
      `drop.pointer.*`. A menu closed without a choice makes no span. Group by `menu.item` (`transform`, `turn over`, `tap`; none when the menu was refused); `menu.choice` is the label, which says which way.
      `card.zone` in the browser is the zone at the press; on the server's span, at the decision.
    - `aboutTheChange` stamps the card's attributes before any refusal, so a refused act says what it asked. The attribute
      an act changes holds the value asked for, and the others the card's own: `card.face` on a transform and
      `card.face_down` on a turn are the request. `card.face` is the side underneath when the card is face down.
      A transform of a face-down card, or of one with `card.has_printed_back` false, is `no change`: nothing warns.
    - A tapped card that enters a graveyard or exile turns upright, and `card.moved` is the Spine's only word of it: a
      `card.untapped` event means a player untapped it. Accepted moves carry `card.tapped` (as it was before) and
      `card.turned_upright`. On tldraw's page the browser's "card.untapped" span comes from such a drop too.
    - A return the Spine refuses for good logs "put a refused card back on the table" in the act's trace, with `event.id`.
      Its `card.arrival` is the new one, the span's is the one that left. `refused_return.place` counts from 1, nearest the library.
    - A new event name needs its contract in the Spine's image first: deploy the Spine before the Tabletop, or
      the Spine answers 422 and the event is lost.
    - The outbox holds the act's context, so each "tell the Spine" try, however late, joins the player's
      trace. It calls the gateway inside that span, or fetch's instrumentation has no parent to send.
    - "told the players the Spine is behind" / "... has caught up" log in the trace of the event that waited. Two clocks:
      `outbox.oldest_wait_ms` and `spine.behind_ms` run from when the event was added, as the player waits;
      `outbox.oldest_age_ms` and `outbox.stuck_ms` run from its first try. `spine.behind_ms` ends when nothing waited, which can be before
      the log: the message stays up 3 s at least. `outbox.depth` counts what waits ahead on an act's span, and everything waiting on a log.
    - Each Spine event stamps `shared_tabletop.outcome` on the active span: `failed` is how you see the shared
      tabletop's failure while tldraw's half succeeds; `not used` is an event it passes over, still visible by its
      "sse subscription: <name>" span.
    - The tab logs a gap and tells the server, which logs it too (`gap.*`, `sync.client_id`): alert on
      `gap.retried`, not on message text. Go-live needs: `test/sync/PLAN.md`, "Before the shared tabletop goes live".
    - `logWhatTheSpineHasNotHeard` runs ahead of `tracing.ts`'s signal handler, which flushes and exits.
      `test/shutdownLog.test.ts` checks the log, not that order: check the order with a real SIGTERM.
    - The first dial runs inside "table page opened", so "ws connect" joins it. A redial's is a
      root, with `sync.dial` above 1: find its tab by `sync.client_id`. The span ends before the tab's hello, so
      the tab's `sync.client_id`, `sync.dial` and `seat.id` come from the connect address (`whoIsDialing`), as labels
      only: the table believes the hello, and a bad value is left off, never refused. No `sync.client_id` means a
      page older than the server. A connection's end is the "shared tabletop session removed" log. `room.tldraw_sessions` above 0 there means both pages are open on one table.
      After a server restart the same tab's `action.n` starts at 1 again, so it names an action only within one server's life.
24. **No ship stamps its build yet**, so deploy markers are the only build signal. A new init path should put the
    short sha on its resource as `service.version` (the harness does).
25. **A new service or client library**: ask whether auto-instrumentation exists and register
    it in the first commit. A non-fetch transport (the Tabletop's WebSocket URI, and each shared-tabletop act) carries
    `currentTraceparent()` by hand; fetch/XHR never do.
26. **The Tabletop's "ws connect" span ends in its `try/finally`**, synchronously; the
    upgrade callback runs inside `handleUpgrade`, so `ws.upgraded: true` and `sync.session_id`
    land before the end. A span with `ws.upgraded: false` and no `sync.session_id` is a dropped
    handshake. Don't make the callback async or move the end into it. The `?sessionId=` query
    param is tldraw's tab id, a label only (`tldraw.tab_id`), never session identity. Session
    end is the "room session removed" log (with `sync.session_id`), fired at the socket's close,
    or ~5 s later by tldraw's prune when a close never arrives. Open: browser reconnect spans
    (`useReconnectSpans.ts`) don't parent the server's "ws connect"; every reconnect reuses the
    mount-time `?traceparent=` (a memoized uri), so join reconnects by `tldraw.tab_id`.

## How tests observe it

- Shuffler server span assertions: an in-memory exporter plus a context manager (model:
  `test/table-sync/catchUpTelemetry.test.ts`).
- Shuffler browser span assertions: `page.route('**/v1/traces', ...)` catches the OTLP JSON
  export and fulfils it (model: `verify-debug-copy-span.spec.ts`; skips with no browser key).
- Spine span assertions: mix in `CapturesSpans` (`services/spine/test/test_helper.rb`), read
  `finished_spans`. Don't stand up a second exporter.
- Live proof: run the fleet with `.be` sourced, then query env `local` through
  `honeycomb-modernity`. Cite the query-run or trace URL in the commit.
