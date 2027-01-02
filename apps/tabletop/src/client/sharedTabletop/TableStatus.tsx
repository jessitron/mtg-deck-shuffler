import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { Table } from "../../shared/sharedTabletop/table";

export type Connection = "joining" | "reconnecting" | "out of date" | "here";

/** What the player should know about how the table is doing. Nothing, when all is well. */
export function TableStatus({ connection, table, watching, tableName }: { connection: Connection; table: Table | undefined; watching: boolean; tableName: string }) {
  if (connection === "out of date") return <ReloadModal />;
  if (connection === "joining") return <Notice middle>Joining {tableName}…</Notice>;
  if (connection === "reconnecting") return <Notice>Reconnecting…</Notice>;
  if (table?.spineIsBehind) return <Notice>{whatIsLate(table)}</Notice>;
  return watching ? <Notice>You're watching. To play, open the table from the Shuffler.</Notice> : null;
}

/** Everyone at the table reads the same words. */
export function whatIsLate({ departing, seats }: Table): string {
  const cards = [...departing.values()];
  const owners = new Set(cards.map((c) => c.owner));
  if (owners.size === 0) return "The game's log is out of breath rn. It'll catch up. Everyone here sees every move.";
  const owner = owners.size === 1 ? seats.find((s) => owners.has(s.seatId)) : undefined;
  if (!owner) return "Our hands are slippery rn. Struggling to move the cards to them. Each will show up above its hand.";
  const [them, they] = cards.length === 1 ? ["the card", "It"] : ["the cards", "They"];
  return `${owner.playerName}'s hand is slippery rn. Struggling to move ${them} to it. ${they}'ll show up above the hand.`;
}

/** The player can do nothing else with this page, so nothing closes it but a reload. */
function ReloadModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  const open = () => !dialog.current!.open && dialog.current!.showModal();
  useEffect(() => void open(), []);
  // Chrome closes a dialog at a second Escape, whatever it heard the first time.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => e.key === "Escape" && e.preventDefault();
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return (
    <dialog ref={dialog} className="reload-modal" aria-labelledby="reload-words" onCancel={(e) => e.preventDefault()} onClose={open}>
      <p id="reload-words">The Tabletop has changed. Reload to keep playing.</p>
      <button type="button" autoFocus onClick={() => window.location.reload()}>
        Reload
      </button>
      <style>{`
        .reload-modal { box-sizing: border-box; max-width: min(420px, calc(100vw - 24px)); margin: auto; padding: 24px 28px; background: var(--deep-space); color: var(--light-pink); border: var(--narrow-border) solid var(--dark-pink); border-radius: 0; font-family: var(--font-chrome); font-size: 18px; text-align: center; }
        .reload-modal::backdrop { background: rgba(0, 0, 0, 0.6); }
        .reload-modal p { margin: 0 0 16px; }
        .reload-modal button { font: inherit; padding: 8px 16px; cursor: pointer; background: var(--light-pink); color: var(--deep-space); border: var(--narrow-border) solid var(--dark-pink); border-radius: var(--radius-soft); }
        .reload-modal button:focus-visible { outline: 3px solid var(--light-pink); outline-offset: 3px; }
      `}</style>
    </dialog>
  );
}

/**
 * The places lie in a cross, so the corners of the opening view are bare table, a little over 30% of a wide window across.
 * A tall window has bare table all along the top. In a short one, smaller words keep a message off the playmat.
 */
const IN_THE_CORNER = `
  .shared-tabletop-notice { font-size: 14px; box-sizing: border-box; left: 12px; top: 12px; max-width: calc(30vw - 12px); overflow-wrap: anywhere; }
  @media (max-height: 500px) { .shared-tabletop-notice { font-size: 12px; } }
  @media (max-aspect-ratio: 1/1) { .shared-tabletop-notice { max-width: calc(100vw - 24px); } }
`;

/** A press goes through it, to the card it may lie over once the view has moved. */
function Notice({ children, middle = false }: { children: ReactNode; middle?: boolean }) {
  const style: CSSProperties = {
    position: "fixed",
    ...(middle ? { fontSize: 14, left: "50%", top: "50%", transform: "translate(-50%, -50%)" } : {}),
    pointerEvents: "none",
    padding: "8px 12px",
    background: "var(--deep-space)",
    color: "var(--light-pink)",
    border: "var(--narrow-border) solid var(--dark-pink)",
    fontFamily: "var(--font-chrome)",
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
