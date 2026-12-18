/**
 * A browser page's overlay, and its entry point (`main/browser/tabViews.ts`,
 * rule e): DevHub's own page, laid by main over a browser page in boxes,
 * transparent but for what it draws. The palette it was served wearing,
 * the root failure handler, one page boundary. See `PageOverlayApp`.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PageOverlayApp } from "./PageOverlayApp";
import { createPageOverlayClient } from "./client";
import { installPalette } from "../shell/appearance";
import { installRootFailureHandler } from "../shell/failure";
import { PageBoundary } from "../shell/PageBoundary";

const container = document.getElementById("root");
if (!container) {
  throw new Error("a page's overlay has no #root element");
}

installRootFailureHandler();
installPalette(document);

createRoot(container).render(
  <StrictMode>
    <PageBoundary>
      <PageOverlayApp client={createPageOverlayClient()} />
    </PageBoundary>
  </StrictMode>,
);
