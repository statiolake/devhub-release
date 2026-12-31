/**
 * The session as main keeps it (`docs/editor.md` "Persistence"), read by
 * `model/editorSessionFile.ts`. Modified text is hot exit's
 * (`main/editorHost/hotExit.ts`).
 */

import type { BufferId } from "../core/types";
import { buffersInOrder } from "./buffers";
import { readStored, storedText } from "../../model/editorSessionFile";
import {
  changeableBy,
  emptySession,
  ok,
  type BufferEntry,
  type SessionEffect,
  type Session,
  type SessionStep,
  type Win,
} from "./model";
import type { PageId } from "../../model/ids";

export function serializeSession(session: Session): string {
  return storedText({
    next: session.next,
    buffers: buffersInOrder(session).map((b) => ({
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
      number: w.number,
      buffer: w.bufferId,
      ...(w.alternate !== undefined ? { alternate: w.alternate } : {}),
      cursors: [...w.cursorsByBuffer].map(([buffer, places]) => ({
        buffer,
        places,
      })),
    })),
  });
}

/**
 * Only the buffers a window shows are loaded, and none is modified until hot
 * exit says otherwise.
 */
export function parseSession(
  raw: string | undefined,
  root: string,
): SessionStep {
  const stored = readStored(raw);
  if (stored === undefined) return emptySession(root);
  const buffers = new Map<BufferId, BufferEntry>();
  for (const b of stored.buffers)
    buffers.set(b.number, {
      ...b,
      loaded: false,
      ...changeableBy(b.kind),
    });
  const windows = new Map<PageId, Win>();
  const effects: SessionEffect[] = [];
  for (const { cursors, buffer: bufferId, ...win } of stored.windows) {
    windows.set(win.id, {
      ...win,
      bufferId,
      cursorsByBuffer: new Map(
        cursors.map(({ buffer, places }) => [buffer, places]),
      ),
    });
    const entry = buffers.get(bufferId) as BufferEntry;
    if (!entry.loaded) {
      effects.push({ type: "loadBuffer", bufferId });
      buffers.set(bufferId, { ...entry, loaded: true });
    }
    effects.push({ type: "openWindow", windowId: win.id });
  }
  return ok({ root, buffers, windows, next: stored.next }, effects);
}
