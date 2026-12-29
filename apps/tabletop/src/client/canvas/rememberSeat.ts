const key = (tableSlug: string) => `tabletop.seat.${tableSlug}`;

/**
 * Whose seat this tab plays. The table link brings it as `?seat=`; the tab keeps it across reloads,
 * and it leaves the address bar, so a copied address can't make someone else act as this player.
 * Undefined for a visitor, who watches.
 */
export function rememberSeat(tableSlug: string, { location, history, sessionStorage }: Pick<Window, "location" | "history" | "sessionStorage"> = window): string | undefined {
  const url = new URL(location.href);
  if (url.searchParams.has("seat")) {
    const seatId = url.searchParams.get("seat");
    if (seatId) sessionStorage.setItem(key(tableSlug), seatId);
    url.searchParams.delete("seat");
    history.replaceState(history.state, "", url);
  }
  return sessionStorage.getItem(key(tableSlug)) ?? undefined;
}
