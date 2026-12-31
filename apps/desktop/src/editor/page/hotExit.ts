/**
 * The page's half of hot exit (`docs/editor.md` "Hot exit");
 * `editorPersistence.ts` carries it out on the text models.
 * - **Placing** (`placeHotExit`): each kept buffer is the session's buffer of
 *   that number when it is the same buffer (kind and file), else the session's
 *   buffer of that file, else a new one. A second one of the same buffer is a
 *   new untitled one (a file has one buffer), unless its text is the first's.
 *   Every one is loaded, shown or not, so the next list sent still has it.
 *   Nothing kept is ever dropped here.
 * - **Restoring a file buffer** (`restoreFile`): the disk's read goes through
 *   the external-change policy (`externalChange`), as for a modified buffer
 *   read at the hash it was kept with.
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

/** `placed`: which record each buffer restores. */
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
      number = added.bufferId;
    }
    placed.set(number, record);
    const entry = s.buffers.get(number) as BufferEntry;
    if (entry.lastCursor === undefined)
      s = withBuffer(s, { ...entry, lastCursor: record.cursor });
    s = ensureLoaded(s, number, effects);
  }
  return { step: ok(s, effects), placed };
}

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

export type RestoreAction =
  /** The disk has the kept text already. */
  | { readonly kind: "written"; readonly hash: string }
  /** The disk is the version it was read at. */
  | { readonly kind: "onBase"; readonly saved: string }
  | Extract<ExternalAction, { readonly kind: "conflict" | "deleted" }>
  /**
   * The disk could not be read (its machine does not answer): the kept text,
   * modified, at its base. Whether the file changed is told once it can be
   * read, and a write refuses it until then as any changed file.
   */
  | { readonly kind: "unread" };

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

/** The text is the chunks of the model's snapshot: no one string of it is made. */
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

/** For a record placed in another buffer than its own. */
export function keptBackup(
  record: EditorHotExitBufferWire,
  number: BufferId,
): EditorBackupWire {
  const { text, ...rest } = record;
  return { ...rest, number, chunks: [text] };
}

/**
 * VS Code's 1 s (`WorkingCopyBackupTracker`'s default delay), and a second more
 * for every 10M characters, to 10 s, so a large buffer is not copied while it
 * is being typed into.
 */
export function backupDelayMs(length: number): number {
  return Math.min(10_000, 1_000 + 1_000 * Math.floor(length / 10_000_000));
}
