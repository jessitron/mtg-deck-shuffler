import { Box, type Editor, type TLShapeId, type TLShapePartial, type VecLike } from "tldraw";
import { tapPartial } from "../../src/client/shapes/cardTap";
import type { MtgCardShape } from "../../src/shared/mtgCardShape";
import type { MtgLifeCounterShape } from "../../src/shared/mtgLifeCounterShape";
import type { EditorClient } from "./editorClient";

/**
 * What a player does at the table, done the way the browser does it: pointer and key events
 * through the Editor where the app reacts to them (drag, tap, select), and the app's own
 * handler bodies where they live inside React components (the card menu, the life buttons).
 * Each returns false when there was nothing to act on.
 */

const card = (editor: Editor, id: TLShapeId) => {
  const s = editor.getShape(id);
  return s?.type === "mtg-card" ? (s as MtgCardShape) : undefined;
};

const centerOnScreen = (editor: Editor, id: TLShapeId) => editor.pageToScreen(editor.getShapePageBounds(id)!.center);

/**
 * A page point where a pointer-down lands on this shape, as tldraw's select tool hit-tests it:
 * the centre if nothing lies on top there, else the first point of a grid over the shape that
 * shows it. Null when other shapes cover it.
 */
export function visiblePoint(editor: Editor, id: TLShapeId): VecLike | null {
  const bounds = editor.getShapePageBounds(id);
  if (!bounds) return null;
  const hits = (p: VecLike) =>
    editor.getShapeAtPoint(p, { hitInside: false, hitLocked: editor.options.selectLockedShapes, margin: editor.getHitTestMargin(), renderingOnly: true })?.id === id;
  if (hits(bounds.center)) return bounds.center;
  for (let i = 1; i < 6; i++)
    for (let j = 1; j < 6; j++) {
      const p = { x: bounds.minX + (bounds.w * i) / 6, y: bounds.minY + (bounds.h * j) / 6 };
      if (hits(p)) return p;
    }
  return null;
}

/** The pointer moves over the table: presence carries the cursor to the others. */
export function pointAt(client: EditorClient, page: VecLike) {
  const at = client.editor().pageToScreen(page);
  client.input((d) => d.pointerMove(at.x, at.y));
}

/** Pointer down on the shape, ready to drag: at its centre, or at a page point given. */
export function pickUp(client: EditorClient, id: TLShapeId, page?: VecLike): boolean {
  const editor = client.editor();
  if (!editor.getShape(id) || editor.inputs.getIsPointing()) return false;
  const at = page ? editor.pageToScreen(page) : centerOnScreen(editor, id);
  client.input((d) => d.pointerDown(at.x, at.y));
  return true;
}

/** The held pointer moves by each page offset in turn; tldraw writes the card's position on every move. */
export function dragAlong(client: EditorClient, path: VecLike[], betweenMoves: () => void): boolean {
  const editor = client.editor();
  if (!editor.inputs.getIsPointing()) return false;
  const zoom = editor.getZoomLevel();
  for (const step of path) {
    const at = editor.inputs.getCurrentScreenPoint();
    client.input((d) => d.pointerMove(at.x + step.x * zoom, at.y + step.y * zoom));
    betweenMoves();
  }
  return true;
}

/** A selection box drawn around the cards, a little wider than they are: it selects them, and whatever else it touches. */
export function selectAround(client: EditorClient, ids: TLShapeId[]): boolean {
  const editor = client.editor();
  if (ids.some((id) => !card(editor, id))) return false;
  const bounds = Box.Common(ids.map((id) => editor.getShapePageBounds(id)!)).expandBy(20);
  return selectArea(client, { x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY });
}

/** Pointer up. On a card, `onTranslateEnd` decides its zone. */
export function letGo(client: EditorClient): boolean {
  if (!client.editor().inputs.getIsPointing()) return false;
  client.input((d) => d.pointerUp());
  return true;
}

/** Drags the card's center to a page point, `steps` moves on the way. */
export function dragTo(client: EditorClient, id: TLShapeId, target: VecLike, steps: number, betweenMoves: () => void): boolean {
  const editor = client.editor();
  if (!pickUp(client, id)) return false;
  const from = editor.getShapePageBounds(id)!.center;
  const step = { x: (target.x - from.x) / steps, y: (target.y - from.y) / steps };
  dragAlong(client, Array.from({ length: steps }, () => step), betweenMoves);
  return letGo(client);
}

