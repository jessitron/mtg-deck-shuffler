import { useEffect, useReducer, useState } from "react";
import { tableNameFromSlug } from "../../shared/slugify";
import { currentTraceparent, inSpan, logError, setGlobalAttrs } from "../observability";
import { browserNetwork } from "./browserNetwork";
import { startDepartures, type Departures } from "./departures";
import { startSharedTabletopClient, type SharedTabletopClient } from "./tableClient";

/** This tab's side of the table, and the swirls it draws. */
export interface ThisTab {
  readonly client: SharedTabletopClient;
  readonly departures: Departures;
}

/** For as long as the page shows the table. Redraws whenever it changes. */
export function useSharedTabletopClient(tableSlug: string, seatId: string | undefined): { tab: ThisTab | undefined; redraw: () => void } {
  const [tab, setTab] = useState<ThisTab>();
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const table = { "table.name": tableNameFromSlug(tableSlug), "table.slug": tableSlug };
    const clientId = crypto.randomUUID();
    setGlobalAttrs({ ...table, "sync.client_id": clientId, ...(seatId !== undefined ? { "seat.id": seatId } : {}) });
    let mine: SharedTabletopClient | undefined;
    const departures = startDepartures();
    // It dials in here, so the server's connect span joins this trace.
    void inSpan(
      "table page opened",
      () => {
        mine = startSharedTabletopClient({
          network: browserNetwork(tableSlug),
          seatId,
          newId: () => clientId,
          onChange() {
            departures.see(mine?.table());
            redraw();
          },
          traceparent: currentTraceparent,
          onGap: ({ expected, got, retried, noticedBy }) =>
            logError("this tab missed something that happened", { "gap.expected_seq": expected, "gap.got_seq": got, "gap.retried": retried, "gap.noticed_by": noticedBy }),
        });
        setTab({ client: mine, departures });
      },
      { "sync.kind": "shared-tabletop" }
    );
    return () => mine?.close();
  }, [tableSlug, seatId]);

  return { tab, redraw };
}
