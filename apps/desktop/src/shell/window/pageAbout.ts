/**
 * Which page each page key of the window's document is (`StatusPage`,
 * `regionKey`): a key says that two are one page and is never read apart, so
 * what makes one says here which page it made it for, and a notice of the
 * page goes to main with it (`PageNoticeSaidWire.about`).
 */

import type { PageAbout } from "../../ipc/pageNotices";

const known = new Map<string, PageAbout>();

/** `key`, which is page `about`'s. */
export function keyedPage(key: string, about: PageAbout): string {
  known.set(key, about);
  return key;
}

/** The page of `key`; undefined: a region of the window's own, or a window's. */
export function aboutOf(key: string): PageAbout | undefined {
  return known.get(key);
}
