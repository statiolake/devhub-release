/**
 * Files dropped onto the Editor from the OS (`docs/editor.md`, "Files
 * dropped from the OS"): opened where they were dropped, as `:e` there
 * would.
 *
 * - On a window: that window becomes the current one and edits the first
 *   file (`openPath`, as `:e {file}`; the buffer it showed is hidden and
 *   keeps its changes, 'hidden', so nothing is asked). A file the window
 *   shows already is left as it is: nothing is read again.
 * - The other files become listed buffers, not loaded until shown
 *   (`addBuffer`, as `:badd`): `:ls`, `:bn` and the buffer picker reach them.
 *
 * Folders, a remote Workspace and the paths themselves are the page's
 * (`page/drops.ts`): here every path is a machine file.
 */

import { addBuffer } from "./buffers";
import {
  andThen,
  bufferOf,
  normalisePath,
  ok,
  windowOf,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { openPath } from "./open";
import { goToWindow } from "./windows";

/**
 * The files `paths` dropped on `window`: it is current and edits the
 * first; the others are listed buffers.
 */
export function openDropped(
  session: Session,
  window: WindowId,
  paths: readonly string[],
): Step {
  const [first, ...rest] = paths;
  if (first === undefined) return ok(session);
  const step = andThen(goToWindow(session, window), (s) => {
    const shown = bufferOf(s, windowOf(s, window).buffer);
    if (
      shown.kind === "file" &&
      shown.on === undefined &&
      shown.path === normalisePath(s.root, first)
    )
      return ok(s);
    return openPath(s, { path: first, window });
  });
  return rest.reduce(
    (now, path) => andThen(now, (s) => ok(addBuffer(s, path).session)),
    step,
  );
}
