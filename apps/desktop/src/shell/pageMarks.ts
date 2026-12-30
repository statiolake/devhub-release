/**
 * What a page's tab wears of the page itself, beside its name. The page's half
 * says it under its page's key, the tab strip's owner reads it.
 */

import { Listeners } from "../model/listeners";
import { useSyncExternalStore } from "react";
import type { GitFileState } from "../model/gitChanges";

export interface PageMark {
  /** A dot where its tab's close button is. */
  readonly modified?: boolean;
  /** Its name's colour, and a word in its tab's tooltip. */
  readonly git?: GitFileState;
  /** An extension's own (`page.setBadge`), as it is drawn. */
  readonly badge?: string;
}

const NONE: PageMark = {};
let marks: ReadonlyMap<string, PageMark> = new Map();
const listeners = new Listeners<() => void>();

/** Replaces the mark before; undefined: the page is gone. */
export function markPage(page: string, mark: PageMark | undefined): void {
  const was = marks.get(page) ?? NONE;
  const now = mark ?? NONE;
  if (
    was.modified === now.modified &&
    was.git === now.git &&
    was.badge === now.badge
  )
    return;
  const next = new Map(marks);
  if (mark === undefined) next.delete(page);
  else next.set(page, mark);
  marks = next;
  listeners.tell();
}

export function usePageMarks(): ReadonlyMap<string, PageMark> {
  return useSyncExternalStore(
    (listener) => {
      return listeners.add(listener);
    },
    () => marks,
  );
}
