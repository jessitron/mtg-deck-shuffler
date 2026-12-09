import { ZERO_INDEX_KEY, getIndexAbove } from "@tldraw/utils";
import { mtgCardShape } from "../../src/server/tableFurniture";
import { cardShapeId } from "../../src/shared/mtgCardShape";

export const card = (pageId: string, x: number, instanceId = "instance-1") =>
  mtgCardShape({
    id: cardShapeId(instanceId),
    pageId,
    x,
    y: 200,
    w: 63,
    h: 88,
    index: getIndexAbove(ZERO_INDEX_KEY),
    instanceId,
    cardDefinitionId: "def-1",
    cardSource: "scryfall",
    cardName: "Lightning Bolt",
    frontImageUrl: "https://example.test/bolt.jpg",
    backImageUrl: null,
    face: "front",
    faceDown: false,
    sleeveColor: null,
    cardBackImageUrl: null,
    owner: "seat-0000001",
    isCommander: false,
  });
