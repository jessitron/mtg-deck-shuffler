import { createShapeId, createShapePropsMigrationIds, createShapePropsMigrationSequence, RecordProps, TLShape, TLShapeId } from "@tldraw/tlschema";
import { T } from "@tldraw/validate";
import type { CardSource } from "./cardSource.js";

export interface MtgCardShapeProps {
  w: number;
  h: number;
  instanceId: string;
  cardDefinitionId: string;
  cardSource: CardSource;
  cardName: string;
  frontImageUrl: string;
  backImageUrl: string | null;
  face: "front" | "back";
  faceDown: boolean;
  tapped: boolean;
  sleeveColor: string | null;
  cardBackImageUrl: string | null;
  owner: string;
  /** Whether this card is one of its owner's commanders (table-layout ticket 18). */
  isCommander: boolean;
  /** The card's index in its owner's game state (card.played payload); null for cards that never carried one (e.g. a commander/ghost). Required to swallow a card back into the library — see ticket 12. */
  gameCardIndex: number | null;
}

declare module "@tldraw/tlschema" {
  interface TLGlobalShapePropsMap {
    "mtg-card": MtgCardShapeProps;
  }
}

export type MtgCardShape = TLShape<"mtg-card">;

export const cardShapeId = (instanceId: string): TLShapeId => createShapeId(`card-${instanceId}`);
export const commanderGhostShapeId = (instanceId: string): TLShapeId => createShapeId(`ghost-${instanceId}`);

export const mtgCardShapeProps: RecordProps<MtgCardShape> = {
  w: T.nonZeroNumber,
  h: T.nonZeroNumber,
  instanceId: T.string,
  cardDefinitionId: T.string,
  cardSource: T.literalEnum("scryfall", "archidekt-custom"),
  cardName: T.string,
  frontImageUrl: T.string,
  backImageUrl: T.string.nullable(),
  face: T.literalEnum("front", "back"),
  faceDown: T.boolean,
  tapped: T.boolean,
  sleeveColor: T.string.nullable(),
  cardBackImageUrl: T.string.nullable(),
  owner: T.string,
  isCommander: T.boolean,
  gameCardIndex: T.number.nullable(),
};

const mtgCardVersions = createShapePropsMigrationIds("mtg-card", { RenameScryfallId: 1, AddCardSource: 2 });

export const mtgCardShapeMigrations = createShapePropsMigrationSequence({
  sequence: [
    {
      id: mtgCardVersions.RenameScryfallId,
      up(props) {
        props.cardDefinitionId = props.scryfallId;
        delete props.scryfallId;
      },
      down(props) {
        props.scryfallId = props.cardDefinitionId;
        delete props.cardDefinitionId;
      },
    },
    {
      id: mtgCardVersions.AddCardSource,
      up(props) {
        props.cardSource = "scryfall";
      },
      down(props) {
        delete props.cardSource;
      },
    },
  ],
});
