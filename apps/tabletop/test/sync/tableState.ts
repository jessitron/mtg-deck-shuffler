import { isDeepStrictEqual } from "node:util";
import type { TLRecord } from "@tldraw/tlschema";

/**
 * The table as players see it, in the domain's terms: the harness's oracles read this, never
 * records. Each adapter projects what it holds to one. tldraw's projection is `projectRecords`.
 *
 * `src/shared/tableState.ts` is a different, smaller view: what the event log can tell (which
 * cards are present), for the diagnostic that holds the log up against the canvas.
 */
export interface TableState {
  /** By instance id. */
  cards: Record<string, CardOnTable>;
  /** By name: "stack", or "graveyard of seat-0". */
  zones: Record<string, ZoneOnTable>;
  /** Counters on bare table, by id. A counter on a card is the card's. */
  counters: Record<string, CounterOnTable>;
  lifeCounters: Record<string, LifeCounterOnTable>;
  /** Freeform shapes (arrows, scribbles, sticky notes, pictures), by id: opaque but for where they sit and how big and turned they are. */
  shapes: Record<string, FreeformShape>;
}

export interface CardOnTable {
  owner: string;
  definition: string;
  x: number;
  y: number;
  /** The zone under the card's centre, or null on bare table. */
  zone: string | null;
  tapped: boolean;
  /** Which printed side is up. A face-down card keeps it. */
  face: "front" | "back";
  faceDown: boolean;
  counters: string[];
  notes: string[];
}

export interface ZoneOnTable {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CounterOnTable {
  x: number;
  y: number;
  text: string;
}

export interface LifeCounterOnTable {
  label: string | null;
  value: number;
}

export interface FreeformShape {
  kind: string;
  x: number;
  y: number;
  /** Null for a shape with no box of its own: a scribble, an arrow. */
  w: number | null;
  h: number | null;
  rotation: number;
  /** Entities an arrow points at. */
  attachedTo: string[];
}

type Shape = TLRecord & { typeName: "shape"; type: string; x: number; y: number; rotation: number; index: string; parentId: string; props: any };
type Binding = TLRecord & { typeName: "binding"; fromId: string; toId: string };

const isShape = (r: TLRecord): r is Shape => r.typeName === "shape";
const isBinding = (r: TLRecord): r is Binding => r.typeName === "binding";

const PASSENGERS = new Set(["mtg-counter", "note"]);

function plainText(node: any): string {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  return Array.isArray(node.content) ? node.content.map(plainText).join(node.type === "doc" ? "\n" : "") : "";
}

const rotate = (x: number, y: number, r: number) => ({ x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r) });

/** Where each record of a table belongs, and how to place a shape on the page. */
class Table {
  readonly shapes = new Map<string, Shape>();
  readonly bindings: Binding[] = [];
  private cardKeys = new Map<string, string>();

  constructor(records: Iterable<TLRecord>) {
    for (const r of records) {
      if (isShape(r)) this.shapes.set(r.id, r);
      else if (isBinding(r)) this.bindings.push(r);
    }
    const taken = new Set<string>();
    for (const s of [...this.shapes.values()].filter((s) => s.type === "mtg-card").sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const instance = s.props.instanceId as string;
      const key = taken.has(instance) ? `${instance} ${s.id}` : instance;
      taken.add(instance);
      this.cardKeys.set(s.id, key);
    }
  }

  cardKey = (id: string) => this.cardKeys.get(id);

  /** The card a passenger rides on. */
  carrier(s: Shape): string | undefined {
    return PASSENGERS.has(s.type) ? this.cardKey(s.parentId) : undefined;
  }

  pagePoint(s: Shape, local = { x: 0, y: 0 }): { x: number; y: number } {
    const r = rotate(local.x, local.y, s.rotation);
    const p = { x: s.x + r.x, y: s.y + r.y };
    const parent = this.shapes.get(s.parentId);
    return parent ? this.pagePoint(parent, p) : p;
  }

  zoneName = (s: Shape) => (s.props.seatId ? `${s.props.zone} of ${s.props.seatId}` : String(s.props.zone));

  zoneAt(point: { x: number; y: number }): string | null {
    let winner: Shape | undefined;
    for (const z of this.shapes.values()) {
      if (z.type !== "mtg-zone") continue;
      const at = this.pagePoint(z);
      if (point.x < at.x || point.y < at.y || point.x > at.x + z.props.w || point.y > at.y + z.props.h) continue;
      if (!winner || z.index > winner.index) winner = z;
    }
    return winner ? this.zoneName(winner) : null;
  }

