import { describe, expect, it } from "vitest";
import type { TLRecord } from "@tldraw/tlschema";
import { zoneShape } from "../../src/server/tableFurniture";
import { card } from "./cards";
import { differingEntities, entitiesOf, entityKeysOf, projectRecords } from "./tableState";
import { PAGE_ID, recordFor, SLOTS, slotEntity } from "./wireOps";

const graveyard = zoneShape({ id: "shape:zone-graveyard-0" as never, pageId: PAGE_ID, x: 0, y: 0, w: 300, h: 300, label: "Graveyard", index: "a0" as never, zone: "graveyard", seatId: "seat-0" });
const stack = zoneShape({ id: "shape:zone-stack" as never, pageId: PAGE_ID, x: 1000, y: 0, w: 300, h: 300, label: "The Stack", index: "a0" as never, zone: "stack", seatId: null });

const bolt = (x: number, changes: Record<string, unknown> = {}) => {
  const c = card(PAGE_ID, x, "bolt") as any;
  return { ...c, props: { ...c.props, ...changes } } as TLRecord;
};

const passenger = (id: string, type: string, props: object): TLRecord =>
  ({ id, typeName: "shape", type, x: 5, y: 5, rotation: 0, index: "a2", parentId: card(PAGE_ID, 0, "bolt").id, isLocked: false, opacity: 1, props, meta: {} }) as TLRecord;

const richText = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("a table projected to its domain view", () => {
  it("shows a card by its instance, with where it sits, which zone holds it, tapped, and which face is up", () => {
    const state = projectRecords([graveyard, stack, bolt(10, { tapped: true, face: "back" })]);
    expect(state.cards).toEqual({
      bolt: { owner: "seat-0000001", definition: "def-1", x: 10, y: 200, zone: "graveyard of seat-0", tapped: true, face: "back", faceDown: false, counters: [], notes: [] },
    });
    expect(state.zones).toEqual({ "graveyard of seat-0": { x: 0, y: 0, w: 300, h: 300 }, stack: { x: 1000, y: 0, w: 300, h: 300 } });
  });

  it("shows a face-down card as face down, and which printed side it has up underneath", () => {
    expect(projectRecords([bolt(0, { faceDown: true, face: "back" })]).cards.bolt).toMatchObject({ face: "back", faceDown: true });
    expect(projectRecords([bolt(0, { faceDown: true })]).cards.bolt).toMatchObject({ face: "front", faceDown: true });
  });

  it("tells two face-down cards apart by the side under each", () => {
    const [front, back] = (["front", "back"] as const).map((face) => projectRecords([bolt(0, { faceDown: true, face })]));
    expect(differingEntities(front, back)).toEqual(["card bolt"]);
  });

  it("puts a card on bare table in no zone", () => {
    expect(projectRecords([graveyard, bolt(600)]).cards.bolt.zone).toBeNull();
  });

  it("shows counters and notes riding on a card as the card's", () => {
    const state = projectRecords([bolt(0), passenger("shape:c1", "mtg-counter", { w: 40, h: 40, text: "+1/+1" }), passenger("shape:n1", "note", { richText: richText("summoning sick") })]);
    expect(state.cards.bolt.counters).toEqual(["+1/+1"]);
    expect(state.cards.bolt.notes).toEqual(["summoning sick"]);
    expect(state.counters).toEqual({});
    expect(state.shapes).toEqual({});
  });

  it("shows a counter on bare table by itself, with its text and where it sits", () => {
    expect(projectRecords([recordFor(SLOTS.indexOf("counter"), 3)]).counters).toEqual({ "shape:slot-2": { x: 30, y: 100, text: "3" } });
  });

  it("shows freeform shapes as opaque shapes with a position, a size where they have one, a rotation, and an arrow with what it points at", () => {
    const records = [0, 3, 4, 5, 6].map((slot) => recordFor(slot, 1));
    const state = projectRecords(records);
    expect(state.shapes).toEqual({
      "shape:slot-3": { kind: "geo", x: 10, y: 100, w: 100, h: 100, rotation: 0, attachedTo: [] },
      "shape:slot-4": { kind: "draw", x: 10, y: 100, w: null, h: null, rotation: 0, attachedTo: [] },
      "shape:slot-5": { kind: "arrow", x: 10, y: 100, w: null, h: null, rotation: 0, attachedTo: ["card slot-0"] },
    });
  });

  it("shows a pasted image's size and rotation, so a resize or a turn shows", () => {
    const image = { ...recordFor(3, 0), id: "shape:pic", type: "image", rotation: Math.PI / 2, props: { w: 300, h: 200, assetId: null, playing: true, url: "", crop: null, flipX: false, flipY: false, altText: "" } } as TLRecord;
    expect(projectRecords([image]).shapes["shape:pic"]).toEqual({ kind: "image", x: 0, y: 100, w: 300, h: 200, rotation: Math.PI / 2, attachedTo: [] });
  });

  it("leaves out what isn't on the table: the document, pages, cameras, presence", () => {
    const records = [
      { id: "document:document", typeName: "document", gridSize: 10, name: "", meta: {} },
      { id: "page:page", typeName: "page", name: "Page 1", index: "a1", meta: {} },
      { id: "instance_presence:ann", typeName: "instance_presence", userName: "ann" },
    ] as unknown as TLRecord[];
    expect(projectRecords(records)).toEqual({ cards: {}, zones: {}, counters: {}, lifeCounters: {}, shapes: {} });
  });

  it("names what differs between two views by entity", () => {
    const a = projectRecords([graveyard, bolt(10), recordFor(3, 0)]);
    const b = projectRecords([graveyard, bolt(20), recordFor(4, 0)]);
    expect(differingEntities(a, b)).toEqual(["card bolt", "shape shape:slot-3", "shape shape:slot-4"]);
    expect(differingEntities(a, a)).toEqual([]);
    expect([...entitiesOf(a).keys()]).toEqual(["card bolt", "zone graveyard of seat-0", "shape shape:slot-3"]);
  });

  it("finds the entities records belong to: a passenger belongs to its card, a binding to its arrow", () => {
    const records = [bolt(0), passenger("shape:c1", "mtg-counter", { w: 40, h: 40, text: "1" }), recordFor(5, 0), recordFor(6, 0)];
    expect(entityKeysOf(records, ["shape:c1", "binding:slot-6", card(PAGE_ID, 0, "bolt").id])).toEqual(["card bolt", "shape shape:slot-5"]);
    expect(slotEntity(0)).toBe("card slot-0");
    expect(slotEntity(3)).toBe("shape shape:slot-3");
    expect(slotEntity(2)).toBe("counter shape:slot-2");
  });
});
