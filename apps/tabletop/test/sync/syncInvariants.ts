import type { Store } from "@tldraw/store";
import type { TLRecord } from "@tldraw/tlschema";
import type { Connection, WireObserver } from "./network";
import { entitiesOf, projectRecords } from "./tableState";

/**
 * O5: presence, and no flicker.
 *
 * **Presence (objective 5).** Sessions end clean: `onSessionRemoved` fires once per session with
 * the count of sessions still live. Once the table is quiet, no tab shows presence for a player
 * with fewer live sessions than presences, and every tab sees the cursor of every other player
 * whose tab is online and sharing one.
 *
 * **No flicker (objective 8).** A tab's view of the table (`tableState.ts`) is read after every
 * simulated frame and every command. A flicker: the tab's view of one thing on the table goes
 * back to a value it showed before, then forward again, with no action in between. An action, to
 * a tab, is its user's write, or news of someone else's: a frame from the server that changes the
 * table (a patch, a rebase, a connect reply with changes). News counts when it arrives, and again
 * when the tab first shows a change after it that isn't its user's own. An acknowledgment of the
 * tab's own write is no news.
 *
 * One known path is set aside rather than reported: a connect reply that overwrites a write
 * waiting for the tab's next frame (`cardsJumpToEntryPosition.test.ts`). When the reply removes
 * the record, tldraw resurrects it on that tab for good, and O1 sets it aside too.
 */
export interface SyncInvariants {
  readonly observer: WireObserver;
  /** A player's tab starts, or starts again after a reload: watch what it shows and what its user writes. Returns a stop. */
  watchTab(player: string, tab: WatchedTab): () => void;
  sessionConnected(sessionId: string): void;
  sessionRemoved(sessionId: string, numSessionsRemaining: number): void;
  /** Reads every tab's view of the table. */
  observeTabs(): void;
  /** Once the table is quiet: presence for sessions that are gone is gone, and every online player's cursor shows. */
  checkPresence(when: string): void;
  /** Breaks of the invariants along paths a test already pins; not violations. */
  pinnedPaths(): string[];
  /**
   * A connect reply overwrote writes the player's tab had waiting for its next frame, to these
   * entities. Their flickers until the next action are pinned; when `removed`, all that follows
   * for them on that tab is.
   */
  connectReplyOverwroteWaitingWrites(player: string, entities: string[], removed: boolean): void;
  isPinned(player: string, entity: string): boolean;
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
  /** The tab shares its user's cursor with the table. */
  sharesCursor(): boolean;
}

const ABSENT = "∅";
const shown = (v: string) => (v.length > 80 ? `${v.slice(0, 77)}...` : v);

/** What one player's tab has shown of one thing on the table. */
interface Track {
  /** Values shown before the last action. */
  earlier: Set<string>;
  /** Values shown since the last action, without repeats in a row. */
  window: string[];
}

/** What one player has seen, across their tab's reloads. */
interface View {
  player: string;
  name: string;
  tabs: number;
  watched: WatchedTab;
  tracks: Map<string, Track>;
  /** The records it last read: tldraw's records are immutable, so the same objects show the same table. */
  read: TLRecord[];
  observed: boolean;
  /** It has news to show, heard before the last read. One change shows all of it: a tab applies what it has heard at once. */
  hasNews: boolean;
  /** It heard news since the last read, perhaps after this frame's change was made: that news still waits. */
  heardNews: boolean;
  /** The player wrote since the last read, so the next change shows that, and the news waits on. */
  wrote: boolean;
}

/** Whether a frame from the server changes the table: a patch, a rebase, or a connect reply that carries changes. Presence isn't the table. */
function isNews(text: string): boolean {
  const msg = JSON.parse(text) as { type: string; diff?: object; data?: Array<{ type: string; diff?: object; action?: unknown }> };
  const changesTable = (diff: object | undefined) => !!diff && Object.keys(diff).some((id) => !id.startsWith("instance_presence:"));
  if (msg.type === "connect") return changesTable(msg.diff);
  const events = msg.type === "data" ? msg.data! : [msg as { type: string; diff?: object; action?: unknown }];
  return events.some((e) => {
    if (e.type === "patch") return changesTable(e.diff);
    return e.type === "push_result" && typeof e.action === "object" && changesTable((e.action as { rebaseWithDiff?: object }).rebaseWithDiff);
  });
}

const isDocument = (store: Store<TLRecord, any>, r: TLRecord) => store.scopedTypes.document.has(r.typeName);

