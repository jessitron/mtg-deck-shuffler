import { useEffect, useState, type CSSProperties } from "react";
import woodSvg from "@fleet/design-tokens/table-wood.svg";
import { logError } from "../observability";
import type { View } from "./view";

/** The size of the drawing, in table units. Its edges meet, so it tiles. */
const TILE = { w: 3200, h: 1600 };
/** The mean color of the drawing. */
const PLAIN_BROWN = "rgb(82, 45, 25)";

/** A browser draws the SVG's filters again at every step of a zoom, and that's slow. A bitmap it only scales. */
async function drawnOnce(): Promise<Blob> {
  const svg = new Image();
  svg.src = woodSvg;
  await svg.decode();
  const canvas = document.createElement("canvas");
  canvas.width = TILE.w;
  canvas.height = TILE.h;
  canvas.getContext("2d")!.drawImage(svg, 0, 0, TILE.w, TILE.h);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no bitmap of the wood"))), "image/jpeg", 0.92));
}

/** The table's background: wood that pans and zooms with what lies on it. Plain brown until it's drawn. */
export function useWood(view: View): CSSProperties {
  const [wood, setWood] = useState<string>();
  useEffect(() => {
    let url: string | undefined;
    let gone = false;
    drawnOnce().then(
      (bitmap) => {
        if (!gone) setWood((url = URL.createObjectURL(bitmap)));
      },
      (error) => logError("the table's wood didn't draw", {}, error)
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  return {
    backgroundColor: PLAIN_BROWN,
    backgroundImage: wood && `url("${wood}")`,
    backgroundSize: `${TILE.w * view.scale}px ${TILE.h * view.scale}px`,
    backgroundPosition: `${-view.x * view.scale}px ${-view.y * view.scale}px`,
  };
}
