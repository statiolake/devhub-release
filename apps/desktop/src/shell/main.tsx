/**
 * The window's page, and its entry point: one document drawing every region
 * of the window (`window/ShellDocument.tsx`, `docs/window-and-pages.md`).
 *
 * What the document needs once, whatever it draws, is installed here,
 * outside React, so no remount can drop any of it: the failure handler, the
 * selection guard, the palette and the monospace family (kept current when
 * the settings change), the mouse's side buttons, the lightboxes main is
 * told of, the zoom's badge, the keyboard's layer (`window/keyboard.ts`)
 * and the pointer's watch (`window/arrangement.tsx`).
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installMonoFont, installPalette } from "./appearance";
import { installRootFailureHandler, subscribeToUnhandled } from "./failure";
import { raiseUnlessReported } from "./model/pageModel";
import { installSelectionGuard } from "./selection";
import { installLinkHint } from "./statusBar/linkHint";
import { installDisabledControlGuard } from "./disabledControls";
import { installHistoryButtons } from "./historyButtons";
import { reportLightboxes } from "./conversation/lightboxLayer";
import { installZoomIndicator } from "./zoomIndicator";
import { WINDOW_TITLES } from "../ipc/windowTitles";
import { shellBridge } from "./window/bridge";
import { installKeyboard } from "./window/keyboard";
import {
  installPointerWatch,
  WindowLayoutProvider,
} from "./window/arrangement";
import { ShellDocument } from "./window/ShellDocument";
import { ignoreMonacoCancellations } from "../editor/monaco/load";
// The codicons every surface of the document draws its icons from
// (`docs/design-language.md`, "Icons"): a notice's severity, the Editor's.
import "monaco-editor/features/codicon/register";
import "./styles/tokens.css";
import "./styles/windowBackground.css";
import "./styles/shell.css";
import "./styles/macos.css";
import "./styles/reorder.css";
import "./styles/toast.css";
import "./sidebar/sidebarPage.css";
import "./agents/agentsPage.css";
import "./pane/panePage.css";
import "./picker/picker.css";
import "./pageHost/pageHost.css";
import "./tooltip/tooltipPage.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("the window's page has no #root element");
}

// The Editors' Monaco leaves some of its own cancellations unhandled,
// which are not failures: dropped before the root handler hears them.
ignoreMonacoCancellations(window);
installRootFailureHandler();
// What no one caught, raised once for the whole document.
subscribeToUnhandled((error) => {
  raiseUnlessReported(shellBridge(), error);
});
installSelectionGuard(document);
installLinkHint(document);
installPalette(document);
installMonoFont(document);
// The mouse's side buttons walk the app's history (`historyButtons.ts`);
// the keys for it are main's (`main/shell/historyKeys.ts`).
installHistoryButtons(document, (direction) => {
  void shellBridge().dispatch({ type: "navigate_history", direction });
});
// A disabled control takes no focus from what has the keys.
installDisabledControlGuard(document);
// A lightbox open is closed by Back and Forward, not walked under: main is
// told while one is (`lightboxLayer.ts`).
reportLightboxes(shellBridge());
// The Agent panes' zoom, said for a moment when it changes.
installZoomIndicator(document);
installKeyboard(shellBridge());
installPointerWatch();

// Set, and then ignored: the window's name depends on what is on screen,
// which only main knows (`ipc/windowTitles.ts`).
document.title = WINDOW_TITLES.shell;

// The boundaries are per region (`ShellDocument.tsx`, `PageBoundary.tsx`):
// one region that throws while rendering takes only itself.
createRoot(container).render(
  <StrictMode>
    <WindowLayoutProvider>
      <ShellDocument />
    </WindowLayoutProvider>
  </StrictMode>,
);
