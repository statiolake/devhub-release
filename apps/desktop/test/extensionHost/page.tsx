/**
 * One extension's page alone in a document, for
 * `extension-host-under-electron.mjs`: drawn as the window's document draws
 * a page page (`ExtensionPageFrame` on its Workspace's region instance, 1),
 * on the test preload's stand-in for the window's bridge
 * (`page-host-preload.cjs`), in the Editor's theme the window's document wears.
 * The page is the query's `page` (its repository) and `title`.
 */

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
const repository = query.get("page");
if (repository === null) throw new Error("the test document names no page");
installRootFailureHandler();
subscribeToUnhandled((error) => {
  if (error.reported !== true) shellBridge().raiseFailure(error);
});
installPalette(document);
// The Editor's theme, worn by the document as the window's is
// (`ShellDocument`): a side page's code and diff views wear it.
shellBridge().onEditorTheme((wire) => {
  wearEditorTheme(wire, document);
});

createRoot(root).render(
  <StrictMode>
    <PageBoundary>
      <StatusPage.Provider value={`page:test:extension:${repository}`}>
        {/* Its notices, drawn in this document for the run to read and
            press, as the window's says them as DevHub's notices. */}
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
