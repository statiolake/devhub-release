/** The id DevHub gives a page (a pane's): made and told here. */

import type { Brand } from "./brand.js";

export type PageId = Brand<string, "PageId">;

/** Whether `raw` is a page's id: `r` and eight of `a-z0-9`. */
export function isPageId(raw: string): raw is PageId {
  return /^r[a-z0-9]{8}$/u.test(raw);
}

export function pageId(raw: string): PageId {
  if (!isPageId(raw))
    throw new Error(`DevHub bug: ${JSON.stringify(raw)} is no page's id`);
  return raw;
}

/** A new page's id. */
export function mintPageId(random: () => number = Math.random): PageId {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "r";
  for (let i = 0; i < 8; i++)
    id += letters[Math.floor(random() * letters.length)];
  return pageId(id);
}
