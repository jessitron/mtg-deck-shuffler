import { useEffect, useReducer, useState } from "react";
import { tableNameFromSlug } from "../../shared/slugify";
import { currentTraceparent, inSpan, logError, setGlobalAttrs } from "../observability";
import { browserNetwork } from "./browserNetwork";
import { startSharedTabletopClient, type SharedTabletopClient } from "./tableClient";

/** This tab's side of the table, for as long as the page shows it. Redraws whenever it changes. */
export function useSharedTabletopClient(tableSlug: string, seatId: string | undefined): SharedTabletopClient | undefined {
  const [client, setClient] = useState<SharedTabletopClient>();
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const table = { "table.name": tableNameFromSlug(tableSlug), "table.slug": tableSlug };
    const clientId = crypto.randomUUID();
    setGlobalAttrs({ ...table, "sync.client_id": clientId, ...(seatId !== undefined ? { "seat.id": seatId } : {}) });
    let mine: SharedTabletopClient | undefined;
    // It dials in here, so the server's connect span joins this trace.
    void inSpan(
      "table page opened",
      () => {
        mine = startSharedTabletopClient({
          network: browserNetwork(tableSlug),
          seatId,
          newId: () => clientId,
          onChange: redraw,
          traceparent: currentTraceparent,
          onGap: ({ expected, got, retried, noticedBy }) =>
            logError("this tab missed something that happened", { "gap.expected_seq": expected, "gap.got_seq": got, "gap.retried": retried, "gap.noticed_by": noticedBy }),
        });
        setClient(mine);
      },
      { "sync.kind": "shared-tabletop" }
    );
    return () => mine?.close();
  }, [tableSlug, seatId]);

  return client;
}
