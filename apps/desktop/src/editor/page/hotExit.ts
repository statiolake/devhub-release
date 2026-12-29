/**
 * The page's half of hot exit (`docs/editor.md` "Hot exit"):
 * which buffers main keeps (every modified one, with its text, which buffer
 * it is, the hash of the disk version it was read at and its cursor: a
 * backup each, `hotExitBackup`, sent `backupDelayMs` after it changed), and
 * how the page takes them back on load. Main keeps them
 * (`main/editorHost/hotExit.ts`); `editorPersistence.ts` carries this out
 * on the text models.
 *
 * - **Placing** (`placeHotExit`): each kept buffer is the session's buffer
 *   of that number when it is the same buffer (kind and file), else the session's
 *   buffer of that file, else a new one. A second one of the same buffer is
 *   a new untitled one (a file has one buffer), unless its text is the
 *   first's. Every one is loaded,
 *   shown or not, so the next list sent still has it. Nothing kept is ever
 *   dropped here.
 * - **Restoring a file buffer** (`restoreFile`): once the disk has been
 *   read. The buffer's base is the hash it was kept with, and the disk read
 *   goes through the external-change policy (`externalChange`, `files.ts`)
 *   as for a modified buffer: the disk still at the base is the buffer's
 *   saved text, and the kept text comes on top as one undo step (`u` gives
 *   the disk version back, unmodified); a disk changed meanwhile is W12's
 *   conflict, a deleted file E211, and the kept text is then where its
 *   undo starts.
 * - **An untitled buffer** is its empty text with the kept text on top as
 *   one undo step.
 */

import type { BufferId } from "../core/types";
import type {
  EditorBackupWire,
  EditorHotExitBufferWire,
} from "../../ipc/editorHotExit";
import type { EditorFileReadWire } from "../../ipc/editorFiles";
import { isWrittenKind } from "../../model/editorSessionFile";
import { sameFile } from "../../model/workspaceFile";
import { bufferOfFile } from "../session/buffers";
import {
  addEntry,
  ensureLoaded,
  ok,
  withBuffer,
  type BufferEntry,
  type SessionEffect,
  type Session,
  type SessionStep,
} from "../session/model";
import {
  bufferText,
  externalChange,
  NO_FILE,
  type FileState,
  type ExternalAction,
} from "./files";

/**
 * The session with every kept buffer in it and loaded, and which buffer
 * each record restores (`placed`, by the buffer's number).
 */
export function placeHotExit(
  session: Session,
  records: readonly EditorHotExitBufferWire[],
): {
  readonly step: SessionStep;
  readonly placed: ReadonlyMap<BufferId, EditorHotExitBufferWire>;
} {
  const effects: SessionEffect[] = [];
  const placed = new Map<BufferId, EditorHotExitBufferWire>();
  let s = session;
  for (const kept of records) {
    let record = kept;
    let number = sameBuffer(s, record);
    const first = number === undefined ? undefined : placed.get(number);
    // Kept twice over: a page that went while it gave the buffer another number.
    if (first?.text === record.text) continue;
    if (number === undefined || first !== undefined) {
      if (first !== undefined)
        record = { ...record, kind: "untitled", file: undefined, base: null };
      const added = addEntry(s, {
        kind: record.kind,
        ...(record.file === undefined ? {} : { file: record.file }),
        lastCursor: record.cursor,
      });
      s = added.session;
      number = added.buffer;
    }
    placed.set(number, record);
    const entry = s.buffers.get(number) as BufferEntry;
    if (entry.lastCursor === undefined)
      s = withBuffer(s, { ...entry, lastCursor: record.cursor });
    s = ensureLoaded(s, number, effects);
  }
  return { step: ok(s, effects), placed };
}

