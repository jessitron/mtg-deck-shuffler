# Tabletop

This README describes the current implementation, which is a working prototype.

The shared canvas where play happens — Mural's freedom with Magic's physics. A synced
[tldraw](https://tldraw.dev) board (watermark worn happily) where cards arrive from the
Shuffler instead of the clipboard. See `SEAMAP.md` for where this ship is headed, and the
[fleet domain map](../../notes/fleet-domain-map.html) for how it fits with the other ships.

> **Prod serves plain http:// on purpose.** tldraw's license gate blanks an unlicensed
> canvas **5 seconds after load** — but only on HTTPS non-loopback origins, so the
> deployed table stays http-only and needs no key. See [Licensing](#licensing) before
> touching the ingress or anything TLS-shaped.

## Modes (fleet vocabulary — how the Shuffler relates to a table)

- **Solo (default)** — no table name. The Shuffler's Play/Discard copy the card image
  to the clipboard; play happens in Mural or wherever. The Tabletop is not involved.
- **At a table** — table name + player name entered on the Shuffler's Prep screen.
  Play/Discard reach here only via the Spine: `card.played` travels Shuffler → Spine
  → this ship's SSE subscription (`spineSubscriber.ts`); no clipboard, no direct
  Shuffler→Tabletop call.
- **Spectating** — open `/t/:tableName` without the `?seat=<seatId>` the Spine puts on
  a player's link. Full canvas access. Nothing on the canvas tells a spectator from a
  player yet: `src/client/sessionId.ts` defines the session (`?seat=` or an `anonymous-`
  pseudonym), but the client doesn't call it.

## Routes

- `/` — no page of its own; redirects to the Shuffler (`SHUFFLER_PUBLIC_URL`), the
  fleet's front door.
- `/t/:tableName` — the table. Anyone with the URL joins; the same URL is the
  spectator-share link.
- `/connect/:roomSlug` — the tldraw sync websocket (accepts `traceparent` on the
  connection URL — propagation belongs to the connection request only).
- `/canvas/:tableName` — the same table on the canvas that will replace tldraw. The Shuffler's
  game page links to it in dev mode (visit the Shuffler's `/dontdie`), or put `/canvas/` where a
  player's link says `/t/`, `?seat=` and all. Without a seat you watch. Its websocket is
  `/canvas/:tableName/connect`. The two pages don't see each other's drags.
- `/health` — liveness.

`card.played` has no HTTP route — it only arrives over the Spine SSE subscription (see below).

## SCAFFOLDING callouts

One thing here is a deliberate stand-in, marked in the source and easy to delete:

1. **The in-memory room registry** (`src/server/rooms.ts`), keyed by the table slug,
   which is the Spine's table id. Rooms are **in-memory only** — a redeploy
   wipes the board. Accepted for v0; durable reconstruction is a filed buoy.

`card.played`'s only entry point is the Spine SSE subscription
(`src/server/spineSubscriber.ts`, `spineEventDispatch.ts`), which routes `card.played`
through `cardArrival.ts`'s `applyCardArrival` — dedup, placement, and rejection of a
`card.played` for a seat that hasn't `seat.joined` yet (`{status: "rejected", reason:
"seat-not-joined"}`; not a self-heal — an ordering bug is surfaced, not papered over). The
event arrives as a full envelope (`contracts/envelope.v1.json`) carrying a card.played
payload (`contracts/payloads/card.played.v1.json`), validated for real via ajv
(`src/server/contractValidation.ts`) — field-by-field comment block in
`apps/shuffler/src/port-tabletop/types.ts`. `gameCardIndex` crosses the boundary freely —
it only decodes to a card's rank in the public decklist, which a trust-based table doesn't
need guarded. (Payload schemas use `additionalProperties: true` — contracts/README.md —
so an unrecognized field is a no-op rather than a rejection either way.)
`src/server/testSeedRoute.ts` is a **test-only**
HTTP seam (`POST /test/tables/:tableName/cards`, only mounted with
`ENABLE_TEST_SEED_ROUTE=true`) that calls `applyCardArrival` directly, for Playwright specs
and `cardArrival.test.ts` that spawn this server as its own process and have no live Spine
to seed a card through — never mounted without that env var, never in production.

Engineering gotchas in the prototype:

- `undici` is pinned to major version 7 and must match `process.versions.undici`; undici 8 silently
  breaks every `fetch()` through a custom dispatcher.
- The SSE client's bounded `headersTimeout`/`bodyTimeout` only work because the Spine sends a
  heartbeat comment frame on connect and every `HEARTBEAT_INTERVAL_SECONDS`.
- `src/server/testSeedRoute.ts` mounts only with `ENABLE_TEST_SEED_ROUTE=true`. Never in production.
- `tableSlug` is the Spine's table id, opaque: never parsed, agreed letter for letter across the
  room registry, the websocket upgrade, and event POSTs. `table.name` on spans is the bare name
  (`tableNameFromSlug`), matching the Shuffler; the full slug goes out as `table.slug`.

colours all resolve on every Tabletop surface. Orbitron and Ovo load from a Google Fonts
`<link>` in `index.html`. **Add a shared token by editing `packages/design-tokens/tokens.css`,
never by declaring a `:root` here**; a second dictionary is exactly what that package exists
to prevent. There is still **no ship-local stylesheet** — the first Tabletop-only rule needs
somewhere to live, and that's an open choice, not a solved one.

- **Orbitron reaches tldraw canvas text only through a self-rendering custom shape — never
  through a stock `geo` shape.** The `geo` shape's `font` prop is a closed enum with no
  Orbitron in it, so a stock label can never be on-brand no matter what's loaded. A custom
  shape has no such limit: `MtgZoneShapeUtil` (tabletop-physics ticket 13, 2026-08-08) sets
  `fontFamily: "var(--font-chrome)"` on a plain `div` inside `HTMLContainer` and it resolves
  to Orbitron, confirmed in a live browser. `HTMLContainer` is an unshadowed div, so `:root`
  tokens reach it by ordinary CSS inheritance — loading the font was necessary and, for a
  self-rendering shape, sufficient. See the owner's README → "tldraw limits" for the detail.
- **tldraw limits four rules**, recorded in the owner's README under "tldraw limits": no Orbitron
  in the `geo` `font` enum (on-brand canvas text needs a self-rendering shape); the global
  `:focus-visible` ring can't reach a canvas shape; a **locked** shape can never be a drop target
  (`getDraggingOverShape` filters `!isLocked` before checking drag hooks), so "furniture reacts to
  what's over it" must be a derived render; and an opaque `image` shape layered over a box hides
  that box's interior. Record new limits there rather than fighting them or dropping the rule.

## Arrival layout

A seat's player area — playmat, library, command zone, graveyard, exile, name label — is
drawn when its `seat.joined` arrives, in the next compass slot (S, N, E, W) around a
fixed Stack square at the center. Every played card, land or not, arrives on the Stack
and a person drags it on; the Tabletop stays meaning-free. Dedup: on event `id` and on
`instanceId` already present (a second arrival of one instance is a physical no-op).
Numbers in `DESIGN.md`.

## Develop

```bash
npm install        # from the repo root (npm workspaces)
./run              # dev server on PORT (default 5180); does NOT source .be
npx vitest run     # unit tests (Vitest here; the Shuffler stays Jest)
./verify.sh        # build + real server on a free port + Playwright (two-context sync, card arrival)
```

Telemetry from the first commit: server spans via `src/server/tracing.ts`
(`node --import`), browser spans via the `src/client/observability/` wrapper (standard
OTel web SDK, no Honeycomb specifics). Locally both go to Honeycomb env `local`
(datasets `mtg-tabletop` / `mtg-tabletop-web`); source repo-root `.be` **before**
`.env` or export silently 401s. `otel-collector-local.yaml` runs a local collector if
you want the browser path to match prod.

## Deploy

`./deploy.sh` — mirrors the Shuffler's: docker build (repo-root context), push to ECR,
`kubectl apply k8s/` on the orion cluster. Serves at
**http://table.jessitron.honeydemo.io** (its own ALB group `tabletop-http`; see
[Licensing](#licensing)).
Browser spans go same-origin to `/v1/traces`, routed by the ALB to a minimal dedicated
OTel Collector (`k8s/collector.yaml`) — no API key in the page, no CORS drama. The
Shuffler never talks to this ship directly anymore; `card.played` arrives over this
ship's own SSE subscription to the Spine (`SPINE_URL`).

One replica, `Recreate` strategy: the rooms are in-memory, a redeploy wipes the board.

## Licensing

tldraw 3.x let an unlicensed production deployment run with a watermark. **tldraw 4.0
changed that**: `LicenseProvider` now hides the editor entirely 5 seconds after load
when the license state is `unlicensed-production` — replacing the canvas with a hidden
`<div data-testid="tl-license-expired">`, i.e. a blank white page. Reload and you get
5 more seconds. (This repo is on 5.2.5.)

"Production" is decided **by URL alone**: any HTTPS request to a non-loopback hostname.
**That's why the deployed table is http-only** (decided 2026-08-09, after the evaluation
key expired with the hobby-license application stuck in tldraw's queue): plain http is
exempt from the gate, and this app has no auth to protect anyway. The main ingress
serves a single HTTP:80 listener (`k8s/ingress.yaml` has the IngressGroup story).
Firefox and Chrome try https:// first for typed URLs and show "can't connect" instead
of falling back; that's open. An ALB can't redirect HTTPS to HTTP.
`chooseLicenseKey`
(`src/client/chooseLicenseKey.ts`, unit-tested) withholds any baked key wherever the
gate can't fire, so a stale key in `.be` can't blank anything.

Two more consequences worth internalizing:

- **localhost is exempt from the _no-key_ gate, but NOT from the _expired-key_ gate.**
  `getLicenseState`'s dev exemption only covers missing/unparseable keys; a
  parseable-but-expired evaluation key returns `expired` unconditionally and blanks
  localhost too. So `chooseLicenseKey` passes an **empty string** as `licenseKey` on
  loopback hosts (and any other origin where the gate can't fire) — empty, not
  `undefined`, because an undefined prop makes
  `LicenseProvider` fall back to reading the env itself, and vite's `define` rewrote
  `import.meta.env.VITE_TLDRAW_LICENSE_KEY` to the key literal _inside tldraw's own
  bundled code_. Verified by `test/verification/verify-license-localhost.spec.ts`.
  Consequently `./run` and `./verify.sh` can never reproduce the _production_ gate —
  local green tells you nothing about the deployed host.
- **A key is domain-bound.** A key that doesn't cover `table.jessitron.honeydemo.io`
  fails exactly like no key at all.
- **Expiry trips up to a day early.** tldraw parses the key's expiry (`2026-08-10`) as
  UTC midnight, then rebuilds it from _local_ date parts — west of UTC that lands on the
  previous local day, and evaluation licenses have no grace period.

No key is needed while prod is http-only. If a key exists anyway (or the day comes to
put the table back on https):

- Put `export TLDRAW_LICENSE_KEY=...` in the **repo-root `.be`** — _not_ in
  `apps/tabletop/.env`, which is committed to a public repo. (The key itself isn't a
  secret: it's domain-bound and shipped to browsers by design. It's still Jess's
  license, so it stays out of git.)
- `vite.config.ts` bakes it into the client bundle via `define`; `Dockerfile` takes it
  as a build ARG; `deploy.sh` passes `--build-arg` if set. Harmless on http:
  `chooseLicenseKey` withholds it at runtime.
- `node test/verification/check-deployed-canvas.mjs [baseUrl]` loads a table, waits out
  the 5s gate, and fails if the canvas vanished. `deploy.sh` runs it after rollout —
  on http it proves the exemption actually holds on the deployed host.

Free hobby license (non-commercial): <https://tldraw.dev/get-a-license/hobby> (the form does not work, it gets no response)

## Style

Square corners except physically round things — and Scryfall card scans _are_
physically round-cornered, so image-shape cards are style-legal. Tablet-friendly
targets. The "made with tldraw" watermark stays.

## Testing

**The suite traces itself**, same as the Shuffler's. `test/harness-telemetry/` holds a
Playwright reporter that sends spans about the _run_ — one trace per run, a span per
spec, test and step — to service **`mtg-fleet-verify`**, team `modernity`, env `local`.
`verify.sh` prints the run id; group by `verify.run.id` to isolate one run, and
`verify.ship: "tabletop"` picks this ship's spans out from the Shuffler's in the same
dataset. `harnessTracing.ts` and `spanPlan.ts` are copied unchanged from
`apps/shuffler/test/harness-telemetry/` (both are fleet-neutral); `otelReporter.ts` is
the same file with `VERIFY_SHIP` defaulting to `"tabletop"`. Scope is run/spec/step
tracing only — harness spans correlate with the app's own request spans by
`verify.run.id` and timestamp, never by trace-context propagation (that would bypass
`BackgroundChatterSampler` and trace every static asset at 100%, worse here than on the
Shuffler since this ship's sampler has no static-asset-by-extension downsampling). See
`apps/shuffler/CLAUDE.md`'s own "suite traces itself" note for the fuller reasoning
(never swap the provider for `NodeSDK`, telemetry is never fatal or blocking, etc.) — it
applies here unchanged.

## Observability

Fleet-level Honeycomb setup is in the root `CLAUDE.md`; browser spans go to a
collector, not the server. Server side:

- **Express middleware spans are off** (`ignoreLayersType` in `src/server/tracing.ts`,
  matching the Shuffler), so a normal trace is the root server span plus
  `request handler - <route>`, not eight spans of parser middleware.
- **Logging**: `src/server/log.ts` — `log.info/warn/error(message, attributes, error?)`.
  Each record goes to stdout and to Honeycomb, carrying the trace/span id of the active
  span. **Reach for a span attribute first**; a log is for when there's no span to hang it
  on. Wired up by `logRecordProcessors` in `src/server/tracing.ts`; tested in
  `test/log.test.ts`.
- **SSE event standard: a receiving span, then a doing-span if anything happens.** Every
  event arriving over a Spine SSE subscription gets one span for receipt, carrying all the
  details (`event.name`, `table.name`/`table.slug`, and whatever the payload has) — this is
  `dispatchSpineEvent`'s `sse subscription: <event.name>` span in `spineEventDispatch.ts`,
  continuing the trace from the broadcast envelope's `traceparent` as a CHILD span. If the
  dispatcher actually acts on the event, that action gets its _own_ span nested inside the receiving one — `applyCardArrival`'s
  `place arrived card` span in `cardArrival.ts`, which only wraps the actual placement (the
  `updateStore` call), not the validation/dedup/reject checks that precede it (those set
  attributes on the receiving span instead, via `trace.getActiveSpan()`). A rejected or
  deduped event never gets a doing-span at all — it's outcome data on the receiving span
  only. Follow this shape for any new SSE-driven event handling.
- **Never `span.addEvent`** (`recordException` excepted). This ship is where that rule came from: `rooms.ts` calls it
  from tldraw's throttled `pruneSessions` callback, which has no ambient span, so prod logs
  fill with "Operation attempted on ended Span" and the events are dropped. `log.ts` exists
  to fix that.
- **`log.ts` is duplicated from the Shuffler deliberately** — no shared telemetry package,
  by choice. The copies are on different OTel version lines (this ship 0.221, the Shuffler
  0.219) with **incompatible constructor signatures**; don't copy telemetry lines between
  ships without checking. See `notes/AGENT-NOTES.md`.

Browser side (`src/client/observability/index.ts`, the fleet's only real OTel wrapper):

- **`logError(message, attributes, error?)`** for errors with no span in scope. Inside
  `inSpan`, don't use it — `inSpan` already records the exception on the span.
- **Uncaught errors and unhandled rejections are reported automatically** (`window`
  `error` / `unhandledrejection`). That's the browser's equivalent of the server's timer
  callback: before this they went nowhere, so a user saw a broken table and Honeycomb
  showed a clean session. Lands in `mtg-tabletop-web` with `browser.url` and the global
  attrs (e.g. `table.name`).
- **The three `console.log`s in that file stay `console.log`.** They report whether
  telemetry is on; routing them through the telemetry pipeline would be circular.
- **Destination** is `logsUrl` from `/otel-config.json`, same collector-or-fallback shape
  as traces: prod `BROWSER_OTLP_LOGS_URL` → same-origin `/v1/logs` → ALB → collector
  (`k8s/collector.yaml` has a `logs` pipeline, `k8s/ingress.yaml` the path). Locally,
  either `otel-collector-local.yaml` or the `ALLOW_BROWSER_DIRECT_HONEYCOMB` fallback.
  No `logsUrl` → browser logging quietly off, same as tracing.
