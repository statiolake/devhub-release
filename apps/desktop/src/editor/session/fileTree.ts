/**
 * The file tree's buffer (`docs/editor.md` "The file tree"): the session
 * has one `files` buffer, made the first time it is asked for; a window
 * that shows it is drawn as the tree by the page (`page/fileTree/`), at its
 * place in the Workspace's tree like any window. It is made as every page
 * is, from the new-page picker (`<D-q>c`, `v`, `s`: ファイルツリー), and
 * closed as every pane is. Several windows may show it: one tree, its
 * root, folders and cursor the Workspace's, drawn in each.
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

/**
 * The window of the file tree the keys go to: the current one when it
 * shows the tree (`windowsShowing` puts it first), else the first that does.
 */
export function filesWindow(session: Session): WindowId | undefined {
  const buffer = filesBuffer(session);
  return buffer === undefined ? undefined : windowsShowing(session, buffer)[0];
}
