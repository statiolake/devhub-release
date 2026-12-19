/**
 * The page's half of hot exit (`docs/editor.md` "Hot exit"):
 * which buffers main keeps (every modified one, with its text, which buffer
 * it is, the hash of the disk version it was read at and its cursor: a
 * backup each, `hotExitBackup`, sent `backupDelayMs` after it changed), and
 * how the page takes them back on load. Main keeps them
 * (`main/editorHost/hotExit.ts`); the controller (`controller.ts`) carries
 * this out on the text models.
 *
 * - **Placing** (`placeHotExit`): each kept buffer is the session's buffer
 *   of that number when it is the same buffer (kind, path and side: a
 *   container file's `FileRef` is kept whole), else the session's
 *   buffer of that file, else a new one. Every one is loaded,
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

import type {
  EditorBackupWire,
  EditorFileReadWire,
  EditorHotExitBufferWire,
} from "../../ipc/contract";
import { bufferForPath } from "../session/buffers";
import {
  addEntry,
  ensureLoaded,
  ok,
  withBuffer,
  type BufferEntry,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
} from "../session/model";
import { externalChange, type FileState } from "./files";

/**
 * The session with every kept buffer in it and loaded, and which buffer
 * each record restores (`placed`, by the buffer's number).
 */
export function placeHotExit(
  session: Session,
  records: readonly EditorHotExitBufferWire[],
): {
  readonly step: Step;
  readonly placed: ReadonlyMap<BufferNumber, EditorHotExitBufferWire>;
} {
  const effects: Effect[] = [];
  const placed = new Map<BufferNumber, EditorHotExitBufferWire>();
  let s = session;
  for (const record of records) {
    let number = sameBuffer(s, record);
    if (number === undefined) {
      const added = addEntry(s, {
        kind: record.kind,
        ...(record.path === undefined ? {} : { path: record.path }),
        ...(record.on === undefined ? {} : { on: record.on }),
        lastCursor: record.cursor,
      });
      s = added.session;
      number = added.buffer;
    }
    // Two records of one buffer (a file kept twice): the first is its.
    if (placed.has(number)) continue;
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
): BufferNumber | undefined {
  const entry = session.buffers.get(record.number);
  if (
    entry !== undefined &&
    entry.kind === record.kind &&
    entry.path === record.path &&
    entry.on === record.on
  )
    return entry.number;
  return record.kind === "file" && record.path !== undefined
    ? bufferForPath(session, record.path, record.on)
    : undefined;
}

/** How a kept file buffer comes back, given the disk now. */
export type RestoreAction =
  /** The disk is the version it was read at: that is its saved text, the kept text one undo step on. */
  | { readonly kind: "onBase"; readonly saved: string }
  /** The disk changed meanwhile (W12): the kept text, flagged. */
  | { readonly kind: "conflict"; readonly diskHash: string }
  /** The file is gone (E211): the kept text, not on disk. */
  | { readonly kind: "deleted" };

/** What the disk read does to a kept file buffer: the external-change policy for a modified buffer at its kept base. */
export function restoreFile(
  record: EditorHotExitBufferWire,
  read: EditorFileReadWire,
): RestoreAction {
  const file: FileState = {
    status: "ready",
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
      return { kind: "conflict", diskHash: action.diskHash };
    case "deleted":
      return { kind: "deleted" };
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
  file: Pick<FileState, "base" | "encoding" | "bom"> | undefined,
  cursor: EditorHotExitBufferWire["cursor"],
): EditorBackupWire {
  // A list's text is the session's own (it is never modified); the
  // preview, the LSP trace and the file tree have none.
  if (
    entry.kind === "list" ||
    entry.kind === "preview" ||
    entry.kind === "lspTrace" ||
    entry.kind === "files"
  )
    throw new Error(
      `hot exit: buffer ${String(entry.number)} is a ${entry.kind}`,
    );
  return {
    number: entry.number,
    kind: entry.kind,
    ...(entry.kind === "file" && entry.path !== undefined
      ? { path: entry.path }
      : {}),
    ...(entry.kind === "file" && entry.on !== undefined
      ? { on: entry.on }
      : {}),
    chunks,
    base: file?.base ?? null,
    bom: file?.bom ?? false,
    encoding: file?.encoding ?? "utf-8",
    cursor,
  };
}

/** A kept record, as the backup of buffer `number` (a record placed in another buffer than its own). */
export function keptBackup(
  record: EditorHotExitBufferWire,
  number: BufferNumber,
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
