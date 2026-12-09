import { createTLSchema, defaultShapeSchemas } from "@tldraw/tlschema";
import { mtgCardShapeMigrations, mtgCardShapeProps } from "../shared/mtgCardShape.js";
import { mtgCounterShapeProps } from "../shared/mtgCounterShape.js";
import { mtgLifeCounterShapeMigrations, mtgLifeCounterShapeProps } from "../shared/mtgLifeCounterShape.js";
import { mtgTitleShapeProps } from "../shared/mtgTitleShape.js";
import { mtgZoneShapeProps } from "../shared/mtgZoneShape.js";

export const tableSchema = createTLSchema({
  shapes: {
    ...defaultShapeSchemas,
    "mtg-card": { props: mtgCardShapeProps, migrations: mtgCardShapeMigrations },
    "mtg-counter": { props: mtgCounterShapeProps },
    "mtg-life-counter": { props: mtgLifeCounterShapeProps, migrations: mtgLifeCounterShapeMigrations },
    "mtg-title": { props: mtgTitleShapeProps },
    "mtg-zone": { props: mtgZoneShapeProps },
  },
});
