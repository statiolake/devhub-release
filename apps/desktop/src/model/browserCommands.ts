/**
 * What a browser pane's commands can do now, said once: main's chord resolver
 * asks it of the tab in front of the Workspace's browser
 * (`CommandGround.browser`), so the keys and the command line agree, and a
 * pane's toolbar asks it of its own tab (`shell/pageHost/BrowserPage.tsx`), so
 * a button is disabled exactly when its command would do nothing.
 */

import { isOneOf } from "./oneOf.js";
import type { ShownTab, ShownBrowser } from "./browserStates.js";
import type { PageId } from "./ids.js";
import { isWebUrl, pageOutside } from "./outsideLinks.js";
import { isBlankTab } from "./browserAddress.js";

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
  "browser_toggle_mute",
  "browser_clear_site_data",
  "browser_zoom_in",
  "browser_zoom_out",
  "browser_zoom_reset",
] as const;

export type BrowserCommandId = (typeof BROWSER_COMMANDS)[number];

export function isBrowserCommand(id: string): id is BrowserCommandId {
  return isOneOf(BROWSER_COMMANDS, id);
}

/** Undefined: it is closed, or opening again. */
export function shownTab(
  browser: ShownBrowser,
  pageId: PageId | undefined,
): ShownTab | undefined {
  return browser.tabs.find((tab) => tab.pageId === pageId);
}

/** The tab in front of a Workspace's browser: what its keys and the command line act on. */
export function tabInFront(browser: ShownBrowser): ShownTab | undefined {
  return shownTab(browser, browser.frontId);
}

/** Its page then takes nothing of the person's. */
export function isOperated(tab: ShownTab): boolean {
  return tab.actor !== undefined;
}

function webPage(tab: ShownTab): boolean {
  return isWebUrl(tab.url);
}

/** Whether a tab's page has yet to come: not loaded since the last run, or its first one still loading. */
export function pageToCome(tab: ShownTab): boolean {
  return tab.unloaded === true || tab.awaited === true;
}

export function findable(tab: ShownTab): boolean {
  return (
    tab.problem === undefined &&
    !pageToCome(tab) &&
    !isOperated(tab) &&
    !isBlankTab(tab.url)
  );
}

/**
 * Whether `command` would do something now on `tab` of `browser`. What acts on
 * the page waits for the take-over while an Agent operates it.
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
    case "browser_toggle_mute":
    case "browser_zoom_in":
    case "browser_zoom_out":
    case "browser_zoom_reset":
      return true;
  }
}
