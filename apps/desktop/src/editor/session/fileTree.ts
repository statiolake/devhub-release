/**
 * The file tree's buffer (`docs/editor.md` "The file tree"): the session
 * has one `files` buffer, made the first time it is asked for; a window
 * that shows it is drawn as the tree by the page (`page/fileTree/`), at its
 * place in the Workspace's tree like any window. DevHub shows and hides
 * it (`toggle_file_tree`, `<D-b>` in the Editor): a pane at the left edge of the tab on
 * screen, whatever that tab holds.
 */

import {
  addEntry,
  windowsShowing,
  type BufferNumber,
  type Session,
  type WindowId,
} from "./model";

/** The session's `files` buffer, if it has made one. */
export function filesBuffer(session: Session): BufferNumber | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === "files") return entry.number;
  return undefined;
}

/** The session with its `files` buffer, made now when it had none. */
export function withFilesBuffer(session: Session): {
  readonly session: Session;
  readonly buffer: BufferNumber;
} {
  const buffer = filesBuffer(session);
  if (buffer !== undefined) return { session, buffer };
  return addEntry(session, { kind: "files", readOnly: true });
}

/** The window that shows the file tree, if one does. */
export function filesWindow(session: Session): WindowId | undefined {
  const buffer = filesBuffer(session);
  return buffer === undefined ? undefined : windowsShowing(session, buffer)[0];
}
