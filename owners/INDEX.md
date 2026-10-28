# Owners

Standing guardians for things that must keep holding as this fleet grows — a **capability** that must keep working (invariants are capabilities
that aren't externally visible). Each owner is a knowledge base in `owners/<slug>/` plus three
instruction files — `context.md`, `review.md`, `update.md` — that a fresh subagent follows.
`PROTOCOL.md` says how to spawn one; `router.md` is the owner-owner that picks reviewers for a
plan. Owners never close. Created by the `seamapping:create-owner` skill.

When you plan a change, scan the one-liners below; for any owner whose trigger matches, consult
it for context (research). Before implementing, the router picks which owners review the plan.
After the change lands, each of those owners updates its KB. See CLAUDE.md → Task
Implementation Process. Each entry stamps _kind, scope_ — scope is a ship, or _fleet_ when the
charge crosses ships; a change confined to one ship may skip owners stamped with a different
ship, never the fleet-scoped ones.

- [two-faced cards](two-faced-cards/README.md) — _feature, fleet_ — consult me before changes to
  display/rendering of a particular card face, CardDefinition/CardFace types, deck adapters, card persistence, flip buttons,
  card modals, library search grouping. On Tabletop, ask me about _face/image_ rendering, or the event contract's card/face fields. Do not ask me about domain events that don't involve flipping (Shuffler) or transforming (Tabletop) cards.
- [tabletop shape mechanics](tabletop-shape-mechanics/README.md) — _capability, Tabletop_ — consult
  me before changes to tldraw `ShapeUtil` hooks (`onClick`, `onTranslateEnd`, drag/drop), custom
  shape types under `apps/tabletop/src/client/shapes/`, shape selection state, or zone detection —
  regardless of what the shape displays. These are tricky.
- [library search](library-search/README.md) — _feature, Shuffler_ — consult me before changes to card
  definitions, modals, persistence, game state, deck adapters, or the prep/game pages.
- [animations](animations/README.md) — _feature, Shuffler + Tabletop tap_ — consult me before changes to card
  display/rendering, game.css, HTMX swap attributes, card containers, drag-and-drop,
  game.js event handlers, or CSS keyframes/transitions.
- [the fleet design language](fleet-design-language/README.md) — _capability, fleet_ —
  consult me before adding or changing UI on Shuffler, or the appearance of custom elements on Tabletop: new
  buttons/panels/inputs/states, any stylesheet, CSS tokens, colors, fonts, corner radius, spacing,
  alignment, focus states, or the `/design` gallery. **One
  identity across ships; new UI pulls toward the standard**
- [the fleet is observable](fleet-is-observable/README.md) — _capability, fleet_ — consult me before
  changes to telemetry wiring, env/secret sourcing, run/deploy scripts, OTel dependency versions,
  HTTP middleware, or trace-context propagation. You're free to add span attributes and logs without asking.

Keep each entry to one scannable line-or-two — every planning check reads this whole list. The
knowledge belongs in the owner's own directory. Don't sprawl: the gate for a new owner is
_valuable_, _fragile to distant change_, **and** _not already cheaply guarded by a test_.
