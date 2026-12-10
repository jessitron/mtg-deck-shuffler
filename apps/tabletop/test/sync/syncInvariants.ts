import type { Store } from "@tldraw/store";
import type { TLRecord } from "@tldraw/tlschema";
import type { SyncTable } from "../../src/server/syncTable";
import type { Connection, WireObserver } from "./network";

/**
 * O5: what each tab sees over time must be explained by writes.
 *
 * A tab's store is read after every simulated frame and every command, field by field: a
 * record's `@` (here or gone), its top-level fields, and each `props.*` and `meta.*`; removing a
 * record sets each of its fields to nothing. Every time a tab's field takes a value, it spends one
 * write of that value. Writes that pay:
 *
 * - the tab's own local writes (a drag, an undo, a headless put), for that tab only;
 * - every change the server's records make, from a push or a server write, for every tab.
 *
 * So a tab's own write pays twice, once locally and once as the server commits it: a tab may lose
 * its own write for a moment (a remove from someone else lands before its push does) and get it
 * back. That costs some reach: a tab flickering back to a value it wrote itself goes unseen once.
 *
 * A tab's first sight of a value is free: a rebase shows merges no one wrote whole. So is its own
 * write not yet echoed, which shows again each time tldraw rebases it onto news from the server.
 * A tab that takes a value again, more times than writes have set it, is seeing the past: time travel,
 * or resurrection when the field is `@`. Leaving a value its own acknowledged write set is an
 * echo regression. A card's x or y going back to where it arrived is the card-jump symptom.
 *
 * Sessions end clean: `onSessionRemoved` fires once per session with the count of sessions
 * still live, and once the table is quiet no tab shows presence for a player with fewer live
 * sessions than presences.
 */
export interface SyncInvariants {
  readonly observer: WireObserver;
  /** A tab starts: watch what its store holds and what its user writes. Returns a stop. */
  watchTab(player: string, tab: WatchedTab): () => void;
  /** The server's records may have changed; `player` made the change by a push, or undefined for the server. */
  serverChanged(player?: string): void;
  sessionConnected(sessionId: string): void;
  sessionRemoved(sessionId: string, numSessionsRemaining: number): void;
  /** Reads every tab's store. */
  observeTabs(): void;
  /** Once the table is quiet: presence for sessions that are gone must be gone. */
  checkPresence(when: string): void;
  violations(): string[];
}

export interface WatchedTab {
  readonly store: Store<TLRecord, any>;
  /** Connected to the table: the sync client has its connect reply. */
  connected(): boolean;
  /** Frames reach it: no partition holds them. */
  reachable(): boolean;
}

const ABSENT = "∅";
const HERE = "here";
const GONE = "gone";

function stable(v: unknown): string {
  if (v === undefined) return ABSENT;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.keys(v)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

function fieldsOf(r: TLRecord): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(r)) {
    if (k === "id" || k === "typeName") continue;
    if ((k === "props" || k === "meta") && v && typeof v === "object") for (const [pk, pv] of Object.entries(v)) out.set(`${k}.${pk}`, stable(pv));
    else out.set(k, stable(v));
  }
  return out;
}

type FieldValue = [field: string, value: string];

/** The field values a change from `before` to `after` sets. A new record sets every field. */
export function fieldChanges(before: TLRecord | undefined, after: TLRecord | undefined): FieldValue[] {
  const id = (before ?? after)!.id;
  if (!after) return [[`${id} @`, GONE], ...[...fieldsOf(before!).keys()].map((p): FieldValue => [`${id} ${p}`, ABSENT])];
  const a = fieldsOf(after);
  if (!before) return [[`${id} @`, HERE], ...[...a].map(([p, v]): FieldValue => [`${id} ${p}`, v])];
  const b = fieldsOf(before);
  const out: FieldValue[] = [];
  for (const p of new Set([...b.keys(), ...a.keys()])) {
    const v = a.get(p) ?? ABSENT;
    if (v !== (b.get(p) ?? ABSENT)) out.push([`${id} ${p}`, v]);
  }
  return out;
}

