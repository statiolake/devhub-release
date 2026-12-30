/**
 * The window's page, which its entry (`start.ts`) reads: one document drawing
 * every region of the window (`window/ShellDocument.tsx`).
 *
 * It is read while main still starts, and asks main for nothing until main says
 * that everything it will ask of is there (`started`): the one place of the
 * document that waits for the start.
 */

import { aboutOf } from "./window/pageAbout";
import { pageRoot } from "./pageRoot";
import "./perfRecorder";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installMonoFont, installPalette } from "./appearance";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
  raise,
} from "./failure";
import { documentModel } from "./model/documentModel";
import { installSelectionGuard } from "./selection";
import { installWindowKey } from "./windowKey";
import { installLinkHint } from "./statusBar/linkHint";
import { installDisabledControlGuard } from "./disabledControls";
import { installRoleKeys } from "./accessibility/roleKeys";
import { installHistoryButtons } from "./historyButtons";
import { reportLightboxes } from "./conversation/lightboxLayer";
import { installZoomIndicator } from "./zoomIndicator";
import { WINDOW_TITLES } from "../model/windowTitles";
import { shellBridge } from "./window/bridge";
import { tellCompositions } from "./window/byItself";
import { installPageKeyboard, regionUnder } from "./window/keyboard";
import { installFinds } from "./find/finds";
import { installQuestions } from "./window/questionHere";
import { installLinkRest } from "./statusBar/linkRest";
import { installPointerWatch } from "./window/arrangement";
import { startupMark } from "./startupMarks";
import { ShellDocument } from "./window/ShellDocument";
import { WindowKeys } from "./model/keysByLine";
import { connectPageNotices } from "./pageNotices/registry";
import { ignoreMonacoCancellations } from "../editor/monaco/load";
import "./styles/shell.css";
import "./styles/macos.css";
import "./styles/overControl.css";
import "./styles/reorder.css";
import "./styles/toast.css";
import "./sidebar/sidebarPage.css";
import "./agents/agentsPage.css";
import "./pane/panePage.css";
import "./picker/picker.css";
import "./pageHost/pageHost.css";
import "./tooltip/tooltipPage.css";

const container = pageRoot();

startupMark("page:read");
await shellBridge().started();
startupMark("page:asks");

// Before the root handler, which must not hear them (`monaco/load.ts`).
ignoreMonacoCancellations(window);
installRootFailureHandler();
subscribeToUnhandled((error) => {
  raise(shellBridge(), error);
});
connectPageNotices(shellBridge(), aboutOf);
installSelectionGuard(document);
installLinkHint(document);
installLinkRest((url, source) => {
  shellBridge().linkRested(url, source.kind === "tab" ? source.tab : undefined);
});
installPalette(document);
installWindowKey(document);
installMonoFont(document);
installHistoryButtons(document, (direction, over) => {
  shellBridge().walkHistory({ direction, ...regionUnder(over) });
});
installDisabledControlGuard(document);
installRoleKeys(document);
reportLightboxes(shellBridge());
installZoomIndicator(document);
installPageKeyboard({
  onBrowserPageFocus: (listener) => shellBridge().onBrowserPageFocus(listener),
  documentTookKeys: () => {
    shellBridge().documentTookKeys();
  },
  contentFocused: (focus) => {
    shellBridge().contentFocused(focus);
  },
  keyboardLanded: (sequence) => {
    shellBridge().keyboardLanded(sequence);
  },
  keyboardChecked: (check) => {
    shellBridge().keyboardChecked(check);
  },
  onPlaceKeyboard: (listener) => {
    const model = documentModel();
    return model.subscribe(["placement"], () => {
      const placed = model.get().placement;
      if (placed !== undefined) listener(placed);
    });
  },
});
tellCompositions(shellBridge());
installFinds(shellBridge());
installQuestions(shellBridge());
installPointerWatch();

// Set, and then ignored: the window's name depends on what is on screen,
// which only main knows (`model/windowTitles.ts`).
document.title = WINDOW_TITLES.shell;

createRoot(container).render(
  <StrictMode>
    <WindowKeys>
      <ShellDocument />
    </WindowKeys>
  </StrictMode>,
);
