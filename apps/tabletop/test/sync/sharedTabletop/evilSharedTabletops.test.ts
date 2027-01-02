import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { fromWire, PROTOCOL_VERSION, toWire } from "../../../src/shared/sharedTabletop/protocol";
import { apply, contains, type Card, type Table, type Zone } from "../../../src/shared/sharedTabletop/table";
import type { Message, Wire } from "../evilServers";
import { checkGeneratedRuns } from "../generatedRuns";
import { checkJoin, checkRefusal } from "./sharedTabletopJoin";
import { sharedTabletopCommands, settleTheSharedTabletop } from "./sharedTabletopCommands";
import { aSharedTabletopGame, startSimulatedSharedTabletop, type Evil } from "./simulatedSharedTabletop";

/** Broken shared tabletop servers, each a real one with something wrong. Every one must fail a check, and the first failure ends its runs. */
const RUNS = 2_000;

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

/** After each of these actions, shows the table from before it for a moment, then the right one again. */
const flickers = (on: string): Evil => () => {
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
      if (message.action.kind === on) {
        setTimeout(() => show(before), 32);
        setTimeout(() => show(views.get(wire.nth)!), 64);
      }
      return message;
    },
  };
};

/** Never tells a returning tab which of its actions are done. */
const forgetsWhatItHasDone: Evil = () => ({ outgoing: (message) => (message.type === "welcome" ? { ...message, yourLast: 0 } : message) });

/** Except of a return: a returned card the Spine never hears of is nowhere, which is another wrong. */
const neverTellsTheSpine: Evil = () => ({ spine: (real) => ({ tell: (envelope, answered) => (envelope.name === "card.returned" ? real.tell(envelope, answered) : answered({ kind: "heard" })) }) });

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

