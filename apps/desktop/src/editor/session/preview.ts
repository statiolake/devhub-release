/**
 * The Markdown preview's window (`docs/editor.md` "Markdown preview"): the
 * session has one `preview` buffer, made the first time it is asked for;
 * `togglePreview` shows it in a split right of the current window, which
 * keeps the keys, or closes the window of the current tab page that shows
 * it. What it draws is the page's: the Markdown buffer it follows is not
 * the session's to know (a buffer's language is its model's).
 */

import {
  addEntry,
  andThen,
  currentTabPage,
  currentWindowId,
  tabWindows,
  windowOf,
  type BufferNumber,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { closeWindow, goToWindow, splitWindow } from "./windows";

/** The session's `preview` buffer, if it has made one. */
export function previewBuffer(session: Session): BufferNumber | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === "preview") return entry.number;
  return undefined;
}

/** The window of the current tab page that shows the preview, if one does. */
export function previewWindow(session: Session): WindowId | undefined {
  const buffer = previewBuffer(session);
  if (buffer === undefined) return undefined;
  return tabWindows(currentTabPage(session)).find(
    (window) => windowOf(session, window).buffer === buffer,
  );
}

/**
 * Close the current tab page's preview window, or open one right of the
 * current window, the keys staying where they are.
 */
export function togglePreview(session: Session): Step {
  const shown = previewWindow(session);
  if (shown !== undefined) return closeWindow(session, { window: shown });
  let s = session;
  let buffer = previewBuffer(s);
  if (buffer === undefined) {
    const added = addEntry(s, { kind: "preview", readOnly: true });
    s = added.session;
    buffer = added.buffer;
  }
  const from = currentWindowId(s);
  return andThen(splitWindow(s, { side: "right", buffer }), (t) =>
    goToWindow(t, from),
  );
}
