/**
 * One extension's page alone in a document, for
 * `extension-host-under-electron.mjs`, drawn as the window's document draws it,
 * on the test preload's stand-in for the window's bridge
 * (`page-host-preload.cjs`). The query names the page (its repository) and its
 * `title`.
 */

import type { ExtensionKey } from "../../src/model/extensionKey";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { wearEditorTheme } from "../../src/editor/monaco/theme";
import { installPalette } from "../../src/shell/appearance";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
} from "../../src/shell/failure";
import { PageBoundary } from "../../src/shell/PageBoundary";
import { shellBridge } from "../../src/shell/window/bridge";
import { ExtensionPageFrame } from "../../src/shell/pageHost/PageHostPages";
import { PageHostProvider } from "../../src/shell/pageHost/pageHostBridge";
import { PageNoticesHere } from "../../src/shell/pageNotices/PageNoticesHere";
import { StatusPage } from "../../src/shell/statusBar/registry";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/pageHost/pageHost.css";
import "../../src/shell/pane/panePage.css";

const root = document.getElementById("root");
if (root === null) throw new Error("the page's test document has no #root");
const query = new URLSearchParams(location.search);
const repository = query.get("page") as ExtensionKey | null;
if (repository === null) throw new Error("the test document names no page");
installRootFailureHandler();
subscribeToUnhandled((error) => {
  if (error.reported !== true) shellBridge().raiseFailure(error);
});
installPalette(document);
// As the window's document does (`ShellDocument`).
shellBridge().onEditorTheme((wire) => {
  wearEditorTheme(wire, document);
});

createRoot(root).render(
  <StrictMode>
    <PageBoundary>
      <StatusPage.Provider value={`page:test:extension:${repository}`}>
        {/* Its notices drawn in this document, for the run to read and
            press: the window's says them as DevHub's notices. */}
        <PageNoticesHere>
          <div className="pane-page">
            <PageHostProvider instance={1}>
              <ExtensionPageFrame
                repository={repository}
                title={query.get("title") ?? repository}
                visible
              />
            </PageHostProvider>
          </div>
        </PageNoticesHere>
      </StatusPage.Provider>
    </PageBoundary>
  </StrictMode>,
);
