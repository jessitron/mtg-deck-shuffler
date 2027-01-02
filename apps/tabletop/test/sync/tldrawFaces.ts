import { AssetRecordType, createShapeId, type TLAssetId, type TLRecord, type TLShapeId } from "@tldraw/tlschema";
import { getIndexAbove, ZERO_INDEX_KEY, type IndexKey } from "@tldraw/utils";
import { Vec, type VecLike } from "tldraw";
import { tapPartial } from "../../src/client/shapes/cardTap";
import { cardShapeId, type MtgCardShape } from "../../src/shared/mtgCardShape";
import type { EditorClient } from "./editorClient";
import type { HeadlessClient } from "./headlessClient";
import { clickCard, dragAlong, letGo, pickUp, pointAt, tapFromTheMenu, transform, turnOver, visiblePoint } from "./playerActions";
import type { SimulatedTable } from "./simulatedTable";
import { FRAME_MS } from "./simulatedTime";
import type { PlayerAction, PlayerOutcome, ServerAction, ServerOutcome, TableFaces } from "./tableFaces";
import { cardPlayed, playedCardId } from "./tableSetting";
import { projectRecords } from "./tableState";
import { PAGE_ID } from "./wireOps";

/**
 * tldraw's adapter for the harness's faces. A player at an Editor acts through pointer events
 * (and, where the app's handler lives in a React component, that handler's body); a headless
 * player writes their store as their tab would. The server face writes through `SyncTable`.
 */
export function tldrawFaces(t: SimulatedTable): TableFaces {
  return {
    player: {
      act(player, action) {
        if (action.kind === "move cursor") return moveCursor(t, player, action.at);
        const client = t.client(player);
        return client.kind === "editor" ? atTheEditor(client, action, () => t.advance(FRAME_MS)) : inTheStore(client, action);
      },
      table: (player) => projectRecords(t.client(player).documentRecords()),
    },
    server: {
      act: (action) => onTheServer(t, action),
      table: () => projectRecords(t.syncTable.records()),
    },
  };
}

export const imageShapeId = (image: string) => createShapeId(`image-${image}`);
const imageAssetId = (image: string) => AssetRecordType.createId(image) as TLAssetId;
const IMAGE = { w: 300, h: 200 };
const DISCARD_ZONES = /^(graveyard|exile) /;
const LIBRARY = /^library /;
const DISCARD_ZONE = /^(graveyard|exile) /;
/** Page units. */
const SHORT_DRAG = 40;
const OUT_OF_THE_ZONE = 200;

