import { TLShapePartial, Vec } from "tldraw";
import { MtgCardShape } from "../../shared/mtgCardShape";
import { TAP_ANGLE } from "../tapSwing";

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

/** The host card's center, in the frame of a shape parented to that card. */
export function hostCenterInPassengerFrame(
  passenger: { x: number; y: number; rotation: number },
  host: { props: { w: number; h: number } },
): Vec {
  const hostCenter = { x: host.props.w / 2, y: host.props.h / 2 };
  return Vec.Rot(Vec.Sub(hostCenter, passenger), -passenger.rotation);
}
