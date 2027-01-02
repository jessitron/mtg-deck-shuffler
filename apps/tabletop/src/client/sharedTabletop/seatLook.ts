import type { Seat } from "../../shared/sharedTabletop/table";

type Rgb = readonly [number, number, number];

const BLACK = "#000000";
const WHITE = "#ffffff";
/** The mean color of default-playmat.webp, which is the Shuffler's DEFAULT_PLAYMAT_PATH. */
const DEFAULT_MAT = "#573555";

/** The least for small text, by WCAG: a title is small when the whole table is in view. */
const READABLE = 4.5;
/** The least for a shape, by WCAG. */
const STANDS_OUT = 3;

/** Of `#rrggbb` or `rgb(r, g, b)`. */
function channels(color: string): Rgb {
  const parts = color.startsWith("#") ? [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) : color.match(/\d+/g)!.map(Number);
  return [parts[0], parts[1], parts[2]];
}

/** WCAG's relative luminance: 0 is black and 1 is white. */
function luminance(color: string): number {
  const [r, g, b] = channels(color).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** From 1, for the same color, to 21. */
export function contrast(a: string, b: string): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/** The color, with just enough black or white in it to be read on this background. Undefined when all of it isn't enough. */
function readable(color: string, background: string, toward: string): string | undefined {
  if (contrast(color, background) >= READABLE) return color;
  const [from, to] = [channels(color), channels(toward)];
  for (let percent = 1; percent <= 100; percent++) {
    const [r, g, b] = from.map((c, i) => Math.round(c + ((to[i] - c) * percent) / 100));
    const mixed = `rgb(${r}, ${g}, ${b})`;
    if (contrast(mixed, background) >= READABLE) return mixed;
  }
  return undefined;
}

/** The darker of the deck's two colors, on a box of the lighter. When both are dark, the other way around. */
export function titleLook({ primaryColor, secondaryColor }: Pick<Seat, "primaryColor" | "secondaryColor">): { color: string; background: string } {
  if (!primaryColor || !secondaryColor) return { color: "var(--deep-space)", background: "var(--light-pink)" };
  const [dark, light] = [primaryColor, secondaryColor].sort((a, b) => luminance(a) - luminance(b));
  const darker = readable(dark, light, BLACK);
  return darker ? { color: darker, background: light } : { color: readable(light, dark, WHITE)!, background: dark };
}

/** For a mat whose own picture is missing. Its sleeved cards must stand out: from the default picture, or else from a plain color. */
export function matWithNoPicture({ sleeveColor, secondaryColor }: Pick<Seat, "sleeveColor" | "secondaryColor">): { showsDefault: boolean; color: string } {
  if (!sleeveColor) return { showsDefault: true, color: DEFAULT_MAT };
  const standsOutFrom = (color: string) => contrast(sleeveColor, color) >= STANDS_OUT;
  const plain = contrast(sleeveColor, BLACK) > contrast(sleeveColor, WHITE) ? BLACK : WHITE;
  return { showsDefault: standsOutFrom(DEFAULT_MAT), color: secondaryColor && standsOutFrom(secondaryColor) ? secondaryColor : plain };
}
