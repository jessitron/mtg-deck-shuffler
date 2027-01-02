import type { CSSProperties, ReactNode } from "react";

export type Connection = "joining" | "reconnecting" | "out of date" | "here";

/** What the player should know about how the table is doing. Nothing, when all is well. */
export function TableStatus({ connection, spineIsBehind, watching, tableName }: { connection: Connection; spineIsBehind: boolean; watching: boolean; tableName: string }) {
  if (connection === "out of date") {
    return (
      <Notice>
        <span className="shared-tabletop-words">The Tabletop has changed. Reload to keep playing.</span>{" "}
        <button type="button" className="shared-tabletop-reload" onClick={() => window.location.reload()}>
          Reload
        </button>
        <style>{`
          .shared-tabletop-words { margin-right: 8px; }
          .shared-tabletop-reload { pointer-events: auto; font: inherit; padding: 4px 10px; cursor: pointer; background: var(--light-pink); color: var(--deep-space); border: var(--narrow-border) solid var(--dark-pink); border-radius: var(--radius-soft); }
          .shared-tabletop-reload:focus-visible { outline: 3px solid var(--light-pink); outline-offset: 3px; }
        `}</style>
      </Notice>
    );
  }
  if (connection === "joining") return <Notice middle>Joining {tableName}…</Notice>;
  if (connection === "reconnecting") return <Notice>Reconnecting…</Notice>;
  if (spineIsBehind) return <Notice>The Shuffler hasn't heard yet. Returned cards will arrive when it does.</Notice>;
  return watching ? <Notice>You're watching. To play, open the table from the Shuffler.</Notice> : null;
}

/**
 * The places lie in a cross, so the corners of the opening view are bare table, a little over 30% of a wide window across.
 * A tall window has bare table all along the top.
 */
const IN_THE_CORNER = `
  .shared-tabletop-notice { box-sizing: border-box; left: 12px; top: 12px; max-width: calc(30vw - 12px); }
  @media (max-aspect-ratio: 1/1) { .shared-tabletop-notice { max-width: calc(100vw - 24px); } }
`;

/** A press goes through it, to the card it may lie over once the view has moved. */
function Notice({ children, middle = false }: { children: ReactNode; middle?: boolean }) {
  const style: CSSProperties = {
    position: "fixed",
    ...(middle ? { left: "50%", top: "50%", transform: "translate(-50%, -50%)" } : {}),
    pointerEvents: "none",
    padding: "8px 12px",
    background: "var(--deep-space)",
    color: "var(--light-pink)",
    border: "var(--narrow-border) solid var(--dark-pink)",
    fontFamily: "var(--font-chrome)",
    fontSize: 14,
  };
  return (
    <>
      {!middle && <style>{IN_THE_CORNER}</style>}
      <div role="status" data-testid="table-status" className={middle ? undefined : "shared-tabletop-notice"} style={style}>
        {children}
      </div>
    </>
  );
}