const shown = (v: string) => (v.length > 60 ? `${v.slice(0, 57)}...` : v);

class Tally {
  private counts = new Map<string, number>();
  private key = (f: string, v: string) => `${f}\u0000${v}`;
  get = (f: string, v: string) => this.counts.get(this.key(f, v)) ?? 0;
  add(f: string, v: string, n = 1) {
    this.counts.set(this.key(f, v), this.get(f, v) + n);
  }
}

interface Tab {
  name: string;
  player: string;
  watched: WatchedTab;
  seen: Map<string, TLRecord>;
  entries: Tally;
  local: Tally;
  echoes: Tally;
  awaitingEcho: Tally;
}

const isDocument = (store: Store<TLRecord, any>, r: TLRecord) => store.scopedTypes.document.has(r.typeName);

export function startSyncInvariants(table: SyncTable, describeTime: () => string): SyncInvariants {
  const found: string[] = [];
  const resurrected = new Set<string>();
  const server = new Tally();
  const tabs = new Map<string, Tab>();
  const currentTab = new Map<string, Tab>();
  const instances = new Map<string, number>();
  const arrivals = new Map<string, { x: string; y: string }>();
  const live = new Set<string>();
  const sessionPlayer = new Map<string, string>();
  let serverView = new Map<string, TLRecord>();

  const report = (line: string) => {
    if (found.length < 20) found.push(`${describeTime()} ${line}`);
  };

  function serverChanged(player?: string) {
    const now = new Map(table.records().map((r) => [r.id as string, r]));
    for (const id of new Set([...serverView.keys(), ...now.keys()])) {
      const before = serverView.get(id);
      const after = now.get(id);
      if (before === after) continue;
      const echoOf = player === undefined ? undefined : currentTab.get(player);
      for (const [f, v] of fieldChanges(before, after)) {
        server.add(f, v);
        if (echoOf && echoOf.awaitingEcho.get(f, v) > 0) {
          echoOf.awaitingEcho.add(f, v, -1);
          echoOf.echoes.add(f, v);
        }
      }
      if (player === undefined && !before && after && (after as any).type === "mtg-card") arrivals.set(id, { x: stable(after.x), y: stable(after.y) });
    }
    serverView = now;
  }

  function enter(tab: Tab, record: TLRecord, field: string, value: string, leaving: string) {
    tab.entries.add(field, value);
    const entries = tab.entries.get(field, value);
    const paid = tab.local.get(field, value) + server.get(field, value);
    if (entries === 1 || entries <= paid || tab.awaitingEcho.get(field, value) > 0) return;
    const [id, path] = field.split(" ");
    if (resurrected.has(`${tab.name} ${id}`)) return;
    if (path === "@") {
      resurrected.add(`${tab.name} ${id}`);
      return report(`resurrection: ${tab.name} sees ${id} again after it was removed, and nobody put it again`);
    }
    const arrival = arrivals.get(id);
    const what = `${tab.name} sees ${id} ${path} go from ${shown(leaving)} back to ${shown(value)}`;
    if (arrival && (record as any).type === "mtg-card" && (path === "x" || path === "y") && arrival[path] === value)
      return report(`card jump: ${what}, where it arrived on the table, with no new arrival`);
    if (tab.echoes.get(field, leaving) > 0) return report(`echo regression: ${what}, after its own write of ${leaving} was acknowledged`);
    report(`time travel: ${what}, and no write set it again`);
  }

  function observe(tab: Tab) {
    const { store } = tab.watched;
    const now = new Map<string, TLRecord>();
    for (const r of store.allRecords()) if (isDocument(store, r)) now.set(r.id, r);
    for (const [id, before] of tab.seen) {
      if (now.has(id)) continue;
      const old = fieldsOf(before);
      for (const [f, v] of fieldChanges(before, undefined)) enter(tab, before, f, v, v === GONE ? HERE : old.get(f.slice(f.indexOf(" ") + 1))!);
    }
    for (const [id, after] of now) {
      const before = tab.seen.get(id);
      if (before === after) continue;
      const old = before ? fieldsOf(before) : undefined;
      for (const [f, v] of fieldChanges(before, after)) {
        const path = f.slice(f.indexOf(" ") + 1);
        enter(tab, after, f, v, path === "@" ? GONE : (old?.get(path) ?? ABSENT));
      }
    }
    tab.seen = now;
  }

  function presenceCounts(tab: Tab): Map<string, number> {
    const counts = new Map<string, number>();
    for (const r of tab.watched.store.allRecords()) {
      if (r.typeName !== "instance_presence") continue;
      const who = (r as any).userName as string;
      counts.set(who, (counts.get(who) ?? 0) + 1);
    }
    return counts;
  }

  const liveSessionsOf = (player: string) => [...live].filter((s) => sessionPlayer.get(s) === player).length;

  for (const r of table.records()) for (const [f, v] of fieldChanges(undefined, r)) server.add(f, v);
  serverView = new Map(table.records().map((r) => [r.id as string, r]));

  return {
    observer: {
      serverReceived(connection: Connection) {
        sessionPlayer.set(connection.sessionId, connection.client);
        serverChanged(connection.client);
      },
    },
    watchTab(player, watched) {
      const n = (instances.get(player) ?? 0) + 1;
      instances.set(player, n);
      const tab: Tab = {
        name: n === 1 ? `${player}'s tab` : `${player}'s tab #${n}`,
        player,
        watched,
        seen: new Map(),
        entries: new Tally(),
        local: new Tally(),
        echoes: new Tally(),
        awaitingEcho: new Tally(),
      };
      tabs.set(tab.name, tab);
      currentTab.set(player, tab);
      const stopIntercepting = (watched.store as any).addHistoryInterceptor((entry: { changes: { added: Record<string, TLRecord>; updated: Record<string, [TLRecord, TLRecord]>; removed: Record<string, TLRecord> } }, source: string) => {
        if (source !== "user") return;
        const { added, updated, removed } = entry.changes;
        const changed: Array<[TLRecord | undefined, TLRecord | undefined]> = [
          ...Object.values(added).map((r): [undefined, TLRecord] => [undefined, r]),
          ...Object.values(updated),
          ...Object.values(removed).map((r): [TLRecord, undefined] => [r, undefined]),
        ];
        for (const [before, after] of changed) {
          if (!isDocument(watched.store, (before ?? after)!)) continue;
          for (const [f, v] of fieldChanges(before, after)) {
            tab.local.add(f, v);
            tab.awaitingEcho.add(f, v);
          }
        }
      });
      return () => {
        observe(tab);
        stopIntercepting();
        tabs.delete(tab.name);
      };
    },
    serverChanged,
    sessionConnected(sessionId) {
      live.add(sessionId);
    },
    sessionRemoved(sessionId, numSessionsRemaining) {
      if (!live.delete(sessionId)) report(`sessions end clean: ${sessionId} was removed twice`);
      if (numSessionsRemaining !== live.size) report(`sessions end clean: removing ${sessionId} left ${numSessionsRemaining} sessions, but ${live.size} are live`);
    },
    observeTabs() {
      for (const tab of tabs.values()) observe(tab);
    },
    checkPresence(when) {
      for (const tab of tabs.values()) {
        if (!tab.watched.connected() || !tab.watched.reachable()) continue;
        for (const [player, count] of presenceCounts(tab)) {
          const allowed = liveSessionsOf(player) - (player === tab.player ? 1 : 0);
          if (count > allowed) report(`sessions end clean, ${when}: ${tab.name} shows ${count} presence for ${player}, who has ${liveSessionsOf(player)} live sessions`);
        }
      }
    },
    violations: () => [...found],
  };
}
