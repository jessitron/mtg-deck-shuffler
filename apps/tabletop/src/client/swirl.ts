/** A card going into its library: both pages turn it this many times in this long, shrinking. */
export const SWIRL_MS = 500;
export const SWIRL_TURNS = 2;

/** How small the shared tabletop's swirl leaves the card, which goes on turning there until the Spine has heard. */
export const SWIRLED_SCALE = 0.5;
const GOING_MS = 250;

/** Plays the element in from where the card was let go to its own place. It slows to about the pace it goes on turning at. */
export function playSwirlIn(el: HTMLElement, { x, y, angle }: { readonly x: number; readonly y: number; readonly angle: number }): Animation {
  return el.animate(
    [{ transform: `translate(${x}px, ${y}px) rotate(${angle}rad) scale(1)` }, { transform: `translate(0px, 0px) rotate(${SWIRL_TURNS * 2 * Math.PI}rad) scale(${SWIRLED_SCALE})` }],
    { duration: SWIRL_MS, easing: "cubic-bezier(0, 0, 0.5, 0.92)" }
  );
}

/** Shrinks the element to nothing, once `delay` is over, and leaves it so. */
export function playGoing(el: HTMLElement, delay: number): Animation {
  return el.animate([{ transform: "scale(1)", opacity: 1 }, { transform: "scale(0)", opacity: 0 }], { duration: GOING_MS, delay, easing: "ease-in", fill: "forwards" });
}
