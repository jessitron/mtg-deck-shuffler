import { createShapePropsMigrationIds, createShapePropsMigrationSequence, RecordProps, TLShape } from "@tldraw/tlschema";
import { T } from "@tldraw/validate";

export interface MtgLifeCounterShapeProps {
  w: number;
  h: number;
  value: number;
  label: string | null;
  sleeveColor: string | null;
  /** On a commander-damage counter: the damaged seat's life counter, which loses what this one gains. Null on a life counter. */
  lifeCounterId: string | null;
}

declare module "@tldraw/tlschema" {
  interface TLGlobalShapePropsMap {
    "mtg-life-counter": MtgLifeCounterShapeProps;
  }
}

export type MtgLifeCounterShape = TLShape<"mtg-life-counter">;

export const mtgLifeCounterShapeProps: RecordProps<MtgLifeCounterShape> = {
  w: T.nonZeroNumber,
  h: T.nonZeroNumber,
  value: T.number,
  label: T.string.nullable(),
  sleeveColor: T.string.nullable(),
  lifeCounterId: T.string.nullable(),
};

const mtgLifeCounterVersions = createShapePropsMigrationIds("mtg-life-counter", { AddLifeCounterId: 1 });

export const mtgLifeCounterShapeMigrations = createShapePropsMigrationSequence({
  sequence: [
    {
      id: mtgLifeCounterVersions.AddLifeCounterId,
      up(props) {
        props.lifeCounterId = null;
      },
      down(props) {
        delete props.lifeCounterId;
      },
    },
  ],
});
