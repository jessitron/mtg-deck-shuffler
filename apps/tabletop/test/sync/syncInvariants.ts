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
 * A tab's first sight of a value is free: a rebase shows merges no one wrote whole. Not so a
 * record leaving a tab while the table holds it: a merge never removes, so someone must have. So is its own
 * write not yet echoed, which shows again each time tldraw rebases it onto news from the server.
 * A tab that takes a value again, more times than writes have set it, is seeing the past: time travel,
 * or resurrection when the field is `@`. Leaving a value its own acknowledged write set is an
 * echo regression. A card's x or y going back to where it arrived is the card-jump symptom.
 *
 * Unless the value it leaves is the tab's own write, still unacknowledged: tldraw can drop that
 * for a moment and put it back when the server echoes it (a connect reply landing before the
 * frame that pushes it). That's a flicker. It must heal by the time the table is quiet. A reload
 * is no flicker: what it loses stays lost.
 *
 * One known path is set aside rather than reported: a connect reply that removes a record while
 * the tab's write to it waits for a frame. tldraw resurrects the record on that tab for good.
 *
 * A player's view runs on across a reload: the new tab's first sight of the table must agree
 * with the old tab's last. A reload may lose what the old tab hadn't heard confirmed (its sync
 * client's speculative changes, and changes its store hadn't yet handed the client), but only
 * if the tab couldn't reach the table for a reason the player would see (their network was
 * down, or the tab was redialing), or until moments ago: a write made offline gets the same
 * moments, counted from the tab's connect reply. A tab waiting on a reply that won't come (the
 * server sends it elsewhere) isn't reconnecting: it's stuck, and its clock runs. A write the
 * tab took as confirmed, or one it sat on for seconds over a working network, a reload may not
 * lose.
 *
 * Sessions end clean: `onSessionRemoved` fires once per session with the count of sessions
 * still live, and once the table is quiet no tab shows presence for a player with fewer live
 * sessions than presences.
 */
export interface SyncInvariants {
  readonly observer: WireObserver;
  /** A player's tab starts, or starts again after a reload: watch what its store holds and what its user writes. Returns a stop. */
  watchTab(player: string, tab: WatchedTab): () => void;
  /** The server's records may have changed; `player` made the change by a push, or undefined for the server. */
  serverChanged(player?: string): void;
  sessionConnected(sessionId: string): void;
  sessionRemoved(sessionId: string, numSessionsRemaining: number): void;
  /** Reads every tab's store. */
  observeTabs(): void;
  /** Once the table is quiet: presence for sessions that are gone must be gone. */
  checkPresence(when: string): void;
  /** Once the table is quiet: every flicker has healed. One that hasn't is a violation. */
  checkFlickers(when: string): void;
  /** Flickers that healed: a tab lost its own unacknowledged write for a moment, and got it back. */
  flickers(): string[];
  /** Breaks of the invariants along paths a test already pins; not violations. */
  pinnedPaths(): string[];
  /**
   * A connect reply removed these records while the player's tab had a write to them waiting for
   * its next frame: tldraw resurrects them on that tab for good. What follows for them is pinned.
   */
  connectReplyRemovedWaitingWrites(player: string, ids: string[]): void;
  isPinned(player: string, id: string): boolean;
  violations(): string[];
}

export interface WatchedTab {
  readonly store: Store<TLRecord, any>;
  /** Connected to the table: the sync client has its connect reply. */
  connected(): boolean;
  /** Frames reach it: no partition holds them, and the server sends its session's frames to this connection. */
  reachable(): boolean;
  sessionId(): string;
  /** The table has loaded: before then the player sees no table. */
  loaded(): boolean;
  /** Changes the tab's user made that it hasn't heard confirmed, as [before, after] pairs. */
  unconfirmed(): Array<[TLRecord | undefined, TLRecord | undefined]>;
  /** The player can tell the tab isn't syncing: their network is down, or the tab is redialing. */
  visiblyOffline(): boolean;
}

/** How long a write may take to reach the table over a working network before losing it on reload is the sync layer's fault. */
export const IN_FLIGHT_MS = 3_000;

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

/** What one player has seen and written, across their tab's reloads. */
interface View {
  player: string;
  name: string;
  tabs: number;
  watched: WatchedTab;
  seen: Map<string, TLRecord>;
  /** Fields a reload may legitimately take back, until the new tab first shows the table. */
  mayLose: Set<string> | null;
  /** When the user last wrote each field. */
  wroteAt: Map<string, number>;
  /** The last time the tab wasn't syncing yet: visibly offline, or waiting on a connect reply that's coming. */
  offlineAt: number;
  entries: Tally;
  local: Tally;
  echoes: Tally;
  awaitingEcho: Tally;
}

