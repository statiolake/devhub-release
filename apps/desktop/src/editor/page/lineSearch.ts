/**
 * A `/` `?` line as it is typed (`editor.incremental_search`): what it
 * finds is drawn and revealed, and counted for the line's field (`3/17`,
 * `0/0`, as VS Code's find widget). The one rule for every search line
 * (`CommandLine.tsx`): the Editor's windows (`EditorController`) and a
 * code view's (`extensionPage/viewKeys.ts`) alike.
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
  const count = searchCount(host, text, kind, head);
  return count === undefined
    ? undefined
    : count.kind === "invalid"
      ? { text: "無効なパターン", error: true }
      : {
          text: `${String(count.index)}/${String(count.total)}`,
          error: count.total === 0,
        };
}
