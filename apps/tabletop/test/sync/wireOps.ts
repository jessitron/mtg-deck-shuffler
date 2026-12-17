import type { Store } from "@tldraw/store";
import { b64Vecs, type TLRecord, type TLStoreProps } from "@tldraw/tlschema";
import { card } from "./cards";
import type { ServerWrite } from "./serverWrite";

export const PAGE_ID = "page:page";

/**
 * A small pool of records every actor writes to, so edits collide often. Kinds the app uses
 * (card, counter) sit beside kinds it doesn't (geo, draw, arrow, binding).
 */
export const SLOTS = ["card", "card", "counter", "geo", "draw", "arrow", "binding"] as const;
export type SlotKind = (typeof SLOTS)[number];

export const slotId = (slot: number) => {
  const kind = SLOTS[slot];
  if (kind === "card") return card(PAGE_ID, 0, `slot-${slot}`).id as string;
  return kind === "binding" ? `binding:slot-${slot}` : `shape:slot-${slot}`;
};

/** The entity of the table's domain view (`tableState.ts`) a slot's record shows up in. A binding shows up in its arrow. */
export const slotEntity = (slot: number) => {
  switch (SLOTS[slot]) {
    case "card":
      return `card slot-${slot}`;
    case "counter":
      return `counter ${slotId(slot)}`;
    case "binding":
      return `shape ${slotId(ARROW_SLOT)}`;
    default:
      return `shape ${slotId(slot)}`;
  }
};

const ARROW_SLOT = SLOTS.indexOf("arrow");
const CARD_SLOT = SLOTS.indexOf("card");

function shape(id: string, type: string, x: number, props: object): TLRecord {
  return { id, typeName: "shape", type, x, y: 100, rotation: 0, index: "a1", parentId: PAGE_ID, isLocked: false, opacity: 1, props, meta: {} } as TLRecord;
}

const style = { color: "black", size: "m" };
/** A pen stroke with one point per character, encoded as tldraw encodes it, so an Editor can draw it. */
const stroke = (text: string) => b64Vecs.encodePoints([...`.${text}`].map((_, i) => ({ x: i * 10, y: i * 5 })));
const richText = (text: string) => ({ type: "doc", content: text ? [{ type: "paragraph", content: [{ type: "text", text }] }] : [] });

/** A fresh record for a slot. `variant` varies its position, so two puts of one slot differ. */
export function recordFor(slot: number, variant: number): TLRecord {
  const id = slotId(slot);
  const x = variant * 10;
  switch (SLOTS[slot]) {
    case "card":
      return { ...card(PAGE_ID, x, `slot-${slot}`) } as TLRecord;
    case "counter":
      return shape(id, "mtg-counter", x, { w: 40, h: 40, text: String(variant) });
    case "geo":
      return shape(id, "geo", x, {
        ...style, geo: "rectangle", dash: "draw", url: "", w: 100, h: 100, growY: 0, scale: 1, flipX: false, flipY: false,
        labelColor: "black", fill: "none", font: "draw", align: "middle", verticalAlign: "middle", richText: richText(""),
      });
    case "draw":
      return shape(id, "draw", x, {
        ...style, fill: "none", dash: "draw", segments: [{ type: "free", path: stroke("") }], isComplete: false, isClosed: false, isPen: false, scale: 1, scaleX: 1, scaleY: 1,
      });
    case "arrow":
      return shape(id, "arrow", x, {
        ...style, kind: "arc", labelColor: "black", fill: "none", dash: "draw", arrowheadStart: "none", arrowheadEnd: "arrow", font: "draw",
        start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: 0, richText: richText(""), labelPosition: 0.5, scale: 1, elbowMidPoint: 0.5,
      });
    case "binding":
      return {
        id, typeName: "binding", type: "arrow", fromId: slotId(ARROW_SLOT), toId: slotId(CARD_SLOT), meta: {},
        props: { terminal: "end", normalizedAnchor: { x: 0.5, y: variant % 2 ? 0 : 1 }, isExact: false, isPrecise: false, snap: "none" },
      } as TLRecord;
  }
}

/** Grows a record's text-like field, the edit that makes tldraw send `append` ops. */
function grow(record: any, text: string, append: boolean): TLRecord {
  const p = record.props;
  if (record.typeName === "binding") return { ...record, props: { ...p, isExact: !p.isExact } };
  switch (record.type) {
    case "mtg-card":
      return { ...record, props: { ...p, cardName: append ? p.cardName + text : text } };
    case "mtg-counter":
      return { ...record, props: { ...p, text: append ? p.text + text : text } };
    case "draw":
      return { ...record, props: { ...p, segments: append ? [...p.segments, { type: "straight", path: stroke(text) }] : [{ type: "free", path: stroke(text) }] } };
    case "geo":
    case "arrow":
      return { ...record, props: { ...p, richText: richText(text) } };
    default:
      throw new Error(`no text to grow on ${record.type}`);
  }
}

/** One write a client makes to its own store. Edits naming a slot that isn't there do nothing. */
export type ClientEdit =
  | { op: "put"; slot: number; variant: number }
  | { op: "move"; slot: number; x: number; y: number }
  | { op: "type"; slot: number; text: string; append: boolean }
  | { op: "remove"; slot: number }
  /** Many records in one push. */
  | { op: "putMany"; count: number }
  /** One record bigger than the browser's chunk size. */
  | { op: "putHuge"; chars: number };

const MANY_PREFIX = "shape:many-";

export function applyClientEdit(store: Store<TLRecord, TLStoreProps>, edit: ClientEdit) {
  switch (edit.op) {
    case "put":
      store.put([recordFor(edit.slot, edit.variant)]);
      return;
    case "move": {
      const id = slotId(edit.slot) as TLRecord["id"];
      const r = store.get(id);
      if (r && r.typeName === "shape") store.put([{ ...r, x: edit.x, y: edit.y }]);
      return;
    }
    case "type": {
      const r = store.get(slotId(edit.slot) as TLRecord["id"]);
      if (r) store.put([grow(r, edit.text, edit.append)]);
      return;
    }
    case "remove":
      store.remove([slotId(edit.slot) as TLRecord["id"]]);
      return;
    case "putMany":
      store.put(Array.from({ length: edit.count }, (_, i) => ({ ...recordFor(SLOTS.indexOf("counter"), i), id: `${MANY_PREFIX}${i}` }) as TLRecord));
      return;
    case "putHuge": {
      const c = recordFor(CARD_SLOT, 1) as any;
      store.put([{ ...c, props: { ...c.props, cardName: "x".repeat(edit.chars) } }]);
      return;
    }
  }
}

/** A server write as the generator describes it, compiled to `ServerWrite` data. */
export type ServerEdit =
  | { op: "put"; slot: number; variant: number }
  | { op: "patch"; slot: number; x: number; y: number }
  | { op: "remove"; slot: number };

export function compileServerEdit(edit: ServerEdit): ServerWrite {
  switch (edit.op) {
    case "put":
      return { kind: "put", record: recordFor(edit.slot, edit.variant) };
    case "patch":
      return SLOTS[edit.slot] === "binding"
        ? { kind: "patch", id: slotId(edit.slot), changes: { meta: { x: edit.x } } }
        : { kind: "patch", id: slotId(edit.slot), changes: { x: edit.x, y: edit.y } };
    case "remove":
      return { kind: "remove", id: slotId(edit.slot) };
  }
}
