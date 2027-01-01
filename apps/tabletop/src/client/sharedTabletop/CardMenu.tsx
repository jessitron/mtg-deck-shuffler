import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Card, Point } from "../../shared/sharedTabletop/table";
import { menuItems, menuSpot, type MenuItem } from "./menuItems";

interface Props {
  card: Card;
  /** On screen. */
  pointer: Point;
  choose(item: MenuItem, seen: Card): void;
  close(): void;
}

/** What a player can do to a card, where they pointed. Its item in focus is the lit one, by mouse or by keyboard. */
export function CardMenu({ card, pointer, choose, close }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  /** What the player meant when they pressed. The card can change before they let go. */
  const pressed = useRef<{ item: MenuItem; card: Card }>(undefined);
  const [spot, setSpot] = useState({ left: 0, top: 0 });
  const items = menuItems(card);

  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = panel.current!;
    setSpot(menuSpot(pointer, { w, h }, { w: window.innerWidth, h: window.innerHeight }));
  }, [pointer]);

  useLayoutEffect(() => {
    const before = document.activeElement;
    buttons()[0].focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  useEffect(() => {
    const menu = panel.current!;
    const onPress = (e: PointerEvent) => !menu.contains(e.target as Node) && close();
    const onWheel = (e: WheelEvent) => {
      // A pinch would zoom the whole page.
      e.preventDefault();
      close();
    };
    window.addEventListener("pointerdown", onPress);
    menu.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("pointerdown", onPress);
      menu.removeEventListener("wheel", onWheel);
    };
  }, [close]);

  const buttons = () => [...panel.current!.querySelectorAll("button")];

  function onKeyDown(e: KeyboardEvent) {
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const goTo: Record<string, number> = { ArrowDown: (at + 1) % all.length, ArrowUp: (at <= 0 ? all.length : at) - 1, Home: 0, End: all.length - 1 };
    if (e.key in goTo) all[goTo[e.key]].focus();
    else if ((e.key === "Enter" || e.key === " ") && at >= 0) choose(items[at], card);
    else if (e.key === "Escape" || e.key === "Tab") close();
    else return;
    e.preventDefault();
  }

  /** Only a press that began here chooses: not the finger that comes up after it opened the menu. An assistive click has no press. */
  function onClick(e: MouseEvent, item: MenuItem) {
    const meant = e.detail === 0 ? { item, card } : pressed.current;
    if (meant) choose(meant.item, meant.card);
  }

  return (
    <div
      ref={panel}
      className="card-menu"
      role="menu"
      aria-label={card.faceDown ? "Face-down card" : card.cardName}
      style={spot}
      onKeyDown={onKeyDown}
      // A press between the items would take the focus, and the keys would do nothing.
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onPointerMove={(e) => e.currentTarget.focus()}
          onPointerDown={(e) => void (pressed.current = e.button === 0 ? { item, card } : undefined)}
          onClick={(e) => onClick(e, item)}
        >
          {item.label}
        </button>
      ))}
      <style>{`
        .card-menu { position: fixed; display: flex; flex-direction: column; gap: 6px; padding: 10px; background: var(--deep-space); border: var(--narrow-border) solid var(--dark-pink); touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
        .card-menu button { padding: 8px 12px; border: none; border-radius: var(--radius-soft); background: transparent; color: var(--light-pink); font-family: var(--font-chrome); font-size: 14px; text-align: left; white-space: nowrap; cursor: pointer; }
        .card-menu button:focus { background: var(--light-pink); color: var(--deep-space); }
        .card-menu button:focus-visible { outline: 3px solid var(--light-pink); outline-offset: 3px; }
      `}</style>
    </div>
  );
}
