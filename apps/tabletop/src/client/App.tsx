import React from "react";
import { TablePage } from "./TablePage";
import { SharedTabletopPage } from "./sharedTabletop/SharedTabletopPage";

export function App() {
  const path = window.location.pathname;
  const tableMatch = path.match(/^\/t\/([^/]+)$/);
  if (tableMatch) {
    return <TablePage tableSlug={decodeURIComponent(tableMatch[1])} />;
  }
  const sharedTabletopMatch = path.match(/^\/tt\/([^/]+)$/);
  if (sharedTabletopMatch) {
    return <SharedTabletopPage tableSlug={decodeURIComponent(sharedTabletopMatch[1])} />;
  }
  return null;
}
