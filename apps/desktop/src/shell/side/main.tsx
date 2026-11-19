/**
 * The `side` page's entry point: a Workspace's right area beside a full
 * Agent — its tab strip (ターミナル, ブラウザ), its browser's tabs and
 * toolbar, and what the browser says. One page per Workspace, named by its
 * fragment (`side.html#<workspace id>`). See `SideApp`.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installPalette } from "../appearance";
import { installRootFailureHandler } from "../failure";
import { PageBoundary } from "../PageBoundary";
import { installSelectionGuard } from "../selection";
import { WINDOW_TITLES } from "../../ipc/windowTitles";
import { SideApp } from "./SideApp";
import "../styles/tokens.css";
import "../styles/macos.css";
import "./side.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("the side page has no #root element");
}

installRootFailureHandler();
installSelectionGuard(document);
installPalette(document);

document.title = WINDOW_TITLES.side;

createRoot(container).render(
  <StrictMode>
    <PageBoundary>
      <SideApp />
    </PageBoundary>
  </StrictMode>,
);
