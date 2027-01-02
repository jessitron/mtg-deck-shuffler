import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Card, Point, Seat } from "../../shared/sharedTabletop/table";
import { CARD_H, CARD_W } from "../../shared/cardSize";
import { tableNameFromSlug } from "../../shared/slugify";
import { playTapSwing, TAP_ANGLE } from "../tapSwing";
import { CardMenu } from "./CardMenu";
import { CardPicture, cornerOf } from "./CardPicture";
import { Cursors } from "./Cursors";
import { DepartingCards } from "./DepartingCards";
import { inOthersHands, litZone } from "./hold";
import { rememberSeat } from "./rememberSeat";
import { titleLook } from "./seatLook";
import { TableStatus, type Connection } from "./TableStatus";
import type { SharedTabletopClient } from "./tableClient";
import { useCardMenu } from "./useCardMenu";
import { useSharedTabletopClient } from "./useSharedTabletopClient";
import { CARD_ATTRIBUTE, useDrag } from "./useDrag";
import { useView } from "./useView";
import { useWood } from "./useWood";
import { LibraryPortal, placed, ZonePicture } from "./ZonePicture";

function connectionOf(client: SharedTabletopClient | undefined): Connection {
  if (client?.mustReload()) return "out of date";
  if (!client?.table()) return "joining";
  return client.isConnected() ? "here" : "reconnecting";
}

/** The shared table, without tldraw. */
export function SharedTabletopPage({ tableSlug }: { tableSlug: string }) {
  const tableName = tableNameFromSlug(tableSlug);
  useEffect(() => void (document.title = `${tableName} — The Tabletop`), [tableName]);

  const [seatId] = useState(() => rememberSeat(tableSlug));
  const { tab, redraw } = useSharedTabletopClient(tableSlug, seatId);
  const client = tab?.client;
  const table = client?.table();
  const seats = useMemo(() => new Map(table?.seats.map((s) => [s.seatId, s])), [table?.seats]);
  const seated = seatId !== undefined && seats.has(seatId);
  const connection = connectionOf(client);

  const surface = useRef<HTMLDivElement>(null);
  const view = useView(surface);
  const wood = useWood(view);
  const theirs: ReadonlyMap<string, Point> = table ? inOthersHands(table, client!.cursors()) : new Map();
  const mayAct = seated && connection !== "out of date";
  const menu = useCardMenu(client, table, view, mayAct);
  const { dragged, handlers } = useDrag(client, table, view, mayAct, menu);
  const lit = table && dragged ? litZone(table, dragged.card, dragged.pointer) : null;

  const cards = table ? [...table.cards.values()] : [];
  const departing = cards.length + 1;
  const inTheirHand = departing + 1;
  const inMyHand = inTheirHand + 1;
  // In an order that never changes: a card comes to the front by z-index, so its element stays put.
  const inPlace = cards.map((card, depth) => ({ card, depth: depth + 1 })).sort((a, b) => (a.card.instanceId < b.card.instanceId ? -1 : 1));

  return (
    <>
      <div
        ref={surface}
        data-testid="table"
        {...handlers}
        style={{ position: "fixed", inset: 0, overflow: "hidden", ...wood, touchAction: "none", userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none", cursor: dragged ? "grabbing" : undefined }}
      >
        <div style={{ position: "absolute", left: 0, top: 0, isolation: "isolate", transformOrigin: "0 0", transform: `scale(${view.scale}) translate(${-view.x}px, ${-view.y}px)` }}>
          {table?.zones.map((zone) => (
            <ZonePicture key={`${zone.kind} ${zone.seatId}`} zone={zone} seat={zone.seatId === null ? undefined : seats.get(zone.seatId)} lit={zone === lit} />
          ))}
          {table?.seats.map((seat) => <Title key={seat.seatId} seat={seat} />)}
          {inPlace.map(({ card, depth }) => {
            const mine = dragged?.card.instanceId === card.instanceId;
            const held = mine ? dragged.to : theirs.get(card.instanceId);
            return <CardOnTheTable key={card.instanceId} card={card} at={held ?? card.at} depth={mine ? inMyHand : held ? inTheirHand : depth} owner={seats.get(card.owner)} mayDrag={seated && !theirs.has(card.instanceId)} held={held !== undefined} />;
          })}
          {tab && table && (
            <DepartingCards
              departures={tab.departures}
              zones={table.zones}
              seats={seats}
              zIndex={departing}
              over={(key) => {
                tab.departures.over(key);
                redraw();
              }}
            />
          )}
          {lit?.kind === "library" && <LibraryPortal zone={lit} zIndex={inMyHand + 1} />}
        </div>
        <Cursors cursors={client?.cursors() ?? []} view={view} />
      </div>
      {/* Outside what hears drags, and over the other players' hands: they would hide its words. */}
      {menu.shown && <CardMenu key={menu.shown.card.instanceId} {...menu.shown} choose={menu.choose} close={menu.close} />}
      <TableStatus connection={connection} spineIsBehind={table?.spineIsBehind ?? false} watching={!seated} tableName={tableName} />
    </>
  );
}

/** Plays each tap. None on a card's first look, nor when this is another arrival of it. */
function useTapSwing({ tapped, arrival }: Card) {
  const picture = useRef<HTMLDivElement>(null);
  const before = useRef({ tapped, arrival });
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { tapped, arrival };
    if (was.arrival === arrival && was.tapped !== tapped) playTapSwing(picture.current!, tapped);
  }, [tapped, arrival]);
  return picture;
}

/** It falls down the screen, however the card is turned. */
function shadowOfAHeldCard(angle: number): string {
  const down = 26;
  return `${Math.round(down * Math.sin(angle))}px ${Math.round(down * Math.cos(angle))}px 40px rgba(0, 0, 0, 0.8)`;
}

const CardOnTheTable = memo(function CardOnTheTable({ card, at, depth, owner, mayDrag, held }: { card: Card; at: Point; depth: number; owner: Seat | undefined; mayDrag: boolean; held: boolean }) {
  const picture = useTapSwing(card);
  const angle = card.tapped ? TAP_ANGLE : 0;
  return (
    <div
      {...{ [CARD_ATTRIBUTE]: card.instanceId }}
      data-held={held || undefined}
      style={{
        ...placed({ x: at.x - CARD_W / 2, y: at.y - CARD_H / 2, w: CARD_W, h: CARD_H }),
        zIndex: depth,
        transform: angle ? `rotate(${angle}rad)` : undefined,
        cursor: mayDrag ? "grab" : undefined,
        ...(held ? { boxShadow: shadowOfAHeldCard(angle), borderRadius: cornerOf(owner, CARD_W) } : {}),
      }}
    >
      {/* The swing is for show: clicks land where the card will be. */}
      <div ref={picture} style={{ width: "100%", height: "100%", pointerEvents: "none" }}>
        <CardPicture card={card} sleeve={owner} w={CARD_W} />
      </div>
    </div>
  );
});

const Title = ({ seat }: { seat: Seat }) => {
  const { playerName, deckName, titleArea } = seat;
  return (
    <div
      data-testid="seat-title"
      style={{
        ...placed(titleArea),
        ...titleLook(seat),
        width: "max-content",
        maxWidth: titleArea.w,
        padding: "0 10px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontFamily: "var(--font-chrome)",
        fontSize: 28,
        fontWeight: 400,
        lineHeight: `${titleArea.h}px`,
      }}
    >
      {deckName ? `${playerName} 〜 ${deckName}` : playerName}
    </div>
  );
};
