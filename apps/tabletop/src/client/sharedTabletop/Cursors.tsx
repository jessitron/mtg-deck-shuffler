import type { Cursor } from "../../shared/sharedTabletop/protocol";
import { toScreen, type View } from "./view";

/** Where the others are pointing. They stay one size on screen, however far the view is zoomed. */
export function Cursors({ cursors, view }: { cursors: readonly Cursor[]; view: View }) {
  return cursors.map(({ session, name, at }) => {
    const { x, y } = toScreen(view, at);
    return (
      <div key={session} data-testid="cursor" style={{ position: "absolute", left: 0, top: 0, transform: `translate(${x}px, ${y}px)`, pointerEvents: "none" }}>
        <svg width="18" height="22" viewBox="0 0 18 22" style={{ display: "block" }} aria-hidden>
          <path d="M1 1 L1 17 L5.5 13 L8.5 20 L11.5 18.7 L8.5 12 L15 12 Z" fill="var(--deep-space)" stroke="var(--light-pink)" strokeWidth="1.5" />
        </svg>
        <div
          style={{
            position: "absolute",
            left: 14,
            top: 18,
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
