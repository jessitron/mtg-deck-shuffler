import { isDeepStrictEqual } from "node:util";
import { applyObjectDiff, JsonChunkAssembler, RecordOpType, type NetworkDiff, type TLPushRequest, type TLSocketServerSentDataEvent } from "@tldraw/sync-core";
import type { TLRecord } from "@tldraw/tlschema";
import type { SyncTable } from "../../src/server/syncTable";
import type { Connection, WireObserver } from "./network";
import type { ServerWrite } from "./serverWrite";

type Records = Map<string, TLRecord>;

/** What the server did with a push, as its records show right after it handled the frame. */
type PushOutcome = "applied" | "ignored" | "changedNothing";

/** A push the server handled, in server order. */
interface HandledPush {
  sessionId: string;
  clientClock: number;
  diff: NetworkDiff<TLRecord>;
  outcome: PushOutcome;
  before: Records;
  after: Records;
}

/**
 * A push_result, once it reaches the client: the server's word on one push. All three are
 * acknowledgments; only the first two promise a write.
 */
type Acknowledgment =
  | { kind: "committedAsSent" }
  | { kind: "committedAsRebased"; actualDiff: NetworkDiff<TLRecord> }
  | { kind: "discarded" };

function acknowledgmentOf(action: Extract<TLSocketServerSentDataEvent<TLRecord>, { type: "push_result" }>["action"]): Acknowledgment {
  if (action === "commit") return { kind: "committedAsSent" };
  if (action === "discard") return { kind: "discarded" };
  return { kind: "committedAsRebased", actualDiff: action.rebaseWithDiff };
}

/** The reference semantics of a wire diff: put sets, patch merges into what's there, remove deletes. */
export function applyNetworkDiff(records: Records, diff: NetworkDiff<TLRecord>): Records {
  const next = new Map(records);
  for (const [id, op] of Object.entries(diff)) {
    if (op[0] === RecordOpType.Put) next.set(id, op[1]);
    else if (op[0] === RecordOpType.Patch) {
      const existing = next.get(id);
      if (existing) next.set(id, applyObjectDiff(existing, op[1]));
    } else next.delete(id);
  }
  return next;
}

/** The reference semantics of a server write, matching `applyServerWrites`. */
export function applyServerWritesTo(records: Records, writes: readonly ServerWrite[]): Records {
  const next = new Map(records);
  for (const w of writes) {
    if (w.kind === "put") next.set(w.record.id, w.record);
    else if (w.kind === "remove") next.delete(w.id);
    else {
      const before = next.get(w.id)!;
      next.set(w.id, { ...before, ...w.changes, id: before.id, typeName: before.typeName } as TLRecord);
    }
  }
  return next;
}

const toRecords = (records: TLRecord[]): Records => new Map(records.map((r) => [r.id, r]));
const only = (records: Records, ids: Iterable<string>): Records => new Map([...ids].flatMap((id) => (records.has(id) ? [[id, records.get(id)!] as const] : [])));
const same = (a: Records, b: Records) => isDeepStrictEqual(Object.fromEntries(a), Object.fromEntries(b));

function differingIds(a: Records, b: Records): string[] {
  const ids = new Set([...a.keys(), ...b.keys()]);
  return [...ids].filter((id) => !isDeepStrictEqual(a.get(id), b.get(id)));
}

/**
 * O2. A plain map of records that follows the server's commits in server order: each push the
 * server handled, applied with the reference semantics or ignored, and each awaited server write.
 * After every push it must equal the server, every acknowledgment must agree with what the
 * server did, and nothing else may change the server's records.
 */
export interface ReferenceModel {
  readonly observer: WireObserver;
  serverWriteLanded(writes: readonly ServerWrite[]): void;
  /** Compares the server to the model; any difference is a violation. */
  checkTable(when: string): void;
  violations(): string[];
  records(): Records;
  stats(): { pushes: Record<PushOutcome, number>; acknowledgments: Record<Acknowledgment["kind"], number> };
}

