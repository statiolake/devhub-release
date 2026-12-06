/**
 * What the jump keys do with a server's `Location`s (`docs/editor-extensions.md`
 * "Features, keys and how each is drawn"): the first as a jump, or all as the
 * text of a result list. Shared by `gd` `gD` (`motions/searchWord.ts`),
 * `CTRL-]` `grt` `gri` (`actions/definition.ts`), and the lists of `grr` and `gO`.
 */

import type { ExContext } from "./context";
import type { Location } from "./languageFeatures";
import type { JumpLocation, Pending } from "./pending";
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

/**
 * A request for locations as a request for where to jump: the first answer.
 * No answer is an error in the server's name (`E: rust-analyzer: no
 * definition found`), not a fallback to another search.
 */
export function firstLocation(
  pending: Pending<readonly Location[]>,
  none: string,
): Pending<JumpLocation> {
  return {
    server: pending.server,
    what: pending.what,
    settled: pending.settled.then((locations) => {
      if (locations.length === 0) throw new Error(none);
      return jumpOf(locations[0]);
    }),
    cancel: () => pending.cancel(),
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
 * which `<CR>` on a line opens). `lineText` gives the text of a line of the
 * buffer being edited; the other files' lines have no text.
 */
export function locationListText(
  locations: readonly Location[],
  here: { readonly path: string | undefined; line(n: number): string },
): string {
  return locations
    .map((l) => {
      const lineNumber = l.range.startLineNumber;
      const column = l.range.startColumn;
      const own = l.file.on === "machine" && l.file.path === here.path;
      const text = own ? here.line(lineNumber) : "";
      const col = own ? byteColumn(text, column - 1) : column;
      return `${l.file.path}:${String(lineNumber)}:${String(col)}:${text}`;
    })
    .join("\n");
}

/** `locations` as a read-only result list below the window, titled `title` (`<CR>` on a line opens it). */
export function showLocationList(
  ctx: ExContext,
  title: string,
  locations: readonly Location[],
): void {
  const session = ctx.session;
  const here = currentBuffer(session.state);
  const added = addList(session.state, {
    title,
    text: locationListText(locations, {
      path: here.path,
      line: (n) => ctx.buffer.getLineContent(n),
    }),
    from: currentWindowId(session.state),
  });
  session.apply(
    splitWindow(added.session, {
      side: "below",
      buffer: added.buffer,
    }),
  );
}
