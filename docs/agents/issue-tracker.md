# Issue tracker: yaks

Committed work lives in **yaks** — `yx`, a git-backed TODO CLI (`yx --help`). Pre-decision
captures go to the inbox, `TODO.md` at the repo root, instead. This is a one-person project
worked from several computers; there is no collaborative ticket system.

## Where the state lives

- Yak history lives in git notes (`refs/notes/yaks`). `.yaks/` is a local cache rebuilt from
  them; it is gitignored and read-only. Change yaks through `yx`, never by editing `.yaks/`.
- Every worktree shares the same refs, so a yak changed in a worktree is changed everywhere.
- `yx sync --show` names origin as the sync remote, but origin holds no yak refs: the yaks have
  never been pushed. **Don't run `yx sync` unless Jess asks.** Until she does, the yaks exist on
  this one computer.

## A yak

- **Id** — a slug. Yaks moved from the old markdown tracker kept their old slugs, so a slug in a
  commit message or note is a yak id (`yx show <id>`). A feature's tickets are child yaks with
  ids `<feature>-NN`. Mint new ids with `yx add --id <slug>`.
- **Name** — imperative or a bug's symptom, one line.
- **Context** — the full write-up: what surfaced it, why it matters, where to look. Write
  enough that an agent with no memory of the conversation can pick it up. `yx context <id>`
  reads it; `yx context <id> <<'EOF'` replaces it.
- **Fields** — named documents beside the context, for a yak that carries more than one:
  `yx field <id> plan` (an implementation plan), `yx field <id> map` (a wayfinding map).
- **Parent/child** — `yx add "…" --under <parent>`. Children block their parent: a parent isn't
  ready until its children are done.
- **Blockers** — ordering between yaks that aren't parent and child:
  `yx blocker add <id> --by <other-id>`, or `--reason "…"` for a wait on something outside the
  yaks.

## Tags

Every yak carries one Mountain tag, `@mountain=<slug>`, and one ship tag. Tags print with an `@`
prefix; `yx` accepts them with or without it. The `mountain=` form is the seamapping yaks adapter's
convention, shared with other repos.

**Mountain** — which of `SEAMAP.md`'s Mountains the work serves:

| Tag                           | Meaning                                                    |
| ----------------------------- | ---------------------------------------------------------- |
| `@mountain=every-mechanic`             | Mountain 1 — every mechanic is possible                    |
| `@mountain=spine-tells-the-story`      | Mountain 2 — the Spine records every physical event ← _active_ |
| `@mountain=playing-is-delightful`      | Mountain 3 — polish, the things that make play feel good   |
| `@mountain=interpreter-learns-to-read` | Someday — the Interpreter                                  |
| `@mountain=someday-asks-to-play`       | Someday — it asks to play                                  |
| `@mountain=overhead`                   | **Not a Mountain.** Keeps an existing thing working or true — the upkeep that holds `SEAMAP.md` § Safe Harbor. |

Safe Harbor is never a tag. It's a *state* the repo is in or out of (deployed, green, docs
true, nothing wrong), not a destination, so nothing can serve it. Work that keeps that state
true is `@mountain=overhead`. Children inherit their parent's Mountain unless a ticket serves a
different one. Mountains themselves are never yaks; they live in `SEAMAP.md`.

**Ship** — which ship's `CLAUDE.md` governs the work: `@shuffler`, `@tabletop`, `@spine`, or
`@fleet` for work that spans more than one (a contract change, a cross-ship feature). A
Mountain spans ships even when a given yak doesn't, so the Mountain tag can't answer this.

**Optional:**

| Tag          | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `@grilling`  | Needs a design conversation with Jess before anyone builds it        |
| `@deferred`  | Parked on purpose; the context says what it waits for                |
| `@low`       | Low priority                                                         |

## Triage

The yak's state and tags carry what the old five triage roles did:

| Old role          | In yaks                                                       |
| ----------------- | ------------------------------------------------------------- |
| `needs-triage`    | Still a line in `TODO.md`, not a yak yet                      |
| `needs-info`      | `@grilling`, or `yx blocker add <id> --reason "…"`            |
| `ready-for-agent` | Shows in `yx list --ready` with no `@grilling` or `@deferred` |
| `ready-for-human` | `@grilling`, or a name starting with 👩🏽‍🦱 for a job only Jess can do |
| `wontfix`         | `yx remove <id>`                                              |
| `resolved`        | `yx done <id>`                                                |

## Operations

- **What's next** — `yx list --ready`. Narrow with `--tag mountain=<slug>` or `--tag <ship>`.
- **Start** — `yx start <id>` before any work. **Finish** — `yx done <id>`.
- **An inbox line becomes a yak** — `yx add "<name>" --id <slug> --tag mountain=<slug> --tag <ship>`,
  write its context, add blockers or `--under` a parent if it has them, then delete the line
  from `TODO.md`. Only multi-session work earns a yak; a one-sitting job goes from `TODO.md`
  line to done.
- **When a skill says "publish to the issue tracker"** — add a yak as above. A spec with tickets
  is a parent yak (the spec in its context) with one child per ticket.
- **When a skill says "fetch the relevant ticket"** — `yx show <id>`.
- **History** — `yx log`. If the cache looks wrong, `yx reset` rebuilds it from the notes.

## Gotchas

- **`yx add` reads stdin, even with `--context`.** Inside a `while read` loop it swallows the
  loop's remaining input, and the loop ends after one yak. Redirect `</dev/null` on the `yx add`,
  or add the yak first and set its context with `yx context <id> <<'EOF'`.
- **zsh doesn't word-split `$var`.** `tags="--tag a --tag b"; yx add x $tags` passes one argument,
  not four. Build `yx` argument lists explicitly, or in an array: `args=(--tag a --tag b)`, then
  `yx add x "${args[@]}"`.
