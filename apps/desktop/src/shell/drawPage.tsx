/**
 * A page of DevHub's drawn: what every page installs outside React, so no
 * remount can drop any of it, and the one boundary around what it draws (the
 * only catch React can reach: `PageBoundary.tsx`). The shell's own page has
 * more of each (`main.tsx`), and a phone's page is another's (`web/main.tsx`).
 */

import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { installRoleKeys } from "./accessibility/roleKeys";
import { installPalette } from "./appearance";
import { installRootFailureHandler } from "./failure";
import { PageBoundary } from "./PageBoundary";
import { pageRoot } from "./pageRoot";
import { installSelectionGuard } from "./selection";
import { installWindowKey } from "./windowKey";

export function drawPage(content: ReactNode): void {
  const root = pageRoot();
  installRootFailureHandler();
  // Served wearing it: this keeps it current as the theme changes.
  installPalette(document);
  createRoot(root).render(
    <StrictMode>
      <PageBoundary>{content}</PageBoundary>
    </StrictMode>,
  );
}

/**
 * The page of a window of its own (Settings, the Task Manager, the Token
 * Manager). Electron gives a window its page's title, so main's name for it
 * lasts only until this: `title` is the same one (`WINDOW_TITLES`).
 */
export function drawWindowPage(title: string, content: ReactNode): void {
  installSelectionGuard(document);
  installRoleKeys(document);
  installWindowKey(document);
  document.title = title;
  drawPage(content);
}
