import { describe, expect, it } from "vitest";
import { Vec } from "tldraw";
import { hostCenterInPassengerFrame } from "../src/client/shapes/cardTap";

const host = { props: { w: 170, h: 238 } };

describe("hostCenterInPassengerFrame", () => {
  const passengers = [
    { x: 100, y: 150, rotation: 0 },
    { x: 100, y: 150, rotation: Math.PI / 2 },
    { x: -20, y: 300, rotation: 0.7 },
    { x: 85, y: 119, rotation: -2.1 },
  ];

  it.each(passengers)("lands on the host's center for a passenger at %o", (passenger) => {
    const pivot = hostCenterInPassengerFrame(passenger, host);

    const inHostFrame = Vec.Add(passenger, Vec.Rot(pivot, passenger.rotation));

    expect(inHostFrame.x).toBeCloseTo(host.props.w / 2);
    expect(inHostFrame.y).toBeCloseTo(host.props.h / 2);
  });
});
