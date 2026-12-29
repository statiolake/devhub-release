/**
 * The session as main keeps it per Workspace (`docs/editor.md`
 * "Persistence", `editor-sessions.json`): the buffer list with paths,
 * numbers and last cursors, each window's buffer, cursors and alternate,
 * and the next numbers. Its shape and its reading are
 * `model/editorSessionFile.ts`'s. Where the windows are is the layout
 * tree's, kept with the Workspace; the tree and the windows agree as it
 * reads them (`main/pane/editorPages.ts`). Modified text is hot exit's
 * (`main/editorHost/hotExit.ts`), not this: a restored buffer is unmodified
 * until it says otherwise.
 */

import {
  isWrittenKind,
  readStored,
  storedText,
} from "../../model/editorSessionFile";
import {
  emptySession,
  ok,
  type BufferEntry,
  type BufferNumber,
  type SessionEffect,
  type Session,
  type SessionStep,
  type Win,
  type WindowId,
} from "./model";

export function serializeSession(session: Session): string {
  return storedText({
    next: session.next,
    buffers: [...session.buffers.values()]
      .sort((a, b) => a.number - b.number)
      .map((b) => ({
        number: b.number,
        kind: b.kind,
        ...(b.file !== undefined ? { file: b.file } : {}),
        listed: b.listed,
        ...(b.lastCursor ? { lastCursor: b.lastCursor } : {}),
        ...(b.list ? { list: b.list } : {}),
        ...(b.previewOf !== undefined ? { previewOf: b.previewOf } : {}),
      })),
    windows: [...session.windows.values()].map((w) => ({
      id: w.id,
      buffer: w.buffer,
      ...(w.alternate !== undefined ? { alternate: w.alternate } : {}),
      cursors: [...w.cursorsByBuffer].map(([buffer, places]) => ({
        buffer,
        places,
      })),
    })),
  });
}

/**
 * The session `raw` holds, restored, with the effects that make it live:
 * the windows (each has an engine; the page makes Monaco editors for those
 * whose places are on screen) and the buffers they show. Every buffer
 * starts unmodified, and only those a window shows are loaded; restored
 * cursors are clamped to the text by the page. Anything unsound gives the
 * empty editor.
 */
export function parseSession(
  raw: string | undefined,
  root: string,
): SessionStep {
  const stored = readStored(raw);
  if (stored === undefined) return emptySession(root);
  const buffers = new Map<BufferNumber, BufferEntry>();
  for (const b of stored.buffers)
    buffers.set(b.number, {
      ...b,
      loaded: false,
      ...(isWrittenKind(b.kind) ? {} : { readOnly: true }),
    });
  const windows = new Map<WindowId, Win>();
  const effects: SessionEffect[] = [];
  for (const { cursors, ...win } of stored.windows) {
    windows.set(win.id, {
      ...win,
      cursorsByBuffer: new Map(
        cursors.map(({ buffer, places }) => [buffer, places]),
      ),
    });
    const entry = buffers.get(win.buffer) as BufferEntry;
    if (!entry.loaded) {
      effects.push({ type: "loadBuffer", buffer: win.buffer });
      buffers.set(win.buffer, { ...entry, loaded: true });
    }
    effects.push({ type: "openWindow", window: win.id });
  }
  return ok({ root, buffers, windows, next: stored.next }, effects);
}