const sum = (path: VecLike[]) => path.reduce<VecLike>((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
const xy = (v: VecLike) => ({ x: v.x, y: v.y });

function imageAsset(image: string): TLRecord {
  return {
    id: imageAssetId(image),
    typeName: "asset",
    type: "image",
    props: { ...IMAGE, name: `${image}.jpg`, isAnimated: false, mimeType: "image/jpeg", src: `https://example.test/${image}.jpg` },
    meta: {},
  } as TLRecord;
}

function moveCursor(t: SimulatedTable, player: string, at: VecLike): PlayerOutcome {
  const client = t.client(player);
  if (client.kind === "editor" && !client.isLoaded()) return "not loaded";
  t.movePointer(player, at.x, at.y);
  return "done";
}

function atTheEditor(client: EditorClient, action: Exclude<PlayerAction, { kind: "move cursor" }>, nextFrame: () => void): PlayerOutcome {
  if (!client.isLoaded()) return "not loaded";
  const crash = client.crash();
  if (crash) return { crashed: crash instanceof Error ? crash.message : String(crash) };
  const editor = client.editor();
  if (editor.inputs.getIsPointing()) return "nothing to act on";
  // A pointer-down soon after the last click is tldraw's double-click: wait it out, as a player tapping twice does.
  for (let i = 0; i < 60 && (editor as unknown as { _clickManager: { clickState?: string } })._clickManager.clickState !== "idle"; i++) nextFrame();
  if (!client.isLoaded() || client.crash()) return "nothing to act on";
  editor.selectNone();
  const done = (acted: boolean): PlayerOutcome => (acted ? "done" : "nothing to act on");

  /** Pointer down where the shape shows, along the path, and up. */
  const drag = (id: TLShapeId, path: VecLike[]) => {
    const at = visiblePoint(editor, id);
    if (!at || !pickUp(client, id, at)) return false;
    dragAlong(client, path, nextFrame);
    return letGo(client);
  };
  /** Selects the image as a click would. Through `select`, not a click: a second click soon after is a double-click, and crops. */
  const selectImage = (image: string) => {
    const id = imageShapeId(image);
    if (!editor.getShape(id)) return false;
    editor.select(id);
    return true;
  };

  switch (action.kind) {
    case "move card":
      return done(drag(cardShapeId(action.card), action.path));
    case "move card to zone": {
      const id = cardShapeId(action.card);
      const zone = projectRecords(client.documentRecords()).zones[action.zone];
      const from = editor.getShapePageBounds(id)?.center;
      if (!zone || !from) return "nothing to act on";
      const target = { x: zone.x + zone.w / 2, y: zone.y + zone.h / 2 };
      const leg = (a: VecLike, b: VecLike) => Array.from({ length: 4 }, () => Vec.Div(Vec.Sub(b, a), 4));
      // A card already there goes out and back: a pointer that goes nowhere is a click, and taps the card.
      const outside = { x: from.x, y: zone.y - OUT_OF_THE_ZONE };
      const path = Vec.Dist(from, target) < SHORT_DRAG ? [...leg(from, outside), ...leg(outside, target)] : leg(from, target);
      const acted = drag(id, path);
      // The swallow asks the server on the tab's next timer: let it run before anything else happens to the tab.
      if (LIBRARY.test(action.zone)) nextFrame();
      return done(acted);
    }
    case "tap": {
      const id = cardShapeId(action.card);
      const at = editor.getShape(id) && visiblePoint(editor, id);
      if (!at) return "nothing to act on";
      // A click in a graveyard or exile brings the card to the front; the card menu taps it there.
      const zone = projectRecords(client.documentRecords()).cards[action.card]?.zone ?? "";
      return done(DISCARD_ZONES.test(zone) ? tapFromTheMenu(client, id, at) : clickCard(client, id, at));
    }
    case "transform":
      return done(transform(client, cardShapeId(action.card)));
    case "turn over":
      return done(turnOver(client, cardShapeId(action.card)));
    case "paste image": {
      const id = imageShapeId(action.image);
      if (editor.getShape(id)) return "nothing to act on";
      // What tldraw's paste handler writes for an image file. The handler reads the image's size from the file, which jsdom can't.
      editor.run(() => {
        editor.markHistoryStoppingPoint("paste");
        if (!editor.getAsset(imageAssetId(action.image))) editor.createAssets([imageAsset(action.image) as never]);
        editor.createShape({ id, type: "image", x: action.at.x - IMAGE.w / 2, y: action.at.y - IMAGE.h / 2, props: { assetId: imageAssetId(action.image), ...IMAGE } });
      });
      return "done";
    }
    case "move image":
      return done(drag(imageShapeId(action.image), action.path));
    case "resize image":
      if (!selectImage(action.image)) return "nothing to act on";
      client.input((d) => d.resizeSelection({ scaleX: action.scale, scaleY: action.scale }, "bottom_right"));
      return "done";
    case "rotate image":
      if (!selectImage(action.image)) return "nothing to act on";
      client.input((d) => d.rotateSelection((action.degrees * Math.PI) / 180));
      return "done";
    case "delete image":
      if (!selectImage(action.image)) return "nothing to act on";
      // The Delete key's action, which tldraw's React UI binds.
      editor.markHistoryStoppingPoint("delete");
      editor.deleteShapes(editor.getSelectedShapeIds());
      return "done";
  }
}

/**
 * A headless tab writes its store as the Editor would have. Offline, a write goes to the sync
 * client now: tldraw resurrects a removed card whose move waits out a connect reply
 * (tldrawSyncQuirks.test.ts).
 */
function inTheStore(client: HeadlessClient, action: Exclude<PlayerAction, { kind: "move cursor" }>): PlayerOutcome {
  if (!client.isLoaded()) return "not loaded";
  const { store } = client;
  const shape = (id: string) => store.get(id as never) as any;
  const put = (records: TLRecord[]): PlayerOutcome => {
    store.put(records);
    if (!client.sync.isConnectedToRoom) store._flushHistory();
    return "done";
  };
  const centre = (s: any) => Vec.Add(s, Vec.Rot({ x: s.props.w / 2, y: s.props.h / 2 }, s.rotation));
  const placeCentre = (s: any, c: VecLike, rotation: number) => ({ ...s, ...xy(Vec.Sub(c, Vec.Rot({ x: s.props.w / 2, y: s.props.h / 2 }, rotation))), rotation });
  const moveBy = (id: string, path: VecLike[]): PlayerOutcome => {
    const s = shape(id);
    return s ? put([{ ...s, ...xy(Vec.Add(s, sum(path))) }]) : "nothing to act on";
  };

  switch (action.kind) {
    case "move card":
      return moveBy(cardShapeId(action.card), action.path);
    case "move card to zone": {
      const s = shape(cardShapeId(action.card));
      const zone = projectRecords(client.documentRecords()).zones[action.zone];
      // A library swallows the card, and that is the Editor's code.
      if (!s || !zone || s.parentId !== PAGE_ID || LIBRARY.test(action.zone)) return "nothing to act on";
      const isEntering = projectRecords(client.documentRecords()).cards[action.card]?.zone !== action.zone;
      const landing = s.props.tapped && isEntering && DISCARD_ZONE.test(action.zone) ? { ...s, ...tapPartial(s, false) } : s;
      return put([placeCentre(landing, { x: zone.x + zone.w / 2, y: zone.y + zone.h / 2 }, landing.rotation)]);
    }
    case "tap": {
      const s = shape(cardShapeId(action.card)) as MtgCardShape | undefined;
      if (!s) return "nothing to act on";
      const p = tapPartial(s, !s.props.tapped);
      return put([{ ...s, ...p, props: { ...s.props, ...p.props } } as TLRecord]);
    }
    case "transform": {
      const s = shape(cardShapeId(action.card)) as MtgCardShape | undefined;
      if (!s || s.props.backImageUrl === null) return "nothing to act on";
      return put([{ ...s, props: { ...s.props, face: s.props.face === "front" ? "back" : "front" } } as TLRecord]);
    }
    case "turn over": {
      const s = shape(cardShapeId(action.card)) as MtgCardShape | undefined;
      return s ? put([{ ...s, props: { ...s.props, faceDown: !s.props.faceDown } } as TLRecord]) : "nothing to act on";
    }
    case "paste image": {
      const id = imageShapeId(action.image);
      if (shape(id)) return "nothing to act on";
      const top = store.allRecords().reduce<IndexKey>((max, r: any) => (r.typeName === "shape" && r.index > max ? r.index : max), ZERO_INDEX_KEY);
      const image = {
        id,
        typeName: "shape",
        type: "image",
        x: action.at.x - IMAGE.w / 2,
        y: action.at.y - IMAGE.h / 2,
        rotation: 0,
        index: getIndexAbove(top),
        parentId: PAGE_ID,
        isLocked: false,
        opacity: 1,
        props: { ...IMAGE, assetId: imageAssetId(action.image), playing: true, url: "", crop: null, flipX: false, flipY: false, altText: "" },
        meta: {},
      } as TLRecord;
      return put(shape(imageAssetId(action.image)) ? [image] : [imageAsset(action.image), image]);
    }
    case "move image":
      return moveBy(imageShapeId(action.image), action.path);
    case "resize image": {
      const s = shape(imageShapeId(action.image));
      return s ? put([{ ...s, props: { ...s.props, w: s.props.w * action.scale, h: s.props.h * action.scale } }]) : "nothing to act on";
    }
    case "rotate image": {
      const s = shape(imageShapeId(action.image));
      return s ? put([placeCentre(s, centre(s), s.rotation + (action.degrees * Math.PI) / 180)]) : "nothing to act on";
    }
    case "delete image": {
      const id = imageShapeId(action.image);
      if (!shape(id)) return "nothing to act on";
      store.remove([id as never]);
      if (!client.sync.isConnectedToRoom) store._flushHistory();
      return "done";
    }
  }
}

async function onTheServer(t: SimulatedTable, action: ServerAction): Promise<ServerOutcome> {
  const records = t.syncTable.records();
  switch (action.kind) {
    case "card arrives":
      if (records.some((r) => r.id === playedCardId(action.seat, action.n))) return "nothing to act on";
      return t.writeOnServer([cardPlayed(records, action.seat, action.n)]);
    case "card returns": {
      const id = cardShapeId(action.card);
      if (!records.some((r) => r.id === id)) return "nothing to act on";
      return t.writeOnServer([{ kind: "remove", id }]);
    }
  }
}
