/**
 * Opening a file from outside a window's own commands (`docs/editor.md`, "Where
 * a file opened from outside goes"). What is applied, and how its failure is
 * said, stays the caller's.
 */

import type { EditorController } from "./controller";
import { isFailed, type SessionStep } from "../session/model";
import type { PageId } from "../../model/ids";
import { editorWindowOf, openChosen, type FileOpening } from "../session/open";

export type OutsideOpener = Pick<
  EditorController,
  "session" | "textWindow" | "markJump"
>;

export function openOutside(
  target: OutsideOpener,
  {
    into,
    ...opening
  }: FileOpening & {
    /** The window a drop is on. */
    readonly into?: PageId;
  },
): SessionStep {
  const s = target.session;
  const windowId =
    into !== undefined
      ? editorWindowOf(s, into)
      : (editorWindowOf(s, target.textWindow()) ??
        editorWindowOf(s, s.current));
  const step = openChosen(s, { ...opening, windowId });
  if (
    !isFailed(step) &&
    windowId !== undefined &&
    (opening.way ?? "edit") === "edit"
  )
    target.markJump(windowId);
  return step;
}