type HistoryEntry = { changes: { added: Record<string, TLRecord>; updated: Record<string, [TLRecord, TLRecord]>; removed: Record<string, TLRecord> } };

export function changedPairs({ added, updated, removed }: HistoryEntry["changes"]): Array<[TLRecord | undefined, TLRecord | undefined]> {
  return [
    ...Object.values(added).map((r): [undefined, TLRecord] => [undefined, r]),
    ...Object.values(updated),
    ...Object.values(removed).map((r): [TLRecord, undefined] => [r, undefined]),
  ];
}

const isDocument = (store: Store<TLRecord, any>, r: TLRecord) => store.scopedTypes.document.has(r.typeName);
const pathOf = (field: string) => field.slice(field.indexOf(" ") + 1);

export function startSyncInvariants(table: SyncTable, now: () => number, describeTime: () => string): SyncInvariants {
  const found: string[] = [];
  const resurrected = new Set<string>();
  const server = new Tally();
  const views = new Map<string, View>();
  const arrivals = new Map<string, { x: string; y: string }>();
  const live = new Set<string>();
  const sessionPlayer = new Map<string, string>();
  const flickering = new Map<string, { leaving: string; line: string }>();
  const healed: string[] = [];
  const pinned: string[] = [];
  const pinnedRecords = new Set<string>();
  let serverView = new Map<string, TLRecord>();

  const report = (line: string) => {
    if (found.length < 20) found.push(`${describeTime()} ${line}`);
  };

  function serverChanged(player?: string) {
    const current = new Map(table.records().map((r) => [r.id as string, r]));
    const echoOf = player === undefined ? undefined : views.get(player);
    for (const id of new Set([...serverView.keys(), ...current.keys()])) {
      const before = serverView.get(id);
      const after = current.get(id);
      if (before === after) continue;
      for (const [f, v] of fieldChanges(before, after)) {
        server.add(f, v);
        if (echoOf && echoOf.awaitingEcho.get(f, v) > 0) {
          echoOf.awaitingEcho.add(f, v, -1);
          echoOf.echoes.add(f, v);
        }
      }
      if (player === undefined && !before && after && (after as any).type === "mtg-card") arrivals.set(id, { x: stable(after.x), y: stable(after.y) });
    }
    serverView = current;
  }

  function enter(view: View, record: TLRecord, field: string, value: string, leaving: string) {
    const flicker = flickering.get(`${view.name} ${field}`);
    if (flicker && flicker.leaving === value) {
      flickering.delete(`${view.name} ${field}`);
      healed.push(`${flicker.line}, and back`);
    }
    if (view.mayLose?.has(field)) return;
    view.entries.add(field, value);
    const entries = view.entries.get(field, value);
    const paid = view.local.get(field, value) + server.get(field, value);
    const [id, path] = field.split(" ");
    const vanishes = path === "@" && value === GONE && serverView.has(id);
    if ((entries === 1 && !vanishes) || entries <= paid || view.awaitingEcho.get(field, value) > 0) return;
    if (resurrected.has(`${view.name} ${id}`)) return;
    if (pinnedRecords.has(`${view.player} ${id}`)) {
      resurrected.add(`${view.name} ${id}`);
      return void pinned.push(`${describeTime()} ${view.name} sees ${id} ${path} take ${shown(value)} again, after a connect reply removed it while the tab's write to it waited for a frame (tldrawSyncQuirks.test.ts)`);
    }
    if (path === "@") {
      resurrected.add(`${view.name} ${id}`);
      if (vanishes) return report(`vanishing: ${view.name} loses ${id}, which the table holds, and nobody removed it`);
      return report(`resurrection: ${view.name} sees ${id} again after it was removed, and nobody put it again`);
    }
    const arrival = arrivals.get(id);
    const what = `${view.name} sees ${id} ${path} go from ${shown(leaving)} back to ${shown(value)}`;
    const line =
      arrival && (record as any).type === "mtg-card" && (path === "x" || path === "y") && arrival[path] === value
        ? `card jump: ${what}, where it arrived on the table, with no new arrival`
        : view.echoes.get(field, leaving) > 0
          ? `echo regression: ${what}, after its own write of ${leaving} was acknowledged`
          : `time travel: ${what}, and no write set it again`;
    if (view.mayLose === null && view.awaitingEcho.get(field, leaving) > 0) {
      flickering.set(`${view.name} ${field}`, { leaving, line: `${describeTime()} ${line}` });
      return;
    }
    report(line);
  }

  function observe(view: View) {
    const { watched } = view;
    const { store } = watched;
    if (watched.visiblyOffline() || (!watched.connected() && watched.reachable())) view.offlineAt = now();
    if (!watched.loaded()) return;
    const shows = new Map<string, TLRecord>();
    for (const r of store.allRecords()) if (isDocument(store, r)) shows.set(r.id, r);
    for (const [id, before] of view.seen) {
      if (shows.has(id)) continue;
      const old = fieldsOf(before);
      for (const [f, v] of fieldChanges(before, undefined)) enter(view, before, f, v, v === GONE ? HERE : old.get(pathOf(f))!);
    }
    for (const [id, after] of shows) {
      const before = view.seen.get(id);
      if (before === after) continue;
      const old = before ? fieldsOf(before) : undefined;
      for (const [f, v] of fieldChanges(before, after)) enter(view, after, f, v, pathOf(f) === "@" ? GONE : (old?.get(pathOf(f)) ?? ABSENT));
    }
    view.seen = shows;
    view.mayLose = null;
  }

  function presenceCounts(view: View): Map<string, number> {
    const counts = new Map<string, number>();
    for (const r of view.watched.store.allRecords()) {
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
      let view = views.get(player);
      if (view) {
        view.tabs++;
        const was = view.name;
        view.name = `${player}'s tab #${view.tabs}`;
        for (const [key, flicker] of [...flickering]) {
          if (!key.startsWith(`${was} `)) continue;
          flickering.delete(key);
          flickering.set(`${view.name} ${key.slice(was.length + 1)}`, flicker);
        }
        view.watched = watched;
      } else {
        view = { player, name: `${player}'s tab`, tabs: 1, watched, seen: new Map(), mayLose: null, wroteAt: new Map(), offlineAt: 0, entries: new Tally(), local: new Tally(), echoes: new Tally(), awaitingEcho: new Tally() };
        views.set(player, view);
      }
      const mine = view;
      const stopIntercepting = (watched.store as any).addHistoryInterceptor((entry: HistoryEntry, source: string) => {
        if (source !== "user") return;
        for (const [before, after] of changedPairs(entry.changes)) {
          if (!isDocument(watched.store, (before ?? after)!)) continue;
          for (const [f, v] of fieldChanges(before, after)) {
            mine.local.add(f, v);
            mine.wroteAt.set(f, now());
            mine.awaitingEcho.add(f, v);
          }
        }
      });
      return () => {
        observe(mine);
        const mayLose = new Set<string>(mine.mayLose ?? []);
        const offline = watched.visiblyOffline();
        for (const [before, after] of watched.unconfirmed())
          for (const [f] of fieldChanges(after, before)) if (offline || now() - Math.max(mine.wroteAt.get(f) ?? 0, mine.offlineAt) < IN_FLIGHT_MS) mayLose.add(f);
        mine.mayLose = mayLose;
        for (const f of mayLose) flickering.delete(`${mine.name} ${f}`);
        stopIntercepting();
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
      for (const view of views.values()) observe(view);
    },
    checkPresence(when) {
      for (const view of views.values()) {
        if (!view.watched.connected() || !view.watched.reachable()) continue;
        for (const [player, count] of presenceCounts(view)) {
          const allowed = liveSessionsOf(player) - (player === view.player && live.has(view.watched.sessionId()) ? 1 : 0);
          if (count > allowed) report(`sessions end clean, ${when}: ${view.name} shows ${count} presence for ${player}, who has ${liveSessionsOf(player)} live sessions`);
        }
      }
    },
    checkFlickers(when) {
      for (const { line } of flickering.values()) report(`never healed, ${when}: ${line}`);
      flickering.clear();
    },
    flickers: () => [...healed],
    pinnedPaths: () => [...pinned],
    connectReplyRemovedWaitingWrites(player, ids) {
      for (const id of ids) pinnedRecords.add(`${player} ${id}`);
    },
    isPinned: (player, id) => pinnedRecords.has(`${player} ${id}`),
    violations: () => [...found],
  };
}
