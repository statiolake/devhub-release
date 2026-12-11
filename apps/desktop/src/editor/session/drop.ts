/**
 * Files dropped onto the Editor from the OS (`docs/editor.md`, "Files
 * dropped from the OS"): opened where they were dropped, as `:e` there
 * would.
 *
 * - On a window: that window becomes the current one and edits the first
 *   file (`openPath`, as `:e {file}`; the buffer it showed is hidden and
 *   keeps its changes, 'hidden', so nothing is asked). A file the window
 *   shows already is left as it is: nothing is read again.
 * - On the tab strip: the first file in a new tab page after the current
 *   one (`:tabe {file}`).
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

/** Where a drop lands. */
export type DropPlace =
  | { readonly kind: "window"; readonly window: WindowId }
  | { readonly kind: "tabStrip" };

export function openDropped(
  session: Session,
  place: DropPlace,
  paths: readonly string[],
): Step {
  const [first, ...rest] = paths;
  if (first === undefined) return ok(session);
  let step: Step;
  if (place.kind === "tabStrip") {
    step = openPath(session, { path: first, tab: true });
  } else {
    step = andThen(goToWindow(session, place.window), (s) => {
      const shown = bufferOf(s, windowOf(s, place.window).buffer);
      if (
        shown.kind === "file" &&
        shown.on === undefined &&
        shown.path === normalisePath(s.root, first)
      )
        return ok(s);
      return openPath(s, { path: first, window: place.window });
    });
  }
  return rest.reduce(
    (now, path) => andThen(now, (s) => ok(addBuffer(s, path).session)),
    step,
  );
}
