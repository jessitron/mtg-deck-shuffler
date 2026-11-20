# Your report page

Your page is `away/<agent>.html`. It's scratch for Jess's review; she deletes `away/` afterward, so anything that must last goes in commit messages, CLAUDE.md, or yaks. You create it in your first commit. Only you edit it, apart from one marker the coordinator fills after your merge. The coordinator reads it and links it from `index.html`; don't edit `index.html`.

## Who reads this

Jess comes to this page knowing one thing: she said "do an away mode run." She doesn't know which yaks ran, and she may never have seen yours; an agent probably wrote it. She has none of what you learned while you worked. Your yak's name, your agent name, a commit hash, and a guess's id explain nothing to her.

Jess reads a card about your work, not this page. A fresh Explainer writes that card from your yak, your diff, and your `story`. You're the only one who holds the story, so write it before you finish: if the Explainer can't tell why your task existed, it comes back and asks.

## Sections

Each section is a `<section>` with this id and class, in this order. To change a section, Edit its contents; keep the ids, classes, and order.

1. `status`: `<p class="status-value">` holds one of `planned`, `working`, `merged-ready`, `blocked`, `abandoned`. `<p class="status-why">` holds one line on why.
2. `story`: three short paragraphs at most, in prose. **Why**: where the task came from — who asked, and what problem or goal they had, from the yak's context and the git log, in their words where you can. **What**: what you did about it. **So what**: what's different now, for someone playing or working on the app. If the yak's reason turned out wrong, say so.
3. `needs-jess`: what you need from her, one block per ask, in the shape below. Holds "Nothing." if there's nothing, which is the usual case.
4. `guesses`: one block per guess, in this shape:

   ```html
   <div id="guess-short-name" class="guess">
     <p><strong>Guess:</strong> what you chose.</p>
     <p><strong>Why:</strong> what made you choose it.</p>
     <p><strong>If wrong:</strong> what to change, with file names.</p>
   </div>
   ```

   The id starts `guess-` and stays fixed once written, so links to it hold. Replace "None yet." with the first block. Guesses are a record: Jess doesn't read this section unless she goes looking. A guess she should look at also gets an ask in `needs-jess`.
5. `result`: commits (short hash and subject), the tests you ran with their pass counts, and what changed for a user.
6. `diff`: holds only `<!-- coordinator: diff -->`. Leave it alone. After your merge, the coordinator replaces it with a link to your merge on GitHub, since the merge commit doesn't exist until then.
7. `gotchas`: things that tripped you, one `<li>` each, as candidates for CLAUDE.md fixes. Say what would have saved the time.
8. `new-yaks`: each yak you added, as `<li><code>full-yak-id</code>: name</li>`.

## An ask

An ask is anything you want from Jess: a decision, a look at something, a job. It stands alone. She should be able to act on it with nothing else open, having read nothing else on this page.

```html
<div id="ask-short-name" class="ask">
  <h3>What this is about, in words she'd use.</h3>
  <p><strong>How it got here:</strong> the story of this one thing. What the code or the page does, what we were trying to do, what happened that makes it her call.</p>
  <p><strong>The choice:</strong> what could happen, and what each way means for her or for a reader.</p>
  <p><strong>I recommend:</strong> what you'd do, and why.</p>
  <p><strong>If you do nothing:</strong> what stays true.</p>
</div>
```

- Say what she'd do in plain words: what to open, what to click, what to look for, and how long it takes. Leave out "The choice" if there isn't one.
- Explain every term that isn't in her everyday words. A span name, a function name, or a test file means nothing until you say what it does.
- Don't ask what you can settle. If she wouldn't care either way, decide, and record a guess.
- Don't ask for what an agent can do. A check in a browser or in Honeycomb goes in your Result as "for the coordinator to check", with the steps. Asking her to do a machine's job is a bug in the run.
- A yak for her (👩🏽‍🦱) carries the same content in its context, because she'll meet it later with this page gone. Name the yak in plain words, and put its id last.

## When to update

- At the start: status `working`, and the `story`'s first paragraph (why the task exists).
- When you make a guess: a Guesses block.
- When you want something from Jess: an ask.
- At the end: status (`merged-ready` when the suite is green and the branch is ready for the coordinator), the whole `story`, Result, Gotchas, and New yaks.

## How the update travels

The page update rides along in your own commits on your branch: edit the page, then commit it with the code change it describes. A status change with no code change gets its own small commit. The coordinator merges your branch, page and all.

If the repo has rules for HTML files it serves or formats, follow them on your page too. In html-revisor, that means running the formatter and then cleanup, so the page has no `data-hrv` attributes; after that, Read the page before your next Edit.

## Writing

Plain, direct sentences. No adverbs. Name files and yak IDs in `<code>`. No JS, and no external links except the diff link; relative links to the other pages here are fine.
