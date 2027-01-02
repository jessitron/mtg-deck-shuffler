import type { Point } from "../../shared/sharedTabletop/table";

/** Which part of the table the window shows: the table point at its top left corner, and pixels per table unit. */
export interface View {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/** All four players' areas, with their titles. */
export const WHOLE_TABLE = { x: -2802, y: -1612, w: 5604, h: 3164 };
const MARGIN_PX = 24;
const FARTHEST = 0.05;
const CLOSEST = 4;

export function wholeTable(width: number, height: number): View {
  const scale = clamp(Math.min((width - 2 * MARGIN_PX) / WHOLE_TABLE.w, (height - 2 * MARGIN_PX) / WHOLE_TABLE.h));
  return { scale, x: WHOLE_TABLE.x + WHOLE_TABLE.w / 2 - width / scale / 2, y: WHOLE_TABLE.y + WHOLE_TABLE.h / 2 - height / scale / 2 };
}

export const toTable = (view: View, screen: Point): Point => ({ x: view.x + screen.x / view.scale, y: view.y + screen.y / view.scale });
export const toScreen = (view: View, at: Point): Point => ({ x: (at.x - view.x) * view.scale, y: (at.y - view.y) * view.scale });

export const pannedBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx / view.scale, y: view.y + dy / view.scale });

/** What's under this screen point stays under it. */
export function zoomedAt(view: View, screen: Point, factor: number): View {
  const scale = clamp(view.scale * factor);
  const still = toTable(view, screen);
  return { scale, x: still.x - screen.x / scale, y: still.y - screen.y / scale };
}

function clamp(scale: number): number {
  return Math.min(CLOSEST, Math.max(FARTHEST, scale));
}
