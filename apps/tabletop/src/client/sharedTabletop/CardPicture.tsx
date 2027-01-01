import type { CSSProperties } from "react";
import type { Card, Seat } from "../../shared/sharedTabletop/table";

export type Sleeve = Pick<Seat, "sleeveColor" | "cardBackImageUrl">;

const NO_BACK = "#3a3a3a";
const fill: CSSProperties = { width: "100%", height: "100%", boxSizing: "border-box" };
const rounded = (w: number) => w * 0.05;
/** A card's corners are round, and a sleeve's are square. */
export const cornerOf = (sleeve: Sleeve | undefined, w: number) => (sleeve?.sleeveColor ? 0 : rounded(w));
const picture = (w: number): CSSProperties => ({ ...fill, display: "block", objectFit: "cover", borderRadius: rounded(w) });

/** The back of a player's cards, as on a face-down card and on their library. `w` is its width in table units. */
export function CardBack({ sleeve, w }: { sleeve: Sleeve | undefined; w: number }) {
  if (sleeve?.sleeveColor) return <div data-testid="card-back" style={{ ...fill, background: sleeve.sleeveColor }} />;
  if (sleeve?.cardBackImageUrl) return <img data-testid="card-back" style={picture(w)} src={sleeve.cardBackImageUrl} alt="face-down card" draggable={false} />;
  return <div data-testid="card-back" style={{ ...fill, background: NO_BACK, borderRadius: rounded(w) }} />;
}

/** A card as everyone sees it. Face down hides which printed side is up, and doesn't change it. */
export function CardPicture({ card, sleeve, w }: { card: Pick<Card, "face" | "faceDown" | "frontImageUrl" | "backImageUrl" | "cardName">; sleeve: Sleeve | undefined; w: number }) {
  if (card.faceDown) return <CardBack sleeve={sleeve} w={w} />;
  const src = (card.face === "back" ? card.backImageUrl : null) ?? card.frontImageUrl;
  const printed = <img style={picture(w)} src={src} alt={card.cardName} draggable={false} />;
  return sleeve?.sleeveColor ? <div style={{ ...fill, background: sleeve.sleeveColor, padding: w * 0.03 }}>{printed}</div> : printed;
}
