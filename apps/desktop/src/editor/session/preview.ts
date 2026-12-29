/**
 * The Markdown preview (`docs/editor.md` "Markdown preview"): a pane bound
 * to the Editor window it was opened from (`docs/decisions/layout.md`,
 * bound panes), right of it. Its `preview` buffer names that window
 * (`BufferEntry.previewOf`): it draws whatever Markdown buffer the window
 * shows, and the two close, move and swap as one by the tree's rule. It
 * belongs to no buffer and does not end with one. What it draws is the
 * page's.
 */

import {
  windowShowing,
  addEntry,
  bufferOf,
  currentWindowIfAny,
  ok,
  pane,
  paneOf,
  windowsShowing,
  type BufferNumber,
  type Session,
  type SessionStep,
  type WindowId,
} from "./model";
import { splitWindow } from "./windows";

/** The window a `preview` buffer is bound to; undefined for any other buffer. */
export function previewOf(
  session: Session,
  preview: BufferNumber,
): WindowId | undefined {
  const entry = session.buffers.get(preview);
  return entry?.kind === "preview" ? entry.previewOf : undefined;
}

/** The preview's window bound to `window`, if one is shown. */
export function previewWindow(
  session: Session,
  window: WindowId,
): WindowId | undefined {
  for (const entry of session.buffers.values()) {
    if (entry.kind !== "preview" || entry.previewOf !== window) continue;
    const shown = windowShowing(session, entry.number);
    if (shown !== undefined) return shown;
  }
  return undefined;
}

/**
 * The toggle, asked in the current window. In a preview's own window, or
 * in a window whose preview is shown, the preview goes — by itself, so the
 * window it was bound to stays, an ordinary pane again. Else a preview
 * opens right of the current window, bound to it, the keys staying where
 * they are.
 */
export function togglePreview(session: Session): SessionStep {
  const win = currentWindowIfAny(session);
  if (win === undefined) return ok(session);
  const shown =
    bufferOf(session, win.buffer).kind === "preview"
      ? win.id
      : previewWindow(session, win.id);
  // Off: the preview's pane closed alone, its bond with it (`pane close
  // --alone`); the window it drew stays, an ordinary pane again.
  if (shown !== undefined)
    return ok(session, [pane("close", paneOf(shown), "--alone")]);
  // A preview buffer no window shows is taken again, rather than one more made.
  const spare = [...session.buffers.values()].find(
    (entry) =>
      entry.kind === "preview" &&
      windowsShowing(session, entry.number).length === 0,
  );
  let s = session;
  let buffer: BufferNumber;
  if (spare === undefined) {
    const added = addEntry(s, {
      kind: "preview",
      readOnly: true,
      previewOf: win.id,
    });
    s = added.session;
    buffer = added.buffer;
  } else {
    const buffers = new Map(s.buffers);
    buffers.set(spare.number, { ...spare, previewOf: win.id });
    s = { ...s, buffers };
    buffer = spare.number;
  }
  return splitWindow(s, {
    side: "right",
    window: win.id,
    buffer,
    focus: false,
    bound: true,
  });
}
