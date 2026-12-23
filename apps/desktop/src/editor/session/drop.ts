/**
 * Files dropped onto the Editor from the OS (`docs/editor.md`, "Files
 * dropped on the Editor"): the first is shown by the page's
 * `openOutside` — in the Editor window dropped on, which switches its
 * buffer as `:e` does; a result list, a preview or the LSP trace dropped on
 * is a page of its own, never replaced: beside it — and the others become
 * listed buffers, not loaded until shown (`addBuffer`, as `:badd`): `:ls`,
 * `:bn` and the buffer picker reach them.
 *
 * Folders, a remote Workspace and the paths themselves are the page's
 * (`page/drops.ts`): here every path is a machine file.
 */

import { machineFile } from "../../model/workspaceFile";
import { addBuffer } from "./buffers";
import { andThen, ok, type SessionStep } from "./model";

/** After `opened` (the first file's open), the files `rest` as listed buffers. */
export function listDropped(
  opened: SessionStep,
  rest: readonly string[],
): SessionStep {
  return rest.reduce(
    (now, path) =>
      andThen(now, (s) => ok(addBuffer(s, machineFile(path)).session)),
    opened,
  );
}
