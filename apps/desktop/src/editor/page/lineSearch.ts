/**
 * A `/` `?` line as it is typed (`editor.incremental_search`): what it
 * finds is drawn and revealed, and counted for the line's field (`3/17`,
 * `0/0`, as VS Code's find widget). The one rule for every search line
 * (`CommandLine.tsx`): the Editor's windows (`lineOwner.ts`), a
 * code view's (`extensionPage/viewKeys.ts`) and the file tree's
 * (`fileTree/tree.ts`, through `matchNote`) alike.
 */

import {
  typedSearchCount,
  showIncsearch,
  type HighlightHost,
} from "../core/actions/highlight";
import type { Pos } from "../core/types";
import type { monaco } from "../monaco/load";
import type { MonacoView } from "../monaco/view";
import type { LineNote } from "./CommandLine";

export function previewLineSearch(
  host: HighlightHost,
  reveal: (pos: Pos) => void,
  kind: "/" | "?",
  text: string,
  head: Pos,
): LineNote | undefined {
  const start = showIncsearch(host, text, kind, head);
  if (start) reveal(start);
  return matchNote(typedSearchCount(host, text, kind, head));
}

/** Puts the view back where it is now: a search line's `<Esc>`, after what it found scrolled it. */
export function scrollBack(
  editor: monaco.editor.ICodeEditor,
  view: MonacoView,
): () => void {
  // Where a running scroll animation ends, not where it is drawn.
  const scrollTop = view.geometry.targetScrollTop();
  const scrollLeft = editor.getScrollLeft();
  return () => {
    editor.setScrollPosition({ scrollTop, scrollLeft });
  };
}

/** What a search line says at its end of what it finds: `3/17`, `0/0`, or that the pattern is invalid. */
export function matchNote(
  count:
    | { readonly kind: "count"; readonly index: number; readonly total: number }
    | { readonly kind: "invalid" }
    | undefined,
): LineNote | undefined {
  return count === undefined
    ? undefined
    : count.kind === "invalid"
      ? { text: "無効なパターン", error: true }
      : {
          text: `${String(count.index)}/${String(count.total)}`,
          error: count.total === 0,
        };
}
