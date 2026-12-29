import type { Cursor } from "../../shared/sharedTabletop/protocol";
import { toScreen, type View } from "./view";

/** A claw reaching in from the upper left. Its index fingertip is the origin. Fingers and wrist overlap, so the stroke has to paint first. */
const CREEPY_HAND =
  "M0 0Q-3.5 -8.2 -5.6 -9.8Q-7.7 -11.3 -8.9 -13.5Q-10.2 -15.7 -12.8 -17.9Q-15.3 -20 -17 -22.9Q-18.6 -25.8 -20.8 -28.2Q-22.9 -30.5 -24.6 -37.1L-31.4 -32.9Q-26.1 -28.5 -24.7 -25.3Q-23.4 -22.2 -20.5 -20.1Q-17.7 -18 -15.7 -15.1Q-13.8 -12.3 -11.6 -11Q-9.3 -9.7 -7.9 -7.7Q-6.5 -5.8 0 0ZM-16 -1Q-16.5 -8.8 -18.4 -10.3Q-20.3 -11.7 -21.1 -13.5Q-22 -15.3 -23.3 -17.2Q-24.6 -19.1 -25 -21.5Q-25.3 -23.9 -26.6 -26.7Q-27.8 -29.4 -27.1 -36L-34.9 -34Q-31.2 -28.6 -30.9 -25.3Q-30.7 -22.1 -29 -20Q-27.4 -17.9 -26.7 -15.3Q-26 -12.7 -23.9 -11.5Q-21.7 -10.3 -20.6 -8.7Q-19.5 -7.2 -16 -1ZM-29 -2Q-27.4 -9.3 -28.8 -11.1Q-30.1 -13 -30.5 -14.8Q-30.8 -16.6 -31.2 -18.5Q-31.6 -20.5 -30.9 -22.8Q-30.3 -25.1 -31.1 -27.9Q-31.8 -30.7 -30 -36.4L-38 -35.6Q-35.2 -30.3 -35.4 -27.6Q-35.7 -24.9 -35.1 -22.7Q-34.4 -20.5 -34.8 -18Q-35.2 -15.4 -33.5 -13.7Q-31.9 -12 -31.2 -10.4Q-30.6 -8.7 -29 -2ZM-42 -8Q-38.6 -13.8 -39.1 -15.5Q-39.6 -17.1 -39.3 -18.4Q-39 -19.7 -38.7 -21.6Q-38.3 -23.6 -37 -25.4Q-35.7 -27.3 -35.6 -29.8Q-35.5 -32.2 -32.1 -36.1L-39.9 -37.9Q-38.5 -32.8 -39.4 -30.7Q-40.3 -28.7 -40.5 -26.6Q-40.7 -24.4 -41.8 -22.4Q-43 -20.3 -42.2 -18.6Q-41.4 -16.9 -41.4 -15.5Q-41.4 -14.2 -42 -8ZM-7 -30Q-11.2 -35.6 -13.2 -35.6Q-15.3 -35.6 -16.6 -36.5Q-17.8 -37.3 -19.6 -38.3Q-21.5 -39.2 -22.9 -41.4Q-24.4 -43.5 -26.6 -43.9Q-28.8 -44.2 -31.4 -47.7L-34.6 -40.3Q-30.2 -40.8 -28.9 -39.6Q-27.6 -38.5 -25.6 -37.6Q-23.5 -36.8 -21.9 -34.7Q-20.2 -32.7 -17.9 -33Q-15.7 -33.4 -14.3 -32.9Q-12.8 -32.4 -7 -30ZM-25.3 -31.7Q-25.4 -40.2 -27.9 -40.9Q-30.5 -41.6 -30.7 -44.2Q-30.9 -46.8 -32.9 -49.4Q-34.9 -52.1 -35.4 -55.4Q-35.9 -58.8 -37.1 -58.9Q-38.3 -59.1 -37.4 -60.8L-44.6 -57.2Q-42.7 -56.9 -43.4 -56.1Q-44.1 -55.2 -42.1 -52.6Q-40.1 -49.9 -39.6 -46.6Q-39.1 -43.2 -37.3 -41.3Q-35.5 -39.4 -36.1 -35.6Q-36.6 -31.8 -26.7 -30.3Z";

/** Where the others are pointing. They stay one size on screen, however far the view is zoomed. */
export function Cursors({ cursors, view }: { cursors: readonly Cursor[]; view: View }) {
  return cursors.map(({ session, name, at }) => {
    const { x, y } = toScreen(view, at);
    return (
      <div key={session} data-testid="cursor" style={{ position: "absolute", left: 0, top: 0, transform: `translate(${x}px, ${y}px)`, pointerEvents: "none" }}>
        <svg width="48" height="62" viewBox="-48 -62 48 62" style={{ position: "absolute", left: -48, top: -62, overflow: "visible" }} aria-hidden>
          <path d={CREEPY_HAND} fill="var(--deep-space)" stroke="var(--light-pink)" strokeWidth="2" strokeLinejoin="round" paintOrder="stroke" />
        </svg>
        <div
          style={{
            position: "absolute",
            left: -54,
            bottom: 54,
            maxWidth: 160,
            padding: "2px 6px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            background: "var(--deep-space)",
            color: "var(--light-pink)",
            fontFamily: "var(--font-chrome)",
            fontSize: 12,
          }}
        >
          {name}
        </div>
      </div>
    );
  });
}
