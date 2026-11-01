import { Editor, TLShapePartial } from "tldraw";
import { MtgCardShape } from "../../shared/mtgCardShape";

/**
 * The stock click resolves with a 3/zoom margin, about 13 page units at table zoom, which is wider
 * than a pile's 6-unit strips. Zero margin finds the card actually drawn under the pointer.
 */
export function cardDrawnAtPointer(editor: Editor, clicked: MtgCardShape): MtgCardShape {
  const hit = editor.getShapeAtPoint(editor.inputs.currentPagePoint, {
    hitInside: true,
    renderingOnly: true,
    filter: (shape) => shape.type === "mtg-card",
  });
  return (hit as MtgCardShape | undefined) ?? clicked;
}

/** Always returns a partial: an `onClick` that returns nothing collapses a marquee to the clicked card. */
export function bringToFrontPartial(editor: Editor, card: MtgCardShape): TLShapePartial<MtgCardShape> {
  const partial = { id: card.id, type: card.type };
  const alreadyInFront = editor.getSortedChildIdsForParent(card.parentId).at(-1) === card.id;
  return alreadyInFront ? partial : { ...partial, index: editor.getHighestIndexForParent(card.parentId) };
}