/** The session's buffer `record` was kept from, if it has it. */
function sameBuffer(
  session: Session,
  record: EditorHotExitBufferWire,
): BufferId | undefined {
  const entry = session.buffers.get(record.number);
  if (
    entry !== undefined &&
    entry.kind === record.kind &&
    sameFile(entry.file, record.file)
  )
    return entry.number;
  return record.file === undefined
    ? undefined
    : bufferOfFile(session, record.file);
}

/** How a kept file buffer comes back, given the disk now. */
export type RestoreAction =
  /** The disk has the kept text already (it was written as the page went, by `:w | restart` or a quit): saved. */
  | { readonly kind: "written"; readonly hash: string }
  /** The disk is the version it was read at: that is its saved text, the kept text one undo step on. */
  | { readonly kind: "onBase"; readonly saved: string }
  /** The disk changed meanwhile (W12): the kept text, flagged; or the file is gone (E211): the kept text, not on disk. */
  | Extract<ExternalAction, { readonly kind: "conflict" | "deleted" }>
  /**
   * The disk could not be read (its machine does not answer): the kept text,
   * modified, at its base. Whether the file changed is told once it can be
   * read, and a write refuses it until then as any changed file.
   */
  | { readonly kind: "unread" };

/** What the disk read does to a kept file buffer: the external-change policy for a modified buffer at its kept base. */
export function restoreFile(
  record: EditorHotExitBufferWire,
  read: EditorFileReadWire,
): RestoreAction {
  if (read.kind === "refused" && read.failed) return { kind: "unread" };
  if (
    read.kind === "text" &&
    read.hash !== record.base &&
    read.encoding === record.encoding &&
    read.bom === record.bom &&
    bufferText(read.text).text === record.text
  )
    return { kind: "written", hash: read.hash };
  const file: FileState = {
    status: { kind: "ready" },
    base: record.base,
    encoding: record.encoding,
    bom: record.bom,
    // Not read by the policy: only the hash decides.
    eol: true,
    empty: false,
  };
  const action = externalChange(
    file,
    { modified: true, conflict: false },
    read,
  );
  switch (action.kind) {
    case "none":
      // At its base: the disk's text, or none for a file not on disk then
      // nor now.
      return { kind: "onBase", saved: read.kind === "text" ? read.text : "" };
    case "conflict":
    case "deleted":
      return action;
    case "settled":
    case "reload":
      throw new Error(
        `hot exit: a modified buffer cannot be ${action.kind} by a read`,
      );
  }
}

/**
 * The backup main keeps of a modified buffer: what it is, and its text as
 * the chunks of its model's snapshot (no one string of it is made).
 */
export function hotExitBackup(
  entry: BufferEntry,
  chunks: readonly string[],
  file: Pick<FileState, "base" | "encoding" | "bom"> = NO_FILE,
  cursor: EditorHotExitBufferWire["cursor"],
): EditorBackupWire {
  if (!isWrittenKind(entry.kind))
    throw new Error(
      `hot exit: buffer ${String(entry.number)} is a ${entry.kind}`,
    );
  return {
    number: entry.number,
    kind: entry.kind,
    ...(entry.file === undefined ? {} : { file: entry.file }),
    chunks,
    base: file.base,
    bom: file.bom,
    encoding: file.encoding,
    cursor,
  };
}

/** A kept record, as the backup of buffer `number` (a record placed in another buffer than its own). */
export function keptBackup(
  record: EditorHotExitBufferWire,
  number: BufferId,
): EditorBackupWire {
  const { text, ...rest } = record;
  return { ...rest, number, chunks: [text] };
}

/**
 * How long a changed buffer waits before its backup is sent: VS Code's
 * 1 s (`WorkingCopyBackupTracker`'s default delay), and a second more for
 * every 10M characters, to 10 s, so a large buffer is not copied while it
 * is being typed into. A quit or a reload sends it at once.
 */
export function backupDelayMs(length: number): number {
  return Math.min(10_000, 1_000 + 1_000 * Math.floor(length / 10_000_000));
}