  /** The entity a record shows up in, or undefined when it has no place on the table. */
  entityOf(r: TLRecord): string | undefined {
    if (isBinding(r)) return this.shapes.has(r.fromId) ? this.entityOf(this.shapes.get(r.fromId)!) : undefined;
    if (!isShape(r)) return undefined;
    const card = this.cardKey(r.id) ?? this.carrier(r);
    if (card) return `card ${card}`;
    if (r.type === "mtg-zone") return `zone ${this.zoneName(r)}`;
    if (r.type === "mtg-counter") return `counter ${r.id}`;
    if (r.type === "mtg-life-counter") return `life counter ${r.id}`;
    if (r.type === "mtg-title") return undefined;
    return `shape ${r.id}`;
  }
}

/** tldraw's records, as a table. Records with no place on the table (pages, cameras, presence, deck titles) are left out. */
export function projectRecords(records: Iterable<TLRecord>): TableState {
  const table = new Table(records);
  const state: TableState = { cards: {}, zones: {}, counters: {}, lifeCounters: {}, shapes: {} };
  const passengers = (card: Shape, type: string) =>
    [...table.shapes.values()]
      .filter((s) => s.type === type && s.parentId === card.id)
      .map((s) => (type === "note" ? plainText(s.props.richText) : String(s.props.text)))
      .sort();

  for (const s of table.shapes.values()) {
    const at = table.pagePoint(s);
    if (s.type === "mtg-card") {
      const p = s.props;
      state.cards[table.cardKey(s.id)!] = {
        owner: p.owner,
        definition: p.cardDefinitionId,
        x: at.x,
        y: at.y,
        zone: table.zoneAt(table.pagePoint(s, { x: p.w / 2, y: p.h / 2 })),
        tapped: p.tapped,
        face: p.face,
        faceDown: p.faceDown,
        counters: passengers(s, "mtg-counter"),
        notes: passengers(s, "note"),
      };
    } else if (table.carrier(s) || s.type === "mtg-title") continue;
    else if (s.type === "mtg-zone") state.zones[table.zoneName(s)] = { x: at.x, y: at.y, w: s.props.w, h: s.props.h };
    else if (s.type === "mtg-counter") state.counters[s.id] = { x: at.x, y: at.y, text: s.props.text };
    else if (s.type === "mtg-life-counter") state.lifeCounters[s.id] = { label: s.props.label, value: s.props.value };
    else {
      const attachedTo = table.bindings
        .filter((b) => b.fromId === s.id && table.shapes.has(b.toId))
        .map((b) => table.entityOf(table.shapes.get(b.toId)!))
        .filter((e): e is string => !!e)
        .sort();
      const boxed = typeof s.props.w === "number" && typeof s.props.h === "number";
      state.shapes[s.id] = { kind: s.type, x: at.x, y: at.y, w: boxed ? s.props.w : null, h: boxed ? s.props.h : null, rotation: s.rotation, attachedTo };
    }
  }
  return state;
}

/** Every entity on the table, keyed "card bolt", "zone stack", "counter shape:x", "life counter shape:x", "shape shape:x". */
export function entitiesOf(state: TableState): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [k, v] of Object.entries(state.cards)) out.set(`card ${k}`, v);
  for (const [k, v] of Object.entries(state.zones)) out.set(`zone ${k}`, v);
  for (const [k, v] of Object.entries(state.counters)) out.set(`counter ${k}`, v);
  for (const [k, v] of Object.entries(state.lifeCounters)) out.set(`life counter ${k}`, v);
  for (const [k, v] of Object.entries(state.shapes)) out.set(`shape ${k}`, v);
  return out;
}

/** The entities two views of the table disagree on, sorted. */
export function differingEntities(a: TableState, b: TableState): string[] {
  const ea = entitiesOf(a);
  const eb = entitiesOf(b);
  return [...new Set([...ea.keys(), ...eb.keys()])].filter((k) => !isDeepStrictEqual(ea.get(k), eb.get(k))).sort();
}

/** The entities that records with these ids show up in, among `records`, sorted. */
export function entityKeysOf(records: Iterable<TLRecord>, ids: Iterable<string>): string[] {
  const all = [...records];
  const table = new Table(all);
  const wanted = new Set(ids);
  const keys = all.filter((r) => wanted.has(r.id)).map((r) => table.entityOf(r));
  return [...new Set(keys.filter((k): k is string => !!k))].sort();
}
