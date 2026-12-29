# CLAUDE.md — the Tabletop

Guidance for Claude Code when working in `apps/tabletop/`. Fleet-level guidance
(owners, workflow, telemetry key sourcing) is in the repo-root `CLAUDE.md`.

This ship's seamap: `SEAMAP.md` (in this directory).

Architecture, boundaries and a few invariants live in the [fleet domain map](../../notes/fleet-domain-map.html).

**All paths in this file — and every path in `apps/tabletop/notes/` — are relative to
`apps/tabletop/`.** So `src/server/seatJoined.ts` means `apps/tabletop/src/server/seatJoined.ts`.

**Don't work around a problem that actually belongs in another ship.** If a bug's root
cause lives in the Shuffler or the Spine, fix it there — don't paper over it locally (e.g.
loosening a timeout in this ship instead of having the Spine send a heartbeat, which is
what actually happened once). Cross-ship work doesn't need a stop-and-ask: say you're
crossing into that ship, then fork a subagent to make the fix there — it should read that
ship's own `CLAUDE.md` before touching anything. Never make another ship's edit inline
yourself, and never settle for a symptomatic fix here when the real fix is elsewhere.

## What this is

**This code is a prototype.** It is evidence of how the Tabletop behaves today and what words it
uses, not the implementation to preserve.

## Evidence for the domain model

The model lives in `domain/` (start at `domain/index.html`); Jess decides what's true there.
Everything else is evidence, and it carries different weight:

- **Contracts** (`../../contracts/`) are strong evidence for language. Jess wrote them on
  purpose; use their words where they fit.
- **The prototype's behavior** is strong evidence of how the Tabletop works today. Grep before
  you claim what it does or doesn't do.
- **The prototype's names** are weak evidence. Code names were picked in passing; don't carry
  them into the model unasked.
- **Older docs** (`SEAMAP.md`, `DESIGN.md`, `notes/`, the fleet domain map) hold a model that
  was cleared out on purpose. They're weak evidence; when they disagree with `domain/`, `domain/` wins.

When two sources disagree, that's a question for Jess, not a call to make yourself.

## Code

(aka "the prototype" -- it's functioning and useful but cannot scale)

Vite + React + tldraw synced canvas with an Express/ws sync server. `/t/:tableSlug` is a shared
board.

tldraw's replacement grows in `src/{shared,server,client}/sharedTabletop/`. `/tt/:tableSlug` serves it, beside
tldraw and with a copy of the table of its own.
`test/sync/DESIGN.md`, "The shared tabletop", says how it works; `test/sync/PLAN.md` says what's next.

See `README.md` for Modes and SCAFFOLDING and testing and observability callouts; `DESIGN.md` for layout numbers, before
touching `src/server/cardLayout.ts` or `tableFurniture.ts`.

## Commands

All from `apps/tabletop/`:

- `./run` — start locally (port 5180)
- `npx vitest run` — tests
- `./verify.sh` — Playwright verification
- `./deploy.sh` — deploy to table.jessitron.honeydemo.io

To run the whole fleet (Spine + Tabletop + Shuffler together), use `./run` from the
repo root — see the root `CLAUDE.md`.

Update this file when anything in it changes. When possible, simply delete the out-of-date thing.
