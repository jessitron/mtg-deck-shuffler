import { useLayoutEffect, useRef, useState } from "react";
import type { Seat, Zone } from "../../shared/sharedTabletop/table";
import { CARD_H, CARD_W } from "../../shared/cardSize";
import { playGoing, playSwirlIn, SWIRL_MS, SWIRLED_SCALE } from "../swirl";
import { TAP_ANGLE } from "../tapSwing";
import { CardPicture } from "./CardPicture";
import type { Departure, Departures } from "./departures";
import { placed, PORTAL_TURN, PortalDisc } from "./ZonePicture";

const middleOf = ({ x, y, w, h }: Zone) => ({ x: x + w / 2, y: y + h / 2 });
const filled = { width: "100%", height: "100%" };

/** Returned cards turn in their libraries until the Spine has heard. They are for show: a press goes through them. */
export function DepartingCards({ departures, zones, seats, zIndex, over }: { departures: Departures; zones: readonly Zone[]; seats: ReadonlyMap<string, Seat>; zIndex: number; over: (key: string) => void }) {
  const shown = departures.shown();
  return (
    <>
      <style>{`@media (prefers-reduced-motion: reduce) { [data-departures] [data-turning] { animation: none !important; } }`}</style>
      {zones.map((library) => {
        const here = library.kind === "library" ? shown.filter(({ card }) => card.owner === library.seatId) : [];
        if (here.length === 0) return null;
        return (
          <div key={library.seatId} data-departures={library.seatId} style={{ position: "absolute", left: 0, top: 0, zIndex, pointerEvents: "none" }}>
            <Disc library={library} goingIn={here.every((d) => d.leaving) ? Math.max(...here.map(departures.untilItIsIn)) : undefined} />
            {here.map((departure) => (
              <DepartingCard key={departure.key} departure={departure} library={library} owner={seats.get(departure.card.owner)} untilItIsIn={departures.untilItIsIn} over={over} />
            ))}
          </div>
        );
      })}
    </>
  );
}

/** The library's portal stays open under them. It goes with the last, after `goingIn` ms. */
function Disc({ library, goingIn }: { library: Zone; goingIn: number | undefined }) {
  const disc = useRef<HTMLDivElement>(null);
  const going = goingIn !== undefined;
  useLayoutEffect(() => {
    if (!going) return;
    const fading = playGoing(disc.current!, goingIn);
    return () => fading.cancel();
  }, [going]);
  return (
    <div ref={disc} style={{ ...placed(library), transformOrigin: "center" }}>
      <PortalDisc testId="departing-portal" w={library.w} h={library.h} />
    </div>
  );
}

/** Three movements, each on its own element: into the library, round and round, and away. */
function DepartingCard({ departure, library, owner, untilItIsIn, over }: { departure: Departure; library: Zone; owner: Seat | undefined; untilItIsIn: Departures["untilItIsIn"]; over: (key: string) => void }) {
  const { key, card, fliesIn, leaving } = departure;
  const middle = middleOf(library);
  const away = useRef<HTMLDivElement>(null);
  const way = useRef<HTMLDivElement>(null);
  const [from] = useState(() => (fliesIn ? { x: card.at.x - middle.x, y: card.at.y - middle.y, angle: card.tapped ? TAP_ANGLE : 0 } : undefined));

  useLayoutEffect(() => {
    if (!from) return;
    const swirl = playSwirlIn(way.current!, from);
    return () => swirl.cancel();
  }, [from]);

  useLayoutEffect(() => {
    if (!leaving) return;
    const going = playGoing(away.current!, untilItIsIn(departure));
    going.onfinish = () => over(key);
    return () => going.cancel();
  }, [leaving]);

  return (
    <div ref={away} data-departing={card.instanceId} style={placed({ x: middle.x - CARD_W / 2, y: middle.y - CARD_H / 2, w: CARD_W, h: CARD_H })}>
      <div ref={way} data-way-in style={{ ...filled, transform: `scale(${SWIRLED_SCALE})` }}>
        <div data-turning style={{ ...filled, animation: `${PORTAL_TURN} ${from ? SWIRL_MS : 0}ms` }}>
          <CardPicture card={card} sleeve={owner} w={CARD_W} />
        </div>
      </div>
    </div>
  );
}