/** A click on the card, at its centre or a page point given: `MtgCardShapeUtil.onClick` taps or untaps it (or, in a discard pile, brings it to the front). */
export function clickCard(client: EditorClient, id: TLShapeId, page?: VecLike): boolean {
  const editor = client.editor();
  if (!card(editor, id) || editor.inputs.getIsPointing()) return false;
  const at = page ? editor.pageToScreen(page) : centerOnScreen(editor, id);
  client.input((d) => d.pointerDown(at.x, at.y));
  client.input((d) => d.pointerUp(at.x, at.y));
  return true;
}

/** Right-click selects the card, then the card menu's item runs: `CardContextMenu`'s `commit`. */
function fromTheCardMenu(client: EditorClient, id: TLShapeId, label: string, partials: (cards: MtgCardShape[]) => TLShapePartial<MtgCardShape>[], page?: VecLike): boolean {
  const editor = client.editor();
  if (!card(editor, id) || editor.inputs.getIsPointing()) return false;
  const at = page ? editor.pageToScreen(page) : centerOnScreen(editor, id);
  client.input((d) => d.rightClick(at.x, at.y));
  const cards = editor.getSelectedShapes().filter((s): s is MtgCardShape => s.type === "mtg-card");
  const p = partials(cards);
  if (p.length === 0) return false;
  editor.markHistoryStoppingPoint(label);
  editor.updateShapes(p);
  return true;
}

export const turnOver = (client: EditorClient, id: TLShapeId) =>
  fromTheCardMenu(client, id, "turn-face", (cards) => {
    const anyFaceUp = cards.some((c) => !c.props.faceDown);
    return cards.filter((c) => c.props.faceDown !== anyFaceUp).map((c) => ({ id: c.id, type: c.type, props: { ...c.props, faceDown: anyFaceUp } }));
  });

export const transform = (client: EditorClient, id: TLShapeId) =>
  fromTheCardMenu(client, id, "transform", (cards) =>
    cards
      .filter((c) => c.props.backImageUrl !== null)
      .map((c) => ({ id: c.id, type: c.type, props: { ...c.props, face: c.props.face === "front" ? ("back" as const) : ("front" as const) } }))
  );

export const tapFromTheMenu = (client: EditorClient, id: TLShapeId, page?: VecLike) =>
  fromTheCardMenu(
    client,
    id,
    "tap",
    (cards) => {
      const anyUntapped = cards.some((c) => !c.props.tapped);
      return cards.filter((c) => c.props.tapped !== anyUntapped).map((c) => tapPartial(c, anyUntapped));
    },
    page
  );

/** The life counter's +/- buttons: `MtgLifeCounterShapeUtil`'s `setValue`, for a life counter (it moves no other life). */
export function adjustLife(client: EditorClient, id: TLShapeId, delta: number): boolean {
  const editor = client.editor();
  const shape = editor.getShape<MtgLifeCounterShape>(id);
  if (!shape || delta === 0) return false;
  editor.run(
    () => {
      editor.markHistoryStoppingPoint("set counter value");
      editor.updateShape<MtgLifeCounterShape>({ id, type: shape.type, props: { ...shape.props, value: shape.props.value + delta } });
    },
    { ignoreShapeLock: true }
  );
  return true;
}

/** A marquee drag across the page rectangle: selects what it touches. Presence carries the selection. */
export function selectArea(client: EditorClient, from: VecLike, to: VecLike): boolean {
  const editor = client.editor();
  if (editor.inputs.getIsPointing()) return false;
  const a = editor.pageToScreen(from);
  const b = editor.pageToScreen(to);
  client.input((d) => d.pointerDown(a.x, a.y));
  client.input((d) => d.pointerMove((a.x + b.x) / 2, (a.y + b.y) / 2));
  client.input((d) => d.pointerMove(b.x, b.y));
  client.input((d) => d.pointerUp(b.x, b.y));
  return true;
}

/** Ctrl-Z and ctrl-shift-Z run these: tldraw's history, over the shared store. */
export function undo(client: EditorClient): boolean {
  const editor = client.editor();
  if (!editor.getCanUndo() || editor.inputs.getIsPointing()) return false;
  editor.undo();
  return true;
}

export function redo(client: EditorClient): boolean {
  const editor = client.editor();
  if (!editor.getCanRedo() || editor.inputs.getIsPointing()) return false;
  editor.redo();
  return true;
}
