/**
 * The Token Manager window's page, and its entry point.
 *
 * Its own entry, like Settings (`settings/main.tsx`): the palette it was
 * served wearing, the selection guard, the root failure handler, one page
 * boundary. See `TokenManagerApp` for what it draws.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TokenManagerApp } from "./TokenManagerApp";
import { createTokenManagerClient } from "./client";
import { installRoleKeys } from "../shell/accessibility/roleKeys";
import { installPalette } from "../shell/appearance";
import { installRootFailureHandler } from "../shell/failure";
import { PageBoundary } from "../shell/PageBoundary";
import { installSelectionGuard } from "../shell/selection";
import { installWindowKey } from "../shell/windowKey";
import { WINDOW_TITLES } from "../model/windowTitles";

const container = document.getElementById("root");
if (!container) {
  throw new Error("the Token Manager page has no #root element");
}

installRootFailureHandler();
installSelectionGuard(document);
installRoleKeys(document);
installPalette(document);
installWindowKey(document);
document.title = WINDOW_TITLES.tokenManager;

createRoot(container).render(
  <StrictMode>
    <PageBoundary>
      <TokenManagerApp client={createTokenManagerClient()} />
    </PageBoundary>
  </StrictMode>,
);
