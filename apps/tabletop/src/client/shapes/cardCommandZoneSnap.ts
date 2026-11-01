import { Editor, TLShapePartial } from "tldraw";
import { cardShapeId, commanderGhostShapeId, MtgCardShape } from "../../shared/mtgCardShape";
import { evictPassengers } from "./cardZoneEntry";
import { allDraggedCardsAreOwnersCommander, ZoneHit } from "./zoneHitTest";

/**
 * Lands a dropped commander on its ghost as a card out of play: upright, untapped, front face
 * up, nothing riding it. Same gate that lights the command zone. Pre-empts `handleTranslateEnd`:
 * a card's centre can sit over a neighbouring zone while the pointer is in this one, and that
 * zone's entry effects must not run.
 */
export function commanderSnapPartial(
  editor: Editor,
  current: MtgCardShape,
  pointerHit: ZoneHit | undefined,
): TLShapePartial<MtgCardShape> | undefined {
  if (pointerHit?.zone !== "command") return undefined;
  if (!allDraggedCardsAreOwnersCommander(editor, pointerHit.seatId)) return undefined;

  const { instanceId } = current.props;
  if (current.id !== cardShapeId(instanceId)) return undefined;

  const ghost = editor.getShape<MtgCardShape>(commanderGhostShapeId(instanceId));
  if (!ghost) return undefined;

  evictPassengers(editor, current, pointerHit);

  const { x, y } = editor.getPointInParentSpace(current, ghost);
  return {
    id: current.id,
    type: current.type,
    x,
    y,
    rotation: 0,
    props: { w: ghost.props.w, h: ghost.props.h, tapped: false, face: "front", faceDown: false },
    meta: { ...current.meta, zone: "command" },
  };
}
