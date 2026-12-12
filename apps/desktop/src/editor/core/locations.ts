/**
 * What the jump keys do with a server's `Location`s (`docs/editor-extensions.md`
 * "Features, keys and how each is drawn"): the first as a jump, or all as the
 * text of a result list. Shared by `CTRL-]` `grt` `gri` and
 * `declarationJump` (`actions/definition.ts`), the lists of `grr` and `gO`,
 * and `:diagnostics`.
 */

import type { ExContext } from "./context";
import type { Location } from "./languageFeatures";
import type { JumpLocation } from "./pending";
import { addList } from "../session/buffers";
import { currentBuffer, currentWindowId } from "../session/model";
import { splitWindow } from "../session/windows";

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

/** UTF-8 length of the first `utf16` units of `text`: the byte column result lists carry. */
function byteColumn(text: string, utf16: number): number {
  let bytes = 0;
  for (const ch of text.slice(0, utf16)) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes + 1;
}

/**
 * One `path:line:column:text` line per location (the grep list's shape,
 * which `<CR>` on a line opens). `here.line` gives the text of a line of
 * the buffer being edited, whose column is the line's bytes (as grep's);
 * the other files' columns are as given. The text is the location's own
 * (`texts[i]`, a diagnostic's message) when given, else the line's (none
 * for another file's).
 */
export function locationListText(
  locations: readonly Location[],
  here: { readonly path: string | undefined; line(n: number): string },
  texts?: readonly string[],
): string {
  return locations
    .map((l, i) => {
      const lineNumber = l.range.startLineNumber;
      const column = l.range.startColumn;
      const own = l.file.on === "machine" && l.file.path === here.path;
      const line = own ? here.line(lineNumber) : "";
      const col = own ? byteColumn(line, column - 1) : column;
      const text = texts?.[i] ?? line;
      return `${l.file.path}:${String(lineNumber)}:${String(col)}:${text}`;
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
  const added = addList(session.state, {
    title,
    text: locationListText(
      locations,
      {
        path: here.path,
        line: (n) => ctx.buffer.getLineContent(n),
      },
      texts,
    ),
    from: currentWindowId(session.state),
  });
  session.apply(
    splitWindow(added.session, {
      side: "below",
      buffer: added.buffer,
    }),
  );
}
