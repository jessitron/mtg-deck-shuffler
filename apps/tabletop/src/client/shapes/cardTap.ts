import { TLShapePartial, Vec, type VecLike } from "tldraw";
import { MtgCardShape } from "../../shared/mtgCardShape";

const TAP_ANGLE = Math.PI / 2;

export function tapPartial(shape: MtgCardShape, tapped: boolean): TLShapePartial<MtgCardShape> {
  const delta = tapped ? TAP_ANGLE : -TAP_ANGLE;
  const rotation = shape.rotation + delta;

  const { w, h } = shape.props;
  const halfExtent = { x: w / 2, y: h / 2 };
  const center = Vec.Add(shape, Vec.Rot(halfExtent, shape.rotation));
  const topLeft = Vec.Sub(center, Vec.Rot(halfExtent, rotation));

  return {
    id: shape.id,
    type: shape.type,
    x: topLeft.x,
    y: topLeft.y,
    rotation,
    props: { ...shape.props, tapped },
  };
}

/**
 * The store lands a tap in one write, so the element is already at its final angle: this plays it
 * from the old angle back to rest. Without a pivot it turns about the element's own center.
 */
export function playTapSwing(el: HTMLElement, tapped: boolean, pivot?: VecLike) {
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

/** The host card's center, in the frame of a shape parented to that card. */
export function hostCenterInPassengerFrame(
  passenger: { x: number; y: number; rotation: number },
  host: { props: { w: number; h: number } },
): Vec {
  const hostCenter = { x: host.props.w / 2, y: host.props.h / 2 };
  return Vec.Rot(Vec.Sub(hostCenter, passenger), -passenger.rotation);
}
