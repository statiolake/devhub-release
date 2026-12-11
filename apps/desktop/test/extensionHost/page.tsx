/**
 * One right area alone in a document, for
 * `extension-host-under-electron.mjs`: drawn as the window's document draws
 * a side region (`SideApp`, instance 1), on the test preload's stand-in for
 * the window's bridge (`side-preload.cjs`).
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installPalette } from "../../src/shell/appearance";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
} from "../../src/shell/failure";
import { PageBoundary } from "../../src/shell/PageBoundary";
import { shellBridge } from "../../src/shell/window/bridge";
import { SideApp } from "../../src/shell/side/SideApp";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/side/side.css";

const root = document.getElementById("root");
if (root === null) throw new Error("the right area's test page has no #root");
installRootFailureHandler();
subscribeToUnhandled((error) => {
  if (error.reported !== true) shellBridge().raiseFailure(error);
});
installPalette(document);

createRoot(root).render(
  <StrictMode>
    <PageBoundary>
      <SideApp instance={1} slot={() => undefined} />
    </PageBoundary>
  </StrictMode>,
);
