import { Editor, TLShape, TLShapePartial } from "tldraw";
import { MtgCardShape } from "../../shared/mtgCardShape";
import { tapPartial } from "./cardTap";
import { findOpenSpotsNearZoneEdge, Rect } from "./openSpotNearZoneEdge";
import { isDiscardZone, zoneAtCardCentre, ZoneHit } from "./zoneHitTest";
import { PASSENGER_TYPES } from "./cardPassengers";


const NON_BATTLEFIELD_ZONES = new Set(["graveyard", "exile", "library"]);

/** A card landing on top of this much of another card's area reads as "hidden behind it". */
const STACK_OVERLAP_THRESHOLD = 0.6;
/** How far right to nudge a card that lands directly on another, so both stay visible. */
const STACK_LANDING_NUDGE = 40;
const MAX_LANDING_ATTEMPTS = 10;

export function handleTranslateEnd(editor: Editor, current: MtgCardShape): TLShapePartial<MtgCardShape> | undefined {
  const zoneHit = zoneAtCardCentre(editor, current);
  const zone = zoneHit?.zone;
  const previousZone = (current.meta?.zone as string | undefined) ?? undefined;
  if (zone === previousZone) return undefined;
  const turnsUpright = current.props.tapped && isDiscardZone(zone);

  if (zoneHit) {

    if (NON_BATTLEFIELD_ZONES.has(zoneHit.zone)) {
      evictPassengers(editor, current, zoneHit, { turnsUpright });
    }
  }

  const resetFace = zoneHit?.zone === "library" && (current.props.face !== "front" || current.props.faceDown);
  const landingX = zoneHit?.zone === "stack" ? nudgeOffAnotherCard(editor, current) : undefined;

  return {
    id: current.id,
    type: current.type,
    ...(turnsUpright ? tapPartial(current, false) : {}),
    ...(landingX !== undefined ? { x: landingX } : {}),
    ...(resetFace ? { props: { ...current.props, face: "front" as const, faceDown: false } } : {}),
    meta: { ...current.meta, zone: zone ?? null },
  };
}

/** If the card just landed square on top of another one on the Stack, step it right until both show. */
function nudgeOffAnotherCard(editor: Editor, current: MtgCardShape): number | undefined {
  const bounds = editor.getShapePageBounds(current);
  if (!bounds) return undefined;

  let dx = 0;
  for (let attempt = 0; attempt < MAX_LANDING_ATTEMPTS; attempt++) {
    const candidate: Rect = { x: bounds.x + dx, y: bounds.y, w: bounds.w, h: bounds.h };
    const hidesAnotherCard = editor.getCurrentPageShapes().some((shape) => {
      if (shape.type !== "mtg-card" || shape.id === current.id) return false;
      const other = editor.getShapePageBounds(shape);
      return !!other && overlapFraction(candidate, other) >= STACK_OVERLAP_THRESHOLD;
    });
    if (!hidesAnotherCard) return attempt === 0 ? undefined : current.x + dx;
    dx += STACK_LANDING_NUDGE;
  }
  return current.x + dx;
}

function overlapFraction(a: Rect, b: Rect): number {
  const overlapW = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const overlapH = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (overlapW * overlapH) / (a.w * a.h);
}

/** The same box a quarter turn on, about its middle. */
const quarterTurned = ({ x, y, w, h }: Rect): Rect => ({ x: x + (w - h) / 2, y: y + (h - w) / 2, w: h, h: w });

export function evictPassengers(editor: Editor, card: MtgCardShape, zoneHit: ZoneHit, { turnsUpright = false } = {}): void {
  const passengers = editor
    .getSortedChildIdsForParent(card.id)
    .map((id) => editor.getShape(id))
    .filter((s): s is TLShape => !!s && PASSENGER_TYPES.has(s.type));
  if (passengers.length === 0) return;

  const zoneBounds = editor.getShapePageBounds(zoneHit.id);
  const cardBounds = editor.getShapePageBounds(card);
  if (!zoneBounds || !cardBounds) return;

  const passengerIds = new Set(passengers.map((p) => p.id));
  const occupied: Rect[] = [];
  for (const shape of editor.getCurrentPageShapes()) {
    if (shape.type !== "mtg-card" && !PASSENGER_TYPES.has(shape.type)) continue;
    if (passengerIds.has(shape.id)) continue;
    const bounds = editor.getShapePageBounds(shape);
    if (!bounds) continue;
    const { x, y, w, h } = bounds;
    occupied.push(shape.id === card.id && turnsUpright ? quarterTurned({ x, y, w, h }) : { x, y, w, h });
  }

  const spotSize = editor.getShapeGeometry(passengers[0]).bounds.w;
  const spots = findOpenSpotsNearZoneEdge({
    zone: { x: zoneBounds.x, y: zoneBounds.y, w: zoneBounds.w, h: zoneBounds.h },
    entry: { x: cardBounds.center.x, y: cardBounds.center.y },
    spotSize,
    occupied,
    count: passengers.length,
  });

  editor.reparentShapes(
    passengers.map((p) => p.id),
    editor.getCurrentPageId(),
  );
  editor.animateShapes(
    passengers.map((p, i) => ({ id: p.id, type: p.type, x: spots[i].x, y: spots[i].y, rotation: 0 })),
    { animation: { duration: 200 } },
  );
}
