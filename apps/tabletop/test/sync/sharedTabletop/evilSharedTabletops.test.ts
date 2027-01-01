import { describe, expect, it } from "vitest";
import { fromWire, PROTOCOL_VERSION, toWire } from "../../../src/shared/sharedTabletop/protocol";
import { apply, contains, type Table, type Zone } from "../../../src/shared/sharedTabletop/table";
import type { Message } from "../evilServers";
import { checkGeneratedRuns } from "../generatedRuns";
import { checkJoin, checkRefusal } from "./sharedTabletopJoin";
import { sharedTabletopCommands, settleTheSharedTabletop } from "./sharedTabletopCommands";
import { aSharedTabletopGame, startSimulatedSharedTabletop, type Evil } from "./simulatedSharedTabletop";

/** Broken shared tabletop servers, each a real one with something wrong. Every one must fail a check. */
const RUNS = 400;

async function failureOf(evil: Evil): Promise<string | undefined> {
  try {
    await checkGeneratedRuns({ label: "evil shared tabletop", batching: "browser", commands: sharedTabletopCommands, runs: RUNS, startTable: (sim) => startSimulatedSharedTabletop(sim, { evil }), setUp: aSharedTabletopGame, settle: settleTheSharedTabletop });
    return undefined;
  } catch (error) {
    return String((error as Error).cause ?? error);
  }
}

const everyThird = () => {
  let n = 0;
  return () => ++n % 3 === 0;
};

/** Says no to an action it could have done. */
const dropsActionsSilently: Evil = () => {
  const now = everyThird();
  return {
    incoming(message, wire) {
      if (message.type !== "act" || !now()) return message;
      wire.toClient({ type: "refused", n: message.n, reason: "" });
      return null;
    },
  };
};

/** Applies an action to whatever arrival of the card is here now. */
const ignoresTheArrival: Evil = () => {
  const here = new Map<string, number>();
  return {
    outgoing(message) {
      for (const card of message.table?.cards ?? []) here.set(card.instanceId, card.arrival);
      if (message.action?.card?.arrival) here.set(message.action.card.instanceId, message.action.card.arrival);
      return message;
    },
    incoming: (message) => (message.type === "act" ? { ...message, action: { ...message.action, arrival: here.get(message.action.card) ?? 1 } } : message),
  };
};

/** Announces that it did something, and not what. */
const keepsItsOwnActionsQuiet: Evil = () => ({
  outgoing: (message) => (message.type === "happened" && !message.by ? { ...message, action: { kind: "seat joins", zones: [] } } : message),
});

/** Greets a returning tab with the first table anyone saw. */
const greetsWithAStaleTable: Evil = () => {
  let first: { table: unknown } | undefined;
  return {
    outgoing(message) {
      if (message.type !== "welcome") return message;
      first ??= message as never;
      return { ...message, table: first!.table };
    },
  };
};

/** Their cursor stays, with an empty hand. */
const keepsPresenceOfTheGone: Evil = () => {
  const cursors = new Map<string, Message>();
  return {
    outgoing(message) {
      for (const c of message.type === "welcome" ? message.cursors : message.type === "cursor" ? [message] : []) cursors.set(c.session, { ...c, type: "cursor", holding: undefined });
      return message.type === "gone" ? (cursors.get(message.session) ?? null) : message;
    },
  };
};

/** After each move, shows the table from before it for a moment, then the right one again. */
const flickers: Evil = () => {
  const views = new Map<number, { seq: number; table: Table }>();
  const cursors = new Map<number, Map<string, unknown>>();
  return {
    outgoing(message, wire) {
      if (message.type === "welcome") {
        views.set(wire.nth, { seq: message.seq, table: fromWire(message.table) });
        cursors.set(wire.nth, new Map(message.cursors.map((c: { session: string }) => [c.session, c])));
      }
      if (message.type === "cursor") cursors.get(wire.nth)?.set(message.session, message);
      if (message.type === "gone") cursors.get(wire.nth)?.delete(message.session);
      const before = views.get(wire.nth);
      if (message.type !== "happened" || !before) return message;
      views.set(wire.nth, { seq: message.seq, table: apply(before.table, message.action) });
      const show = ({ table }: { table: Table }) => {
        const { seq } = views.get(wire.nth)!;
        if (wire.isOpen()) wire.toClient({ type: "welcome", seq, table: toWire(table), yourLast: 0, cursors: [...cursors.get(wire.nth)!.values()] });
      };
      if (message.action.kind === "move card") {
        setTimeout(() => show(before), 32);
        setTimeout(() => show(views.get(wire.nth)!), 64);
      }
      return message;
    },
  };
};

/** Never tells a returning tab which of its actions are done. */
const forgetsWhatItHasDone: Evil = () => ({ outgoing: (message) => (message.type === "welcome" ? { ...message, yourLast: 0 } : message) });

