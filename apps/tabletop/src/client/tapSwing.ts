export const TAP_ANGLE = Math.PI / 2;

/**
 * A tap lands at once, so the element is already at its final angle: this plays it
 * from the old angle back to rest. Without a pivot it turns about the element's own center.
 */
export function playTapSwing(el: HTMLElement, tapped: boolean, pivot?: { readonly x: number; readonly y: number }) {
  const transformOrigin = pivot ? { transformOrigin: `${pivot.x}px ${pivot.y}px` } : {};
  el.getAnimations().forEach((a) => a.cancel());
  el.animate(
    [
      { transform: `rotate(${tapped ? -TAP_ANGLE : TAP_ANGLE}rad)`, ...transformOrigin },
      { transform: "rotate(0rad)", ...transformOrigin },
    ],
    { duration: 500, easing: "ease-out" },
  );
}
