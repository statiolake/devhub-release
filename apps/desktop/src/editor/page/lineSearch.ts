/**
 * A `/` `?` line as it is typed (`editor.incremental_search`): what it
 * finds is drawn and revealed, and counted for the line's field (`3/17`,
 * `0/0`, as VS Code's find widget). The one rule for every search line
 * (`CommandLine.tsx`): the Editor's windows (`EditorController`), a
 * code view's (`extensionPage/viewKeys.ts`) and the file tree's
 * (`fileTree/tree.ts`, through `searchNote`) alike.
 */

import {
  searchCount,
  showIncsearch,
  type HighlightHost,
} from "../core/actions/highlight";
import type { Pos } from "../core/types";
import type { LineNote } from "./controller";

export function previewLineSearch(
  host: HighlightHost,
  reveal: (pos: Pos) => void,
  kind: "/" | "?",
  text: string,
  head: Pos,
): LineNote | undefined {
  const start = showIncsearch(host, text, kind, head);
  if (start) reveal(start);
  return searchNote(searchCount(host, text, kind, head));
}

/** What a search line says at its end of what it finds: `3/17`, `0/0`, or that the pattern is invalid. */
export function searchNote(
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