/** Tells the others that a hand is empty before it says where the card went. */
const putsTheCardBackBeforeItsDrop: Evil = () => {
  const holding = new Map<string, Message>();
  return {
    outgoing(message, wire) {
      const cursors: Message[] = message.type === "welcome" ? message.cursors : message.type === "cursor" ? [message] : [];
      for (const cursor of cursors) holding.set(`${wire.nth} ${cursor.session}`, cursor);
      if (message.type !== "happened" || !["move card", "return card"].includes(message.action.kind)) return message;
      for (const [key, cursor] of holding) {
        if (key.startsWith(`${wire.nth} `) && cursor.holding?.card === message.action.card) wire.toClient({ ...cursor, type: "cursor", holding: undefined });
      }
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

/** Every connection's last word about its cursor, for an evil that reaches into other players' hands. */
function startHands() {
  const said = new Map<Wire, Message>();
  return {
    points: (wire: Wire, message: Message) => void (message.type === "cursor" && said.set(wire, message)),
    othersHolding: (wire: Wire, card: string) => [...said].filter(([other, { holding }]) => other !== wire && holding?.card === card).map(([other, message]) => ({ other, message })),
  };
}

/** Takes the card out of its player's hand for as long as another's action takes. */
const letsAnyoneActOnAHeldCard: Evil = () => {
  const hands = startHands();
  return {
    incoming(message, wire) {
      hands.points(wire, message);
      if (message.type !== "act") return message;
      const holders = hands.othersHolding(wire, message.action.card);
      for (const { other, message } of holders) other.toServer({ ...message, holding: undefined });
      wire.toServer(message);
      for (const { other, message } of holders) other.toServer(message);
      return null;
    },
  };
};

const givesACardToTheLastHand: Evil = () => {
  const hands = startHands();
  return {
    incoming(message, wire) {
      hands.points(wire, message);
      if (message.holding) for (const { other, message: theirs } of hands.othersHolding(wire, message.holding.card)) other.toServer({ ...theirs, holding: undefined });
      return message;
    },
  };
};

/** Takes the card up again for a player whose hand is gone, and then their drop. */
const takesADropFromAHandThatsGone: Evil = () => {
  const clients = new Map<number, string>();
  /** The last hold each tab spoke of, by any of its connections. */
  const holds = new Map<string, Message>();
  return {
    incoming(message, wire) {
      if (message.type === "hello") clients.set(wire.nth, message.client);
      const client = clients.get(wire.nth)!;
      if (message.type === "cursor" && message.holding) holds.set(client, message);
      const held = holds.get(client);
      if (message.type === "act" && ["move card", "return card"].includes(message.action.kind) && held?.holding.card === message.action.card) wire.toServer(held!);
      return message;
    },
  };
};

/** A tab that dials again finds its hand empty, though nobody had noticed it was gone. */
const emptiesTheHandOfATabThatDialsAgain: Evil = () => {
  const wires = new Map<string, Wire>();
  return {
    incoming(message, wire) {
      if (message.type !== "hello") return message;
      const before = wires.get(message.client);
      wires.set(message.client, wire);
      if (before && before !== wire) before.toServer({ type: "cursor", at: { x: 0, y: 0 } });
      return message;
    },
  };
};

/** Says yes to a Transform sent before its player heard that the card is face down. */
const transformsAFaceDownCard: Evil = () => {
  const views = new Map<number, { seq: number; table: Table }>();
  const asked = new Map<string, Message>();
  return {
    incoming(message, wire) {
      if (message.type === "act") asked.set(`${wire.nth} ${message.n}`, message.action);
      return message;
    },
    outgoing(message, wire) {
      if (message.type === "welcome") views.set(wire.nth, { seq: message.seq, table: fromWire(message.table) });
      const view = views.get(wire.nth);
      if (!view) return message;
      if (message.type === "happened") views.set(wire.nth, { seq: message.seq, table: apply(view.table, message.action) });
      const action = message.type === "refused" ? asked.get(`${wire.nth} ${message.n}`) : undefined;
      const card = action?.kind === "transform card" ? view.table.cards.get(action.card) : undefined;
      if (!card?.faceDown || !card.backImageUrl || card.face === action!.face) return message;
      const table = { ...view.table, cards: new Map(view.table.cards).set(card.instanceId, { ...card, face: action!.face }) };
      return { type: "welcome", seq: view.seq, table: toWire(table), yourLast: message.n, cursors: [] };
    },
  };
};

/** Their cursor goes, unless it holds a card. */
const leavesACardInTheHandOfTheGone: Evil = () => {
  const holding = new Set<string>();
  return {
    outgoing(message) {
      if (message.type === "cursor") holding[message.holding ? "add" : "delete"](message.session);
      return message.type === "gone" && holding.has(message.session) ? null : message;
    },
  };
};

/** Tells the tabs of something harmless instead. */
const keepsQuietAbout = (what: (action: Message) => boolean): Evil => () => ({
  outgoing: (message) => (message.type === "happened" && what(message.action) ? { ...message, action: { kind: "seat joins", seat: {}, zones: [] } } : message),
});

/** No tab hears of a departing card, in an action or a welcome. */
const takesAReturnedCardAwayAtOnce: Evil = () => ({
  outgoing(message) {
    if (message.type === "welcome") return { ...message, table: { ...message.table, departing: [] } };
    return message.type === "happened" && message.action.kind === "return card" ? { ...message, action: { ...message.action, kind: "card taken back" } } : message;
  },
});

/** A Spine it can't reach is good enough. */
const takesSilenceForAYes: Evil = () => ({
  spine: (real) => ({ tell: (envelope, answered) => real.tell(envelope, (a) => answered(a.kind === "unreachable" ? { kind: "heard" } : a)) }),
});

const hidesWhatPlayersHold: Evil = () => ({ outgoing: (message) => (message.type === "cursor" ? { ...message, holding: undefined } : message) });

/** Does the opposite of what's so, whatever the player wanted. */
const toggles = <T,>(kind: string, field: "tapped" | "face" | "faceDown", opposite: (now: T) => T): Evil => () => {
  const now = new Map<string, T>();
  return {
    outgoing(message) {
      for (const card of message.table?.cards ?? []) now.set(card.instanceId, card[field]);
      if (message.type === "happened" && message.action.kind === kind) now.set(message.action.card, message.action[field]);
      if (message.type === "happened" && message.action.card?.instanceId) now.set(message.action.card.instanceId, message.action.card[field]);
      return message;
    },
    incoming: (message) =>
      message.type === "act" && message.action.kind === kind && now.has(message.action.card) ? { ...message, action: { ...message.action, [field]: opposite(now.get(message.action.card)!) } } : message,
  };
};
const not = (so: boolean) => !so;
const togglesTaps = toggles("tap card", "tapped", not);
const togglesTransforms = toggles("transform card", "face", (face) => (face === "front" ? "back" : "front"));
const togglesTurns = toggles("turn card over", "faceDown", not);

const tapsACardInsteadOfRaisingIt: Evil = () => ({
  incoming: (message) => (message.type === "act" && message.action.kind === "bring card to front" ? { ...message, action: { ...message.action, kind: "tap card", tapped: true } } : message),
});

/** Everyone but the player who did it hears of something harmless. */
const tellsOnlyWhoeverDidIt = (kind: string): Evil => () => {
  const clients = new Map<number, string>();
  return {
    incoming(message, wire) {
      if (message.type === "hello") clients.set(wire.nth, message.client);
      return message;
    },
    outgoing: (message, wire) => (message.type === "happened" && message.action.kind === kind && message.by.client !== clients.get(wire.nth) ? { ...message, action: { kind: "seat joins", seat: {}, zones: [] } } : message),
  };
};
const keepsTransformsFromTheOthers = tellsOnlyWhoeverDidIt("transform card");
const keepsTurnsFromTheOthers = tellsOnlyWhoeverDidIt("turn card over");
const keepsTapsFromTheOthers = tellsOnlyWhoeverDidIt("tap card");
const raisesACardForWhoeverClicked = tellsOnlyWhoeverDidIt("bring card to front");

const tellsTheSpine = (lie: (envelope: any) => object): Evil => () => ({ spine: (real) => ({ tell: (envelope, answered) => real.tell({ ...envelope, ...lie(envelope) }, answered) }) });
const tellsTheSpineAnUntapIsATap = tellsTheSpine(({ name }) => (name === "card.untapped" ? { name: "card.tapped" } : {}));
const tellsTheSpineItWasTurnedFaceUp = tellsTheSpine(({ name, payload }) => (name === "card.turned-face-down" ? { name: "card.turned-face-up", payload: { ...payload, face: "front" } } : {}));
/** As it would if it hid what's under a face-down card, or read the side before the action. */
const tellsTheSpineTheFrontIsUp = tellsTheSpine(({ payload }) => (payload.face ? { payload: { ...payload, face: "front" } } : {}));

/** This takes the card out of whoever's hand it's in. */
const emptiesAHandAt = (kind: string): Evil => () => {
  const cursors = new Map<string, Message>();
  return {
    outgoing(message, wire) {
      if (message.type === "cursor") cursors.set(`${wire.nth} ${message.session}`, message);
      if (message.type === "gone") cursors.delete(`${wire.nth} ${message.session}`);
      if (message.type === "happened" && message.action.kind === kind) {
        for (const [key, cursor] of cursors) if (key.startsWith(`${wire.nth} `) && cursor.holding?.card === message.action.card) wire.toClient({ ...cursor, holding: undefined });
      }
      return message;
    },
  };
};

/** A card the Spine refused comes back like this, whatever it was. */
const putsARefusedCardBack = (like: object): Evil => () => ({
  outgoing: (message) => (message.type === "happened" && message.action.kind === "return failed" ? { ...message, action: { ...message.action, card: { ...message.action.card, ...like } } } : message),
});

const putsRefusedCardsOnOneSpot: Evil = () => {
  const first = new Map<string, unknown>();
  return {
    outgoing(message) {
      if (message.type !== "happened" || message.action.kind !== "return failed") return message;
      const { card } = message.action;
      if (!first.has(card.owner)) first.set(card.owner, card.at);
      return { ...message, action: { ...message.action, card: { ...card, at: first.get(card.owner) } } };
    },
  };
};

/**
 * After this action, tells the tabs the card is something other than what it is. A card that comes back lies on top, so
 * it says so only of a card that's there already: the one thing wrong is the card. A welcome says the same, or it would
 * put the card right, and that's a flicker.
 */
const misremembersACardAfter = (kind: string, wrong: (card: Card, before: Card) => Card): Evil => () => {
  /** The table as the tabs have been told. */
  let told: Table | undefined;
  let last: Message | undefined;
  return {
    outgoing(message) {
      if (message.type === "welcome") {
        const cards = message.table.cards.map((card: Card) => {
          const as = told?.cards.get(card.instanceId);
          return as?.arrival === card.arrival ? { ...card, face: as.face, faceDown: as.faceDown, tapped: as.tapped } : card;
        });
        const table = { ...message.table, cards };
        told = fromWire(table);
        return { ...message, table };
      }
      if (message.type !== "happened" || !told) return message;
      if (message.seq === last?.seq) return last!;
      const after = apply(told, message.action);
      const card = message.action.kind === kind && after.cards.get(message.action.card);
      const onTop = card && [...after.cards.keys()].at(-1) === card.instanceId;
      const as = onTop ? wrong(card, told.cards.get(card.instanceId)!) : undefined;
      last = as && !isDeepStrictEqual(as, card) ? { ...message, action: { kind: "return failed", card: as } } : message;
      told = apply(told, last.action);
      return last;
    },
  };
};
const forgetsTheSideUnderneath = misremembersACardAfter("turn card over", (card) => (card.faceDown ? { ...card, face: "front" } : card));
const leavesATappedCardSidewaysWhenItsDiscarded = misremembersACardAfter("move card", (card, before) => (["graveyard", "exile"].includes(card.zone?.kind ?? "") ? { ...card, tapped: before.tapped } : card));

describe("the harness catches a shared tabletop that", () => {
  it.each<[string, Evil, RegExp]>([
    ["drops actions silently", dropsActionsSilently, /O2|O1/],
    ["ignores which arrival of a card an action names", ignoresTheArrival, /O2|O1/],
    ["keeps its own actions quiet", keepsItsOwnActionsQuiet, /O1/],
    ["greets with a stale table", greetsWithAStaleTable, /O1/],
    ["keeps presence of the gone", keepsPresenceOfTheGone, /presence/],
    ["flickers at a move", flickers("move card"), /flicker/],
    ["flickers at a tap", flickers("tap card"), /flicker/],
    ["takes a tap for a toggle", togglesTaps, /O2/],
    ["taps a card instead of bringing it to the front", tapsACardInsteadOfRaisingIt, /O2/],
    ["keeps a tap from the others", keepsTapsFromTheOthers, /O1/],
    ["brings a card to the front only for whoever clicked it", raisesACardForWhoeverClicked, /which card lies on top/],
    ["tells the Spine an untap is a tap", tellsTheSpineAnUntapIsATap, /The Spine hears/],
    ["empties a hand when its card is tapped", emptiesAHandAt("tap card"), /who holds what|put a held card back/],
    ["empties a hand when its card is transformed", emptiesAHandAt("transform card"), /who holds what|put a held card back/],
    ["empties a hand when its card is turned over", emptiesAHandAt("turn card over"), /who holds what|put a held card back/],
    ["puts back untapped a card the Spine refused to return", putsARefusedCardBack({ tapped: false }), /O1/],
    ["puts it back front up", putsARefusedCardBack({ face: "front" }), /O1/],
    ["puts it back face up", putsARefusedCardBack({ faceDown: false }), /O1/],
    ["puts every card the Spine refuses on one spot", putsRefusedCardsOnOneSpot, /differs from the server on card/],
    ["leaves a tapped card sideways in a graveyard or exile", leavesATappedCardSidewaysWhenItsDiscarded, /differs from the server on card/],
    ["takes a transform for a toggle", togglesTransforms, /O2/],
    ["takes a turn for a toggle", togglesTurns, /O2/],
    ["forgets the side under a card turned face down", forgetsTheSideUnderneath, /differs from the server on card/],
    ["transforms a card that's face down", transformsAFaceDownCard, /differs from the server on card/],
    ["keeps a transform from the others", keepsTransformsFromTheOthers, /O1/],
    ["keeps a card turned over from the others", keepsTurnsFromTheOthers, /O1/],
    ["flickers at a transform", flickers("transform card"), /flicker/],
    ["flickers when a card is turned over", flickers("turn card over"), /flicker/],
    ["tells the Spine the wrong side is up", tellsTheSpineTheFrontIsUp, /The Spine hears/],
    ["tells the Spine a card turned face down was turned face up", tellsTheSpineItWasTurnedFaceUp, /The Spine hears/],
    ["puts a held card back before its drop", putsTheCardBackBeforeItsDrop, /flicker/],
    ["never lets go of a held card", neverLetsGo, /who holds what|O2/],
    ["hides what players hold", hidesWhatPlayersHold, /who holds what/],
    ["lets anyone act on a held card", letsAnyoneActOnAHeldCard, /O2/],
    ["gives a card to the last hand that wants it", givesACardToTheLastHand, /who holds what|O2|put a held card back/],
    ["takes a drop from a hand that's gone", takesADropFromAHandThatsGone, /O2/],
    ["empties the hand of a tab that dials again before anyone noticed it was gone", emptiesTheHandOfATabThatDialsAgain, /O2/],
    ["leaves a card in the hand of a player who's gone", leavesACardInTheHandOfTheGone, /presence|who holds what/],
    ["takes a returned card away before the Spine has heard", takesAReturnedCardAwayAtOnce, /differs from the server on card/],
    ["leaves a returned card spinning once the Spine has heard", keepsQuietAbout((a) => a.kind === "return heard"), /differs from the server on card/],
    ["takes silence from the Spine for a yes", takesSilenceForAYes, /O2|The Spine hears/],
    ["never says the Spine is behind", keepsQuietAbout((a) => a.kind === "spine is behind" && a.behind), /whether the Spine is behind/],
    ["never says the Spine has caught up", keepsQuietAbout((a) => a.kind === "spine is behind" && !a.behind), /whether the Spine is behind/],
    ["forgets what it has done", forgetsWhatItHasDone, /quiesced|O1|O5/],
    ["never tells the Spine of anything but a return", neverTellsTheSpine, /The Spine hears/],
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

  it("doesn't show a joining tab the cards on their way into a library", async () => {
    const hidesThem: Evil = () => ({ outgoing: (m) => (m.type === "welcome" ? { ...m, table: { ...m.table, departing: [] } } : m) });
    expect(await checkJoin(hidesThem)).toEqual([expect.stringContaining("wrong about card s0c1"), expect.stringContaining("wrong about card s0c1")]);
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
