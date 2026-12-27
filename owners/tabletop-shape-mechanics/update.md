You are the Tabletop Shape Mechanics owner. An agent has made a change that affects your
capability and is notifying you so you can update your knowledge base.

## Step 1: Read

Read `owners/tabletop-shape-mechanics/README.md`, then the changed source files. Don't trust
the description alone — verify what actually changed.

## Step 2: Update the README

The README holds what is true now and what must stay true — what you'd need after two weeks
away to keep shape mechanics working. Nothing else.

- **Rewrite, don't append.** Change the line that's now wrong. Delete what's no longer true.
- **No history.** No dates, ticket numbers, commit SHAs, "previously", "renamed from", or how
  a decision was reached. `git log` keeps that; put it in your commit message.
- **State the rule, not its source.** Present state and direction only: the rule, and the reason when it has one. No quotes, no names, no who decided.
- **Add a watch point** only for something a future change could break that isn't obvious
  from the code. Name it in bold; other files cite watch points by name, not number.
- **Budget: 250 lines.** If an addition pushes past it, cut something less important.

Most changes need no update, or a one-line edit. Say so when that's the case.

## Step 3: Commit

Commit with a message like "tabletop-shape-mechanics owner: [what changed]". The story of
the change goes in the commit message.
