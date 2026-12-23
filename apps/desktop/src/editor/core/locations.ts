/**
 * What the jump keys do with a server's `Location`s (`docs/language-servers.md`
 * "Features, keys and how each is drawn"): the first as a jump, or all as the
 * text of a result list. Shared by the jumps of `actions/definition.ts`, the
 * list of references and `:diagnostics`.
 */

import { sameFile, type FileRef } from "../../model/workspaceFile";
import type { ExContext } from "./context";
import type { Location } from "../../model/languageRequests";
import { listLine } from "./listLine";
import type { JumpLocation } from "./pending";
import { currentBuffer } from "../session/model";
import { listBelow } from "../session/windows";

/** The jump a location is: its range's start, in its file. */
export function jumpOf(location: Location): JumpLocation {
  return {
    pos: {
      lineNumber: location.range.startLineNumber,
      column: location.range.startColumn,
    },
    file: location.file,
  };
}

/**
 * One list line per location (`listLine.ts`). Its text is the location's own
 * (`texts[i]`, a diagnostic's message) when given, else the line's:
 * `here.line` says those of the buffer being edited, and another file's
 * have none.
 */
export function locationListText(
  locations: readonly Location[],
  here: { readonly file: FileRef | undefined; line(n: number): string },
  texts?: readonly string[],
): string {
  return locations
    .map((l, i) => {
      const line = l.range.startLineNumber;
      const own = sameFile(l.file, here.file) ? here.line(line) : "";
      return listLine(
        { file: l.file, line, column: l.range.startColumn },
        texts?.[i] ?? own,
      );
    })
    .join("\n");
}

/**
 * `locations` as a read-only result list below the window, titled
 * `title` (`<CR>` on a line opens it); `texts` as `locationListText`'s.
 */
export function showLocationList(
  ctx: ExContext,
  title: string,
  locations: readonly Location[],
  texts?: readonly string[],
): void {
  const session = ctx.session;
  const here = currentBuffer(session.state);
  session.apply(
    listBelow(session.state, {
      title,
      text: locationListText(
        locations,
        {
          file: here.file,
          line: (n) => ctx.buffer.getLineContent(n),
        },
        texts,
      ),
    }).step,
  );
}
