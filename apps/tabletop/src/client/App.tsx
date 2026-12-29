import React from "react";
import { TablePage } from "./TablePage";
import { CanvasPage } from "./canvas/CanvasPage";

export function App() {
  const path = window.location.pathname;
  const tableMatch = path.match(/^\/t\/([^/]+)$/);
  if (tableMatch) {
    return <TablePage tableSlug={decodeURIComponent(tableMatch[1])} />;
  }
  const canvasMatch = path.match(/^\/canvas\/([^/]+)$/);
  if (canvasMatch) {
    return <CanvasPage tableSlug={decodeURIComponent(canvasMatch[1])} />;
  }
  return null;
}
