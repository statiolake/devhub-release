/**
 * What a browser pane's commands (`BrowserCommandId`, `model/commands.ts`)
 * can do now, said once: main's chord resolver asks it of the page in
 * front of the Workspace's browser (`AppSnapshotWire.browserPage`), so the
 * keys and the command line agree, and the pane's toolbar asks it of the
 * same page as its chrome says it (`shell/pageHost/BrowserPage.tsx`), so a
 * button is disabled exactly when its command would do nothing.
 */

import type { BrowserChromeWire } from "../ipc/contract.js";

/**
 * The acts of a browser pane, each a command of the registry
 * (`model/commands.ts`, `docs/browser.md` "Keys"): on the page in front of
 * the Workspace's browser, the one its toolbar acts on, with the keys a
 * browser has for them over the page and its pane's chrome.
 */
export const BROWSER_COMMANDS = [
  "browser_back",
  "browser_forward",
  "browser_reload",
  "browser_stop",
  "browser_focus_address",
  "browser_pick_element",
  "browser_new_tab",
  "browser_new_secret_tab",
  "browser_new_full_session_tab",
  "browser_close_tab",
  "browser_next_tab",
  "browser_previous_tab",
  "browser_open_in_system_browser",
  "browser_zoom_in",
  "browser_zoom_out",
  "browser_zoom_reset",
] as const;

export type BrowserCommandId = (typeof BROWSER_COMMANDS)[number];

/** Whether a command id is one of a browser pane's. */
export function isBrowserCommand(id: string): id is BrowserCommandId {
  return (BROWSER_COMMANDS as readonly string[]).includes(id);
}

/** The page in front of a Workspace's browser, as far as its commands ask. */
export interface BrowserPageFacts {
  /** What it shows: `""` or `about:…` for a blank tab. */
  readonly url: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** An Agent operates it: what acts on the page waits for the take-over. */
  readonly operated: boolean;
  /** An element of it is being picked to comment on. */
  readonly picking: boolean;
  /** How many tabs the browser has. */
  readonly tabs: number;
}

/** Whether the page is a web page (an element of it can be commented on). */
function webPage(page: BrowserPageFacts): boolean {
  return /^https?:\/\//iu.test(page.url);
}

/** Whether it shows a page at all (not a blank tab). */
function showsPage(page: BrowserPageFacts): boolean {
  return page.url !== "" && !page.url.startsWith("about:");
}

/**
 * Whether `command` would do something now. `page` is the page in front of
 * the Workspace's browser, none when it has no tab: a new tab is made
 * without one, every other act is on it.
 */
export function browserCommandAvailable(
  command: BrowserCommandId,
  page: BrowserPageFacts | undefined,
): boolean {
  switch (command) {
    case "browser_new_tab":
    case "browser_new_secret_tab":
    case "browser_new_full_session_tab":
      return true;
  }
  if (page === undefined) return false;
  switch (command) {
    case "browser_back":
      return !page.operated && page.canGoBack;
    case "browser_forward":
      return !page.operated && page.canGoForward;
    case "browser_reload":
    case "browser_focus_address":
      return !page.operated;
    case "browser_stop":
      return page.picking || (!page.operated && page.loading);
    case "browser_pick_element":
      return page.picking || (!page.operated && webPage(page));
    case "browser_open_in_system_browser":
      return showsPage(page);
    case "browser_next_tab":
    case "browser_previous_tab":
      return page.tabs > 1;
    case "browser_close_tab":
    case "browser_zoom_in":
    case "browser_zoom_out":
    case "browser_zoom_reset":
      return true;
  }
}

/** The facts of the page a browser's chrome draws in front (`BrowserChromeWire`). */
export function browserPageFacts(chrome: BrowserChromeWire): BrowserPageFacts {
  return {
    url: chrome.url,
    loading: chrome.loading,
    canGoBack: chrome.canGoBack,
    canGoForward: chrome.canGoForward,
    operated: chrome.operated,
    picking: chrome.comments?.picking === true,
    tabs: chrome.tabs.length,
  };
}
