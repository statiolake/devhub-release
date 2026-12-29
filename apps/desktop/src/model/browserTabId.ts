/**
 * Which tab of a Workspace's browser, by the number DevHub gives it: it keeps
 * it while it is open and across a restart, wherever it stands in the strip.
 * A tab of the window's layout has no id, only its place (an index).
 */

import { isWhole } from "./wholeNumber.js";
import type { Brand } from "./brand.js";

export type BrowserTabId = Brand<number, "BrowserTabId">;

/** Whether `raw`, kept or from a page, is a tab's number. */
export function isBrowserTabId(raw: unknown): raw is BrowserTabId {
  return isWhole(raw, 1);
}

/** The tab named by its number in writing; undefined: it is no tab's. */
export function browserTabWritten(
  raw: string | undefined,
): BrowserTabId | undefined {
  const id = Number(raw);
  return isBrowserTabId(id) ? id : undefined;
}

/** The number after `last`, or the first. */
export function browserTabAfter(last: number): BrowserTabId {
  return (last + 1) as BrowserTabId;
}
