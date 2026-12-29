/**
 * A line of a result list: `path:line:column:text`, the shape of ripgrep's
 * and Vim's quickfix, written and read here alone. A container file's path is
 * `container:/…`, as `:e` takes it (`writtenFile`): the side it is on is in
 * the line, which is all a list keeps of its places. Whatever a list is of
 * (a grep's matches, references, diagnostics), `<CR>` on its line opens
 * the place the line was written for.
 *
 * The column is the Editor's own (1-based, UTF-16, as Monaco's), not
 * ripgrep's byte: the text after it is not always the place's line (a
 * diagnostic's message, nothing for a file that is not open), so a byte
 * column could not be turned back from it.
 */

import type { SourceLocation } from "../../model/configError";
import { readFileName, writtenFile } from "../../model/editorSession";
import type { FileRef } from "../../model/workspaceFile";

/** Where a line of a result list goes. */
export interface ListedPlace extends SourceLocation {
  /** A grep's path is relative to the Workspace's folder, as the list shows it. */
  readonly file: FileRef;
}

/** The line for `place`; `text` is put on one line. */
export function listLine(place: ListedPlace, text: string): string {
  const one = text.trimEnd().replace(/\s*\n\s*/gu, " ");
  return `${writtenFile(place.file)}:${String(place.line)}:${String(place.column)}:${one}`;
}

/** The place `line` was written for; `undefined` when it is no list's line. */
export function listedPlace(line: string): ListedPlace | undefined {
  const m = /^(.*?):(\d+):(\d+):/u.exec(line);
  if (m === null) return undefined;
  const [, file, lineNumber, column] = m;
  return {
    file: readFileName(file),
    line: Number(lineNumber),
    column: Number(column),
  };
}