export function startReferenceModel(table: SyncTable): ReferenceModel {
  let model = toRecords(table.records());
  const handled: HandledPush[] = [];
  const found: string[] = [];
  const assemblers = new Map<number, JsonChunkAssembler>();
  const pushes: Record<PushOutcome, number> = { applied: 0, ignored: 0, changedNothing: 0 };
  const acknowledgments: Record<Acknowledgment["kind"], number> = { committedAsSent: 0, committedAsRebased: 0, discarded: 0 };

  function pushHandled(sessionId: string, push: TLPushRequest<TLRecord>) {
    const server = toRecords(table.records());
    const diff = push.diff ?? {};
    const applied = applyNetworkDiff(model, diff);
    let outcome: PushOutcome;
    if (same(server, applied)) outcome = same(applied, model) ? "changedNothing" : "applied";
    else if (same(server, model)) outcome = "ignored";
    else {
      found.push(
        `push ${sessionId}#${push.clientClock}: the server's records are neither the push applied nor ignored; differing from applied: ${differingIds(server, applied).join(", ")}`
      );
      outcome = "applied";
    }
    pushes[outcome]++;
    const ids = Object.keys(diff);
    handled.push({ sessionId, clientClock: push.clientClock, diff, outcome, before: only(model, ids), after: only(server, ids) });
    model = server;
  }

  function acknowledged(sessionId: string, clientClock: number, ack: Acknowledgment) {
    acknowledgments[ack.kind]++;
    const push = handled.findLast((p) => p.sessionId === sessionId && p.clientClock === clientClock);
    const label = `${ack.kind} for ${sessionId}#${clientClock}`;
    if (!push) {
      found.push(`${label}: the server never handled that push`);
      return;
    }
    switch (ack.kind) {
      case "committedAsSent":
        if (!same(push.after, only(applyNetworkDiff(push.before, push.diff), Object.keys(push.diff))))
          found.push(`${label}: the server did not write what was sent (${push.outcome})`);
        break;
      case "discarded":
        if (!same(push.after, push.before)) found.push(`${label}: the server changed records it said it discarded`);
        break;
      case "committedAsRebased": {
        const strays = Object.keys(ack.actualDiff).filter((id) => !(id in push.diff));
        if (strays.length) found.push(`${label}: the rebase names records the push didn't touch: ${strays.join(", ")}`);
        if (!same(push.after, only(applyNetworkDiff(push.before, ack.actualDiff), Object.keys(push.diff))))
          found.push(`${label}: the rebase diff doesn't match what the server wrote`);
        break;
      }
    }
  }

  const observer: WireObserver = {
    serverReceived(connection: Connection, text: string) {
      let assembler = assemblers.get(connection.id);
      if (!assembler) assemblers.set(connection.id, (assembler = new JsonChunkAssembler()));
      const res = assembler.handleMessage(text);
      if (!res || !("data" in res)) return;
      const msg = res.data as { type: string };
      if (msg.type === "push") pushHandled(connection.sessionId, msg as TLPushRequest<TLRecord>);
    },
    clientReceived(connection: Connection, text: string) {
      const msg = JSON.parse(text) as { type: string; data?: TLSocketServerSentDataEvent<TLRecord>[] };
      const events = msg.type === "data" ? msg.data! : [msg as TLSocketServerSentDataEvent<TLRecord>];
      for (const e of events) if (e.type === "push_result") acknowledged(connection.sessionId, e.clientClock, acknowledgmentOf(e.action));
    },
  };

  return {
    observer,
    serverWriteLanded(writes) {
      model = applyServerWritesTo(model, writes);
    },
    checkTable(when) {
      const server = toRecords(table.records());
      if (!same(server, model)) {
        found.push(`${when}: the server's records changed with no push or server write to explain it: ${differingIds(server, model).join(", ")}`);
        model = server;
      }
    },
    violations: () => [...found],
    records: () => new Map(model),
    stats: () => ({ pushes: { ...pushes }, acknowledgments: { ...acknowledgments } }),
  };
}
