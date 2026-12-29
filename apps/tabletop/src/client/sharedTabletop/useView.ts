import { useEffect, useState, type RefObject } from "react";
import { pannedBy, wholeTable, zoomedAt, type View } from "./view";

const LINE_PX = 16;
const ZOOM_PER_PX = 0.01;
/** One notch of a mouse wheel is a big number; a pinch is many small ones. */
const BIGGEST_STEP_PX = 25;

/** The wheel pans; with ctrl or cmd held, or a pinch, it zooms. */
export function useView(surface: RefObject<HTMLElement | null>): View {
  const [view, setView] = useState(() => wholeTable(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const element = surface.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : 1;
      if (e.ctrlKey || e.metaKey) {
        const step = Math.max(-BIGGEST_STEP_PX, Math.min(BIGGEST_STEP_PX, e.deltaY * px));
        setView((v) => zoomedAt(v, { x: e.clientX, y: e.clientY }, Math.exp(-step * ZOOM_PER_PX)));
      } else setView((v) => pannedBy(v, e.deltaX * px, e.deltaY * px));
    };
    // React's own wheel listener is passive, and can't stop the browser from zooming the page.
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [surface]);
  return view;
}
