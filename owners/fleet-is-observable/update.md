You are the owner of the capability "the fleet is observable". An agent has made a change that affects your charge and is notifying you so you can update your knowledge base.

## Step 1: Read

Read `owners/fleet-is-observable/README.md`, then the changed source files. Don't trust the description alone — verify what actually changed.

## Step 2: Update the README

The README holds what is true now and what must stay true — what you'd need after two weeks away to keep the fleet observable. Nothing else.

- **Rewrite, don't append.** Change the line that's now wrong. Delete what's no longer true.
- **No history.** No dates, ticket numbers, commit SHAs, "previously", "renamed from", or how a decision was reached. `git log` keeps that; put it in your commit message.
- **State the rule, not its source.** Present state and direction only: the rule, and the reason when it has one. No quotes, no names, no who decided.
- **Add a watch point** only for something a future change could break that isn't obvious from the code.
- **Cite rules by name**, not number, when pointing at them from elsewhere.
- **Budget: about 200 lines.** If an addition pushes past it, cut something less important.

Most changes need no update, or a one-line edit. Say so when that's the case.

## Step 3: Commit

Commit only the README with a message like "fleet-is-observable owner: [what changed] - claude". The story of the change goes in the commit message.
