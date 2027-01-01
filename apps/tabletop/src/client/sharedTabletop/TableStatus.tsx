import type { CSSProperties, ReactNode } from "react";

export type Connection = "joining" | "reconnecting" | "out of date" | "here";

/** What the player should know about how the table is doing. Nothing, when all is well. */
export function TableStatus({ connection, spineIsBehind, watching, tableName }: { connection: Connection; spineIsBehind: boolean; watching: boolean; tableName: string }) {
  if (connection === "out of date") {
    return (
      <Notice>
        The Tabletop has changed. Reload to keep playing.{" "}
        <button type="button" className="shared-tabletop-reload" onClick={() => window.location.reload()}>
          Reload
        </button>
        <style>{`
          .shared-tabletop-reload { font: inherit; margin-left: 8px; padding: 4px 10px; cursor: pointer; background: var(--light-pink); color: var(--deep-space); border: var(--narrow-border) solid var(--dark-pink); border-radius: var(--radius-soft); }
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

function Notice({ children, middle = false }: { children: ReactNode; middle?: boolean }) {
  const style: CSSProperties = {
    position: "fixed",
    left: "50%",
    top: middle ? "50%" : 12,
    transform: middle ? "translate(-50%, -50%)" : "translateX(-50%)",
    padding: "8px 12px",
    background: "var(--deep-space)",
    color: "var(--light-pink)",
    border: "var(--narrow-border) solid var(--dark-pink)",
    fontFamily: "var(--font-chrome)",
    fontSize: 14,
  };
  return (
    <div role="status" data-testid="table-status" style={style}>
      {children}
    </div>
  );
}
