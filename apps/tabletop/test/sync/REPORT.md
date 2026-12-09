# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled.

## Step 1 landed: the `SyncTable` port

- The port and the tldraw adapter are in `src/server/syncTable.ts`. The schema is in
  `src/server/tableSchema.ts`, so the harness can import it without pulling in the room registry.
- The methods use our names: `connect`, `write(tx)`, `records()`, `activeSessionCount()`.
  `records()` returns plain records, not tldraw's `RoomSnapshot`.
- **The port is the five operations, plus one thing to know.** Server writes read before they
  write: `cardRemoval` calls `getAll()` and `tableFurniture` calls `get()`, both inside the
  transaction. When server writes become data (put / patch / remove), those reads move outside the
  transaction or become preconditions.
- `connect` takes tldraw's `WebSocketMinimal` type. That's fine while we keep tldraw's wire
  protocol.
- All tests passed: vitest, the root `npm test`, and `verify.sh`.

## Spike: `TLSyncClient` runs headless

A throwaway spike, run outside the repo, proved it: no React, no DOM, no jsdom. A plain `Store`
with our schema and a hand-rolled socket pair were enough. One client reached the same state as
the server.

**What escapes our control** (PLAN.md step 4 says to bring this to you):

1. **`uniqueId()` escapes fake timers.** It keeps a nanoid random pool for the whole process, and
   it feeds the `connectRequestId` that goes out in every `connect` frame. Two runs of one seed
   differ. The fix is tldraw's own `mockUniqueId` (an internal export of `@tldraw/utils`).
2. **Under Vitest, tldraw turns off its own batching.** `NODE_ENV=test` makes its frame scheduler
   send every store change as its own push. A browser batches changes to the next animation frame
   and pushes at most 30 times a second. So a test-mode drag sends different frames than a
   browser does.
3. **Forcing browser batching back on exposes a leak.** We can force it on with a
   `requestAnimationFrame` stub. But the scheduler is module-level state that remembers the last
   flush time. If the fake clock rewinds between seeds, the second run stalls and never pushes.
   The fix is a clock that only moves forward for the whole worker, or one process per seed.
4. **Time has to advance in small steps, with frames delivered between steps.** One big jump
   trips the client's health check, and it resets the connection.

So far, the spec for a replacement's sim control face: seeded ids, a clock that only moves
forward, a seeded `Math.random`, and idle detection.

### Decision for you: which batching mode is the default?

- **`'browser'`** (forced animation-frame batching) sends what real clients send. The card-jump
  bug may depend on batching. It costs us a clock that never rewinds.
- **`'test'`** (tldraw's default under Vitest) is simpler, but every change is its own push.

I told step 3 to support both and default to `'browser'`. Say the word if you want otherwise.

## In flight

- **Step 2:** contract tests for the port.
- **Step 3:** one headless client over a fake socket, in both batching modes.
