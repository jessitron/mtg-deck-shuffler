import { createShapeId, type TLRecord } from "@tldraw/tlschema";
import { getIndexAbove, getIndexBelow, ZERO_INDEX_KEY, type IndexKey } from "@tldraw/utils";
import {
  CARD_H,
  CARD_W,
  commandZoneBounds,
  commandZoneCardPosition,
  graveyardBounds,
  libraryBounds,
  LIFE_COUNTER_H,
  LIFE_COUNTER_W,
  lifeCounterPosition,
  playmatBounds,
  stackBounds,
  stackCardPosition,
} from "../../src/server/cardLayout";
import { mtgCardShape, zoneShape, type Zone } from "../../src/server/tableFurniture";
import { cardShapeId, commanderGhostShapeId } from "../../src/shared/mtgCardShape";
import type { ServerWrite } from "./serverWrite";
import { PAGE_ID } from "./wireOps";

/**
 * The table a game is played on, as the server lays it out: the Stack, and per seat a playmat,
 * library, graveyard and life counter, built with the app's own layout and shape builders.
 * Indexes are counted per run, not per process, so a seed replays exactly.
 */

export const seatId = (seatIndex: number) => `seat-${seatIndex}`;
export const zoneId = (zone: Zone, seatIndex: number) => createShapeId(`zone-${zone}-${seatIndex}`);
export const lifeCounterId = (seatIndex: number) => createShapeId(`life-counter-${seatIndex}`);
export const STACK_ID = createShapeId("zone-stack");

/** The card a seat's nth card.played puts on the table. */
export const instanceId = (seatIndex: number, n: number) => `s${seatIndex}c${n}`;
export const playedCardId = (seatIndex: number, n: number) => cardShapeId(instanceId(seatIndex, n));

/** A UUID, as the contracts ask of a card definition. */
const definitionId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function furnitureIndexes(): () => IndexKey {
  let lowest: IndexKey | null = null;
  return () => (lowest = getIndexBelow(lowest));
}

/** The server writes that set the table for `seats` players, as seat.joined does. */
export function setTheTable(seats: number): ServerWrite[] {
  const below = furnitureIndexes();
  const s = stackBounds();
  const records: TLRecord[] = [
    zoneShape({ id: STACK_ID, pageId: PAGE_ID, ...s, label: "The Stack", index: below(), zone: "stack", seatId: null }),
  ];
  for (let i = 0; i < seats; i++) {
    const zone = (z: Zone, b: { x: number; y: number; w: number; h: number }, label: string) =>
      zoneShape({ id: zoneId(z, i), pageId: PAGE_ID, ...b, label, index: below(), zone: z, seatId: seatId(i) });
    records.push(zone("playmat", playmatBounds(i), ""), zone("library", libraryBounds(i), "Library"), zone("graveyard", graveyardBounds(i), "Graveyard"));
    records.push({
      id: lifeCounterId(i),
      typeName: "shape",
      type: "mtg-life-counter",
      ...lifeCounterPosition(i),
      rotation: 0,
      index: below(),
      parentId: PAGE_ID,
      isLocked: true,
      opacity: 1,
      props: { w: LIFE_COUNTER_W, h: LIFE_COUNTER_H, value: 40, label: null, sleeveColor: null, lifeCounterId: null },
      meta: {},
    } as TLRecord);
  }
  return records.map((record) => ({ kind: "put", record }));
}

const onTheStack = (r: any, owner: string) => {
  const s = stackBounds();
  return r.typeName === "shape" && r.type === "mtg-card" && r.props.owner === owner && r.x >= s.x && r.x <= s.x + s.w && r.y >= s.y && r.y <= s.y + s.h;
};

/**
 * card.played, as `applyCardArrival` lands it: a new card on the Stack at the edge nearest its
 * owner, stepped along by how many of their cards already sit there, above everything.
 */
export function cardPlayed(records: TLRecord[], seatIndex: number, n: number): ServerWrite {
  const owner = seatId(seatIndex);
  const top = records.filter((r) => r.typeName === "shape").reduce<IndexKey>((max, r: any) => (r.index > max ? r.index : max), ZERO_INDEX_KEY);
  const position = stackCardPosition(seatIndex, records.filter((r) => onTheStack(r, owner)).length);
  return {
    kind: "put",
    record: mtgCardShape({
      id: playedCardId(seatIndex, n),
      pageId: PAGE_ID,
      ...position,
      w: CARD_W,
      h: CARD_H,
      index: getIndexAbove(top),
      instanceId: instanceId(seatIndex, n),
      cardDefinitionId: definitionId(n),
      cardSource: "scryfall",
      cardName: `Card ${n}`,
      frontImageUrl: "https://example.test/front.jpg",
      backImageUrl: n % 3 === 0 ? "https://example.test/back.jpg" : null,
      face: "front",
      faceDown: false,
      sleeveColor: null,
      cardBackImageUrl: null,
      owner,
      isCommander: false,
      gameCardIndex: n,
    }),
  };
}

export const commanderInstanceId = (seatIndex: number) => `s${seatIndex}cmd`;
export const commanderId = (seatIndex: number) => cardShapeId(commanderInstanceId(seatIndex));

/**
 * Each seat's command zone, with its commander and the commander's ghost in it, as seat.joined
 * lays them: the zone below the other furniture, the ghost locked and faded, the commander on top.
 */
export function seatTheCommanders(records: TLRecord[], seats: number): ServerWrite[] {
  const shapes = records.filter((r): r is TLRecord & { index: IndexKey } => r.typeName === "shape");
  let lowest = shapes.reduce<IndexKey | null>((min, r) => (min === null || r.index < min ? r.index : min), null);
  let top = shapes.reduce<IndexKey>((max, r) => (r.index > max ? r.index : max), ZERO_INDEX_KEY);
  const out: TLRecord[] = [];
  for (let i = 0; i < seats; i++) {
    out.push(zoneShape({ id: createShapeId(`zone-command-${i}`), pageId: PAGE_ID, ...commandZoneBounds(i), label: "Command Zone", index: (lowest = getIndexBelow(lowest)), zone: "command", seatId: seatId(i) }));
    const instanceId = commanderInstanceId(i);
    const shared = {
      pageId: PAGE_ID,
      ...commandZoneCardPosition(i, 0, 1),
      w: CARD_W,
      h: CARD_H,
      cardDefinitionId: definitionId(100 + i),
      cardSource: "scryfall" as const,
      cardName: `Commander ${i}`,
      frontImageUrl: "https://example.test/front.jpg",
      backImageUrl: null,
      face: "front" as const,
      faceDown: false,
      sleeveColor: null,
      cardBackImageUrl: null,
      owner: seatId(i),
      isCommander: true,
    };
    out.push(mtgCardShape({ id: commanderGhostShapeId(instanceId), index: (top = getIndexAbove(top)), instanceId: `ghost:${instanceId}`, isLocked: true, opacity: 0.3, ...shared }));
    out.push(mtgCardShape({ id: commanderId(i), index: (top = getIndexAbove(top)), instanceId, ...shared }));
  }
  return out.map((record) => ({ kind: "put", record }));
}
