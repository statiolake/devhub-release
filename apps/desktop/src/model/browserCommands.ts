/**
 * What a browser pane's commands (`BrowserCommandId`, `model/commands.ts`)
 * can do now, said once: main's chord resolver asks it of the tab in front
 * of the Workspace's browser (`CommandGround.browser`), so the keys and
 * the command line agree, and a pane's toolbar asks it of its own tab
 * (`shell/pageHost/BrowserPage.tsx`), so a button is disabled exactly when
 * its command would do nothing.
 */

import { isOneOf } from "./oneOf.js";
import type { ShownTab, ShownBrowser } from "./browserStates.js";
import type { BrowserTabId } from "./browserTabId.js";
import { isWebUrl } from "./outsideLinks.js";
import { isBlankTab } from "./browserAddress.js";
import { pageOutside } from "./outsideLinks.js";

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
  "browser_clear_site_data",
  "browser_zoom_in",
  "browser_zoom_out",
  "browser_zoom_reset",
] as const;

export type BrowserCommandId = (typeof BROWSER_COMMANDS)[number];

/** Whether a command id is one of a browser pane's. */
export function isBrowserCommand(id: string): id is BrowserCommandId {
  return isOneOf(BROWSER_COMMANDS, id);
}

/** A tab of a Workspace's browser by its number; none: it is closed, or opening again. */
export function shownTab(
  browser: ShownBrowser,
  id: BrowserTabId | undefined,
): ShownTab | undefined {
  return browser.tabs.find((tab) => tab.id === id);
}

/** The tab in front of a Workspace's browser: what its keys and the command line act on. */
export function tabInFront(browser: ShownBrowser): ShownTab | undefined {
  return shownTab(browser, browser.activeTab);
}

/** Whether an Agent operates the tab's page, which then takes nothing of the person's. */
export function isOperated(tab: ShownTab): boolean {
  return tab.actor !== undefined;
}

/** Whether the tab shows a web page (an element of it can be commented on). */
function webPage(tab: ShownTab): boolean {
  return isWebUrl(tab.url);
}

/** Whether a tab's page has yet to come: not loaded since the last run, or its first one still loading. */
export function pageToCome(tab: ShownTab): boolean {
  return tab.unloaded === true || tab.awaited === true;
}

/** Whether the find bar can search the tab: its page is on screen, and the person's. */
export function findable(tab: ShownTab): boolean {
  return (
    tab.problem === undefined &&
    !pageToCome(tab) &&
    !isOperated(tab) &&
    !isBlankTab(tab.url)
  );
}

/**
 * Whether `command` would do something now on `tab` of `browser`: the tab in
 * front for a key and the command line (`tabInFront`), a pane's own for its
 * toolbar. None when it has no tab: a new tab is made without one, every
 * other act is on it. What acts on the page waits for the take-over while an
 * Agent operates it (`actor`).
 */
export function browserCommandAvailable(
  command: BrowserCommandId,
  browser: ShownBrowser | undefined,
  tab: ShownTab | undefined,
): boolean {
  switch (command) {
    case "browser_new_tab":
    case "browser_new_secret_tab":
    case "browser_new_full_session_tab":
      return true;
  }
  if (browser === undefined || tab === undefined) return false;
  const operated = isOperated(tab);
  const picking = browser.comments?.picking === true;
  switch (command) {
    case "browser_back":
      return !operated && tab.canGoBack;
    case "browser_forward":
      return !operated && tab.canGoForward;
    case "browser_reload":
    case "browser_focus_address":
      return !operated;
    case "browser_stop":
      return picking || (!operated && tab.loading);
    case "browser_pick_element":
      return picking || (!operated && webPage(tab));
    case "browser_clear_site_data":
      return !operated && tab.unloaded !== true && webPage(tab);
    case "browser_open_in_system_browser":
      return pageOutside(tab.url, tab.container).kind !== "refused";
    case "browser_next_tab":
    case "browser_previous_tab":
      return browser.tabs.length > 1;
    case "browser_close_tab":
    case "browser_zoom_in":
    case "browser_zoom_out":
    case "browser_zoom_reset":
      return true;
  }
}
