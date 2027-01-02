import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Card } from "../../shared/sharedTabletop/table";
import { menuItems, type MenuItem } from "./menuItems";
import { cardOnScreen, lineToTheCard, menuSpot, type Box, type Line } from "./menuSpot";
import type { OpenMenu } from "./useCardMenu";

interface Props extends OpenMenu {
  choose(item: MenuItem, seen: Card): void;
  close(): void;
}

/** What a player can do to a card, over the card, where they pointed. Its item in focus is the lit one, by mouse or by keyboard. */
export function CardMenu({ card, pointer, view, choose, close }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  /** What the player meant when they pressed. The card can change before they let go. */
  const pressed = useRef<{ item: MenuItem; card: Card }>(undefined);
  const [box, setBox] = useState<Box>();
  const items = menuItems(card);
  const onScreen = cardOnScreen(card, view);
  const line = box && lineToTheCard(box, onScreen);

  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = panel.current!;
    setBox({ ...menuSpot(pointer, { w, h }, { w: window.innerWidth, h: window.innerHeight }, onScreen), w, h });
  }, [pointer]);

  useLayoutEffect(() => {
    const before = document.activeElement;
    buttons()[0].focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  // Another player turned the card over, and the lit item went with it.
  useLayoutEffect(() => {
    if (!panel.current!.contains(document.activeElement)) buttons()[0].focus();
  }, [items.length]);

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
    <>
      {line && <LineToTheCard {...line} />}
      <div
        ref={panel}
        className="card-menu"
        role="menu"
        aria-label={card.faceDown ? "Face-down card" : card.cardName}
        style={{ left: box?.left ?? 0, top: box?.top ?? 0 }}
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
          .card-menu button { padding: 8px 12px; border: none; border-radius: 0; background: transparent; color: var(--light-pink); font-family: var(--font-chrome); font-size: 14px; text-align: left; white-space: nowrap; cursor: pointer; }
          .card-menu button:focus { background: var(--light-pink); color: var(--deep-space); }
          .card-menu button:focus-visible { outline: 3px solid var(--light-pink); outline-offset: 3px; }
        `}</style>
      </div>
    </>
  );
}

/** Round dots, from the middle of the card to under the menu. */
const LineToTheCard = ({ to, from }: Line) => (
  <svg data-testid="menu-line" aria-hidden style={{ position: "fixed", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
    {[
      { stroke: "var(--deep-space)", strokeWidth: 10 },
      { stroke: "var(--light-pink)", strokeWidth: 6 },
    ].map((dots) => (
      <line key={dots.stroke} {...dots} x1={to.x} y1={to.y} x2={from.x} y2={from.y} strokeLinecap="round" strokeDasharray="0 13" />
    ))}
  </svg>
);