const neverTellsTheSpine: Evil = () => ({ spine: () => ({ tell: (_envelope, answered) => answered({ kind: "heard" }) }) });

const namesTheOwner: Evil = () => ({
  spine: (real) => ({ tell: (envelope: any, answered) => real.tell({ ...envelope, initiator: { ...envelope.initiator, playerName: "ann" } }, answered) }),
});

/** Tells the Spine the zone under the middle of the card, not the one the pointer picked. */
const asksTheMiddleOfTheCard: Evil = () => {
  let zones: Zone[] = [];
  return {
    outgoing(message) {
      if (message.type === "welcome") zones = message.table.zones;
      return message;
    },
    spine: (real) => ({
      tell(envelope: any, answered) {
        const { to } = envelope.payload;
        if (!to || to.zone?.kind === "stack") return real.tell(envelope, answered);
        const zone = zones.find((z) => z.kind !== "stack" && contains(z, to));
        real.tell({ ...envelope, payload: { ...envelope.payload, to: { ...to, zone: zone ? { kind: zone.kind, seat: zone.seatId } : null } } }, answered);
      },
    }),
  };
};

/** Hears no for an answer, and tells the table yes. */
const losesTheCardTheSpineRefused: Evil = () => ({
  spine: (real) => ({ tell: (envelope, answered) => real.tell(envelope, (a) => answered(a.kind === "refused" ? { kind: "heard" } : a)) }),
});

/** Takes the card out of a player's hand, for everyone, before it does what they did with it. */
const putsTheCardBackBeforeItsDrop: Evil = () => {
  const pointing = new Map<number, unknown>();
  return {
    incoming(message, wire) {
      if (message.type === "cursor") pointing.set(wire.nth, message.at);
      if (message.type === "act" && pointing.has(wire.nth)) wire.toServer({ type: "cursor", at: pointing.get(wire.nth) });
      return message;
    },
  };
};

/** Once a player holds a card, they never let go. */
const neverLetsGo: Evil = () => {
  const held = new Map<number, unknown>();
  return {
    incoming(message, wire) {
      if (message.type !== "cursor") return message;
      if (message.holding) held.set(wire.nth, message.holding);
      return { ...message, holding: held.get(wire.nth) };
    },
  };
};

const hidesWhatPlayersHold: Evil = () => ({ outgoing: (message) => (message.type === "cursor" ? { ...message, holding: undefined } : message) });

describe("the harness catches a shared tabletop that", () => {
  it.each<[string, Evil, RegExp]>([
    ["drops actions silently", dropsActionsSilently, /O2|O1/],
    ["ignores which arrival of a card an action names", ignoresTheArrival, /O2|O1/],
    ["keeps its own actions quiet", keepsItsOwnActionsQuiet, /O1/],
    ["greets with a stale table", greetsWithAStaleTable, /O1/],
    ["keeps presence of the gone", keepsPresenceOfTheGone, /presence/],
    ["flickers", flickers, /flicker/],
    ["puts a held card back before its drop", putsTheCardBackBeforeItsDrop, /flicker/],
    ["never lets go of a held card", neverLetsGo, /who holds what/],
    ["hides what players hold", hidesWhatPlayersHold, /who holds what/],
    ["forgets what it has done", forgetsWhatItHasDone, /quiesced|O1|O5/],
    ["never tells the Spine", neverTellsTheSpine, /The Spine hears/],
    ["tells the Spine the wrong player", namesTheOwner, /The Spine hears/],
    ["tells the Spine the zone under the card's middle", asksTheMiddleOfTheCard, /The Spine hears/],
    ["loses a card the Spine refused to return", losesTheCardTheSpineRefused, /O2/],
  ])("%s", async (what, evil, caughtBy) => {
    const failure = await failureOf(evil);
    if (process.env.SYNC_STATS) process.stderr.write(`[${what}] ${failure}\n`);
    expect(failure).toMatch(caughtBy);
  }, 300_000);

  it("shows a joining tab an empty table first", async () => {
    const emptyFirst: Evil = () => ({ outgoing: (m) => (m.type === "welcome" ? { ...m, table: { ...m.table, cards: [] } } : m) });
    expect(await checkJoin(emptyFirst)).toEqual([expect.stringContaining("cy joins"), expect.stringContaining("bo reloads")]);
  });

  it("lets an out-of-date tab in", async () => {
    const letsAnyoneIn: Evil = () => ({ incoming: (m) => (m.type === "hello" ? { ...m, protocol: PROTOCOL_VERSION } : m) });
    expect(await checkRefusal(letsAnyoneIn)).toEqual([expect.stringContaining("isn't told to reload"), expect.stringContaining("changed card s0c0")]);
  });
});

describe("the shared tabletop", () => {
  it("shows a joining or reloading tab the server's table first", async () => expect(await checkJoin()).toEqual([]));
  it("refuses an out-of-date tab, and the table is untouched", async () => expect(await checkRefusal()).toEqual([]));
});
