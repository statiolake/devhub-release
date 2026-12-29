/**
 * What a page's tab wears of the page itself, beside its name: something
 * in it is not saved, and how git has its file. The page's half says it
 * under its page's key (as it registers its status bar items,
 * `statusBar/registry.ts`), the tab strip's owner reads it.
 */

import { Listeners } from "../model/listeners";
import { useSyncExternalStore } from "react";
import type { GitFileState } from "../model/gitChanges";

export interface PageMark {
  /** Something in it is not saved: a dot where its tab's close button is. */
  readonly modified?: boolean;
  /** How git has its file: its name's colour, and a word in its tab's tooltip. */
  readonly git?: GitFileState;
}

const NONE: PageMark = {};
let marks: ReadonlyMap<string, PageMark> = new Map();
const listeners = new Listeners<() => void>();

/** `page`'s mark, replacing the one before; undefined: the page is gone. */
export function markPage(page: string, mark: PageMark | undefined): void {
  const was = marks.get(page) ?? NONE;
  const now = mark ?? NONE;
  if (was.modified === now.modified && was.git === now.git) return;
  const next = new Map(marks);
  if (mark === undefined) next.delete(page);
  else next.set(page, mark);
  marks = next;
  listeners.tell();
}

/** Every page's mark, by its key, as they change. */
export function usePageMarks(): ReadonlyMap<string, PageMark> {
  return useSyncExternalStore(
    (listener) => {
      return listeners.add(listener);
    },
    () => marks,
  );
}
