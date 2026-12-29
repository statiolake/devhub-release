/**
 * A browser tab's Back and Forward as they are kept while the tab is not
 * there (closed, or DevHub not running): the web addresses, and which of
 * them it was on. Addresses alone, never what was typed in a page nor how
 * far it was scrolled: going back to one fetches it again.
 */

import { isRecord } from "./record.js";
import { isWebUrl } from "./outsideLinks.js";

/** How many pages one tab keeps, as Chromium's own history. */
const MOST = 50;

export interface BrowserTrail {
  readonly urls: readonly string[];
  /** The index in `urls` of the page the tab was on. */
  readonly at: number;
}

const isWeb = (url: unknown): url is string =>
  typeof url === "string" && isWebUrl(url);

/**
 * The trail of a tab on `shown` whose history is `urls`, at `at`. A page
 * asked for that has not come yet is the one after `at`, as it will be.
 * Undefined: nothing to go back or forward to.
 */
export function trailOf(
  urls: readonly string[],
  at: number,
  shown: string,
): BrowserTrail | undefined {
  if (!isWeb(shown)) return undefined;
  const coming = urls[at] !== shown;
  const behind = urls
    .slice(0, coming ? at + 1 : at)
    .filter(isWeb)
    .slice(1 - MOST);
  const ahead = coming
    ? []
    : urls
        .slice(at + 1)
        .filter(isWeb)
        .slice(0, MOST - 1 - behind.length);
  return behind.length + ahead.length === 0
    ? undefined
    : { urls: [...behind, shown, ...ahead], at: behind.length };
}

/** One read back from a file; undefined for anything else. */
export function readTrail(value: unknown): BrowserTrail | undefined {
  if (!isRecord(value)) return undefined;
  const { urls, at } = value as { urls?: unknown; at?: unknown };
  if (!Array.isArray(urls) || !urls.every(isWeb) || typeof at !== "number")
    return undefined;
  const shown = urls[at];
  return shown === undefined ? undefined : trailOf(urls, at, shown);
}
