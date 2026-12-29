/** The id DevHub gives a page (a pane's): made and told here. */

import type { WorkspaceId } from "./ids.js";
import type { Brand } from "./brand.js";
import { idWritten } from "./ids.js";

export type PageId = Brand<string, "PageId">;

/** How many letters and digits follow the `r` of a page's id. */
export const PAGE_ID_LETTERS = 8;

/** Whether `raw` is a page's id: `r` and `PAGE_ID_LETTERS` of `a-z0-9`. */
export function isPageId(raw: string): raw is PageId {
  return raw.length === 1 + PAGE_ID_LETTERS && /^r[a-z0-9]+$/u.test(raw);
}

/**
 * The id a page was given, as DevHub wrote it somewhere (a layout on disk, a
 * PTY's mark), of whatever form it gave one then; undefined: no id at all.
 */
export function pageIdWritten(raw: unknown): PageId | undefined {
  return idWritten<PageId>(raw);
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
  for (let i = 0; i < PAGE_ID_LETTERS; i++)
    id += letters[Math.floor(random() * letters.length)];
  return pageId(id);
}

/** A pane, and the Workspace it is in. */
export interface PaneOfWorkspace {
  readonly workspaceId: WorkspaceId;
  readonly pane: PageId;
}
