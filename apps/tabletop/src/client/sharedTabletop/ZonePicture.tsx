import { useState, type CSSProperties } from "react";
import type { Seat, Zone, ZoneKind } from "../../shared/sharedTabletop/table";
import { LIBRARY_PILE_INSET, ZONE_LABEL_BAND } from "../../shared/mtgZoneShape";
import { logError } from "../observability";
import { CardBack } from "./CardPicture";
import defaultPlaymat from "./default-playmat.webp";
import { matWithNoPicture } from "./seatLook";

const LABELS: Record<ZoneKind, string> = { stack: "The Stack", playmat: "", library: "Library", command: "Command Zone", graveyard: "Graveyard", exile: "Exile" };

const MAT_BORDER = "10px solid black"; // matches the Shuffler's mats
const GLOW = "0 0 0 3px var(--armed-glow), 0 0 16px 5px rgba(230, 163, 61, 0.65)";

export const placed = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }): CSSProperties => ({ position: "absolute", left: x, top: y, width: w, height: h, boxSizing: "border-box" });

/** `lit` while the player drags a card over it that it would take. */
export function ZonePicture({ zone, seat, lit }: { zone: Zone; seat: Seat | undefined; lit: boolean }) {
  const { kind, w, h } = zone;
  const shared: CSSProperties = { ...placed(zone), ...(lit ? { boxShadow: GLOW } : {}) };
  const tag = { "data-zone": kind, "data-seat": zone.seatId ?? undefined, "data-lit": lit || undefined };

  if (kind === "playmat") {
    return (
      <div {...tag} style={shared}>
        <MatPicture seat={seat} rounded={h * 0.05} />
      </div>
    );
  }

  return (
    <div
      {...tag}
      style={{
        ...shared,
        padding: 4,
        border: "2px dashed var(--light-pink)",
        color: "var(--light-pink)",
        background: lit ? "rgba(230, 163, 61, 0.1)" : "rgba(187, 82, 119, 0.03)",
        fontFamily: "var(--font-chrome)",
        fontSize: 24,
      }}
    >
      {LABELS[kind]}
      {kind === "library" && <Pile w={w - 2 * LIBRARY_PILE_INSET} h={h - ZONE_LABEL_BAND - LIBRARY_PILE_INSET} seat={seat} />}
    </div>
  );
}

function MatPicture({ seat, rounded }: { seat: Seat | undefined; rounded: number }) {
  const [failed, setFailed] = useState<string>();
  const look: CSSProperties = { display: "block", width: "100%", height: "100%", boxSizing: "border-box", border: MAT_BORDER, borderRadius: rounded };
  const url = seat?.playmatImageUrl;
  if (url && url !== failed) {
    const onError = () => {
      logError("a playmat's picture didn't load", { "playmat.image_url": url, "seat.id": seat.seatId });
      setFailed(url);
    };
    return <img src={url} alt="" draggable={false} style={{ ...look, objectFit: "cover" }} onError={onError} />;
  }
  const { showsDefault, color } = matWithNoPicture(seat ?? { sleeveColor: null, secondaryColor: null });
  return <div data-testid="mat-with-no-picture" style={{ ...look, background: showsDefault ? `${color} url("${defaultPlaymat}") center / cover` : color }} />;
}

/** Placed from the zone's outer edge, so it steps back over the border. */
const Pile = ({ w, h, seat }: { w: number; h: number; seat: Seat | undefined }) => (
  <div style={{ position: "absolute", left: LIBRARY_PILE_INSET - 2, top: ZONE_LABEL_BAND - 2, width: w, height: h }}>
    <CardBack sleeve={seat} w={w} />
  </div>
);

/** CSS for one turn after another, at the portal's pace. Its keyframes come with `PortalDisc`, which holds every `data-turning` still for a player who wants no motion. */
export const PORTAL_TURN = "shared-tabletop-turn 1.6s linear infinite";

/** Over a library that would take the card back: let go, and it's gone. */
export const LibraryPortal = ({ zone, zIndex }: { zone: Zone; zIndex: number }) => (
  <div style={{ ...placed(zone), zIndex }}>
    <PortalDisc testId="portal" w={zone.w} h={zone.h} />
  </div>
);

/** In the middle of a box this big. */
export function PortalDisc({ testId, w, h }: { testId: string; w: number; h: number }) {
  const across = Math.min(w, h);
  return (
    <div data-testid={testId} style={{ ...placed({ x: (w - across) / 2, y: (h - across) / 2, w: across, h: across }), borderRadius: "50%", overflow: "hidden" }}>
      <style>{`
        @keyframes shared-tabletop-turn { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { [data-turning] { animation: none !important; } }
      `}</style>
      <div data-turning style={{ position: "absolute", inset: "-30%", background: "conic-gradient(from 0deg, var(--dark-pink), var(--armed-glow), var(--dark-pink))", animation: PORTAL_TURN }} />
      <div style={{ position: "absolute", inset: 0, background: "rgba(10, 6, 20, 0.4)" }} />
    </div>
  );
}