export function startSyncInvariants(describeTime: () => string): SyncInvariants {
  const found: string[] = [];
  const views = new Map<string, View>();
  const live = new Set<string>();
  const sessionPlayer = new Map<string, string>();
  const pinned: string[] = [];
  const pinnedForGood = new Set<string>();
  let pinnedUntilAction = new Set<string>();

  const report = (line: string) => {
    if (found.length < 20) found.push(`${describeTime()} ${line}`);
  };

  const newTrack = (view: View): Track => ({ earlier: new Set(view.observed ? [ABSENT] : []), window: [] });

  function forget(view: View) {
    for (const track of view.tracks.values()) {
      const now = track.window.at(-1);
      for (const v of track.window) track.earlier.add(v);
      track.window = now === undefined ? [] : [now];
    }
  }

  /** The player's tab acted: its user wrote, or it heard news. */
  function acted(player: string, news: boolean) {
    for (const key of [...pinnedUntilAction]) if (key.startsWith(`${player} `)) pinnedUntilAction.delete(key);
    const view = views.get(player);
    if (!view) return;
    forget(view);
    if (news) view.heardNews = true;
    else view.wrote = true;
  }

  function see(view: View, entity: string, value: string, track: Track) {
    const { window } = track;
    if (window.at(-1) === value) return;
    window.push(value);
    const last = window.length - 1;
    const before = window.indexOf(value);
    if (before === last) return;
    const shownBefore = (v: string) => track.earlier.has(v) || window.slice(0, before).includes(v);
    const back = window.slice(before + 1, last).find((v) => v !== value && shownBefore(v));
    if (back === undefined) return;
    track.window = [value];
    for (const v of window) track.earlier.add(v);
    const line = `flicker: ${view.name} shows ${entity} back at ${shown(back)}, then forward again at ${shown(value)}, with no action in between`;
    const key = `${view.player} ${entity}`;
    if (pinnedForGood.has(key) || pinnedUntilAction.has(key)) pinned.push(`${describeTime()} ${line}, after a connect reply overwrote the tab's waiting write (cardsJumpToEntryPosition.test.ts)`);
    else report(line);
  }

  function observe(view: View) {
    readTable(view);
    view.hasNews ||= view.heardNews;
    view.heardNews = false;
  }

  function readTable(view: View) {
    const { store } = view.watched;
    if (!view.watched.loaded()) return;
    const records = store.allRecords().filter((r) => isDocument(store, r));
    if (view.observed && records.length === view.read.length && records.every((r, i) => r === view.read[i])) return;
    view.read = records;
    if (view.wrote) view.wrote = false;
    else if (view.hasNews) {
      view.hasNews = false;
      forget(view);
    }
    const values = new Map([...entitiesOf(projectRecords(records))].map(([k, v]) => [k, JSON.stringify(v)]));
    for (const entity of new Set([...view.tracks.keys(), ...values.keys()])) {
      let track = view.tracks.get(entity);
      if (!track) view.tracks.set(entity, (track = newTrack(view)));
      see(view, entity, values.get(entity) ?? ABSENT, track);
    }
    view.observed = true;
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
  const online = (tab: WatchedTab) => tab.connected() && tab.reachable() && tab.loaded() && live.has(tab.sessionId());

  return {
    observer: {
      serverReceived(connection: Connection) {
        sessionPlayer.set(connection.sessionId, connection.client);
      },
      clientReceived(connection: Connection, text: string) {
        if (isNews(text)) acted(connection.client, true);
      },
    },
    watchTab(player, watched) {
      let view = views.get(player);
      if (view) {
        view.tabs++;
        view.name = `${player}'s tab #${view.tabs}`;
        view.watched = watched;
      } else {
        view = { player, name: `${player}'s tab`, tabs: 1, watched, tracks: new Map(), read: [], observed: false, hasNews: false, heardNews: false, wrote: false };
        views.set(player, view);
      }
      const mine = view;
      const stopIntercepting = (watched.store as any).addHistoryInterceptor((entry: { changes: { added: object; updated: Record<string, [TLRecord, TLRecord]>; removed: object } }, source: string) => {
        if (source !== "user") return;
        const { added, updated, removed } = entry.changes;
        const records = [...Object.values(added), ...Object.values(updated).map(([, after]) => after), ...Object.values(removed)] as TLRecord[];
        if (records.some((r) => isDocument(watched.store, r))) acted(player, false);
      });
      return () => {
        observe(mine);
        stopIntercepting();
      };
    },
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
        const counts = presenceCounts(view);
        for (const [player, count] of counts) {
          const allowed = liveSessionsOf(player) - (player === view.player && live.has(view.watched.sessionId()) ? 1 : 0);
          if (count > allowed) report(`presence, ${when}: ${view.name} shows ${count} presence for ${player}, who has ${liveSessionsOf(player)} live sessions`);
        }
        if (!online(view.watched)) continue;
        for (const other of views.values()) {
          if (other === view || !online(other.watched) || !other.watched.sharesCursor()) continue;
          if (!counts.get(other.player)) report(`presence, ${when}: ${view.name} shows no cursor for ${other.player}, who is online and sharing one`);
        }
      }
    },
    pinnedPaths: () => [...pinned],
    connectReplyOverwroteWaitingWrites(player, entities, removed) {
      for (const e of entities) (removed ? pinnedForGood : pinnedUntilAction).add(`${player} ${e}`);
    },
    isPinned: (player, entity) => pinnedForGood.has(`${player} ${entity}`),
    violations: () => [...found],
  };
}
