/**
 * What the Editor's page leaves behind for the one after it (`docs/editor.md`
 * "Buffers, windows, tab pages", "Hot exit"): the session, saved as it
 * changes, and a backup of each modified buffer, sent to main after it
 * changed and put back when a page starts. The rules of hot exit are
 * `hotExit.ts`'s, which touches no model; when the page changed is the
 * controller's to say (`scheduleSave`), and what goes at once when the page
 * does is `flushSave`.
 */

import { conflicts, fileGone } from "./bufferFiles";
import { isWrittenKind } from "../../model/editorSessionFile";
import { type BufferId, oneCaret } from "../core/types";
import type { EditorHotExitBufferWire } from "../../ipc/editorHotExit";
import type { EditorFileReadWire } from "../../ipc/editorFiles";
import type { EditorStartWire } from "../../ipc/editor";
import { reload } from "../core/reload";
import { MonacoBuffer } from "../monaco/buffer";
import {
  bufferOf,
  ok,
  type BufferEntry,
  type SessionStep,
} from "../session/model";
import { parseSession, serializeSession } from "../session/persist";
import type { EditorPagePorts } from "./controller";
import { bufferText, NO_FILE, takeLines, type FileState } from "./files";
import {
  backupDelayMs,
  hotExitBackup,
  keptBackup,
  placeHotExit,
  restoreFile,
} from "./hotExit";
import type { Loaded } from "./loaded";
import type { EditorController } from "./controller";
import type { SessionStore } from "../session/host";

/** What `backedUp` says of a buffer whose backup is still the kept `record`. */
const keptKey = (record: { readonly number: number }): string =>
  `kept:${String(record.number)}`;

/** What the persistence needs of the controller (`EditorController.persistenceTarget`). */
export interface EditorPersistenceTarget
  extends Pick<EditorController, "session" | "texts"> {
  readonly ports: Pick<
    EditorPagePorts,
    "saveSession" | "backup" | "discardBackup"
  >;
  /** The session changed with no effect to carry out. */
  readonly update: SessionStore["update"];
}

/** How long a change of the session waits before it is saved, with those that follow it. */
export const SAVE_MS = 300;

export class EditorPersistence {
  /** The session as it was kept, the kept buffers placed in it: what the page starts from. */
  readonly initial: SessionStep;
  private savedSession: string | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Hot exit's kept buffers not restored yet, by the buffer each restores (`hotExit.ts`). */
  private readonly restores = new Map<BufferId, EditorHotExitBufferWire>();
  /** What main keeps of each buffer number (`backupKey`; `kept:N`: record N as it was kept). */
  private readonly backedUp = new Map<BufferId, string>();
  /** The backups waiting their delay (`backupDelayMs`), by buffer, with the key they will send. */
  private readonly backupDue = new Map<
    BufferId,
    { readonly key: string; readonly timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly editor: EditorPersistenceTarget,
    start: Pick<EditorStartWire, "session" | "root" | "hotExit">,
  ) {
    const parsed: SessionStep = parseSession(start.session, start.root);
    // Hot exit: the kept buffers placed in the session, loaded, restored as
    // their models are made (untitled) or their files read.
    const kept = placeHotExit(parsed.session, start.hotExit ?? []);
    for (const record of start.hotExit ?? [])
      this.backedUp.set(record.number, keptKey(record));
    for (const [number, record] of kept.placed)
      this.restores.set(number, record);
    this.initial = ok(kept.step.session, [
      ...parsed.effects,
      ...kept.step.effects,
    ]);
    this.savedSession = start.session;
  }

  /** Hot exit: an untitled buffer's kept text back, as its model is made. */
  restoreUntitled(loaded: Loaded, entry: BufferEntry): void {
    const kept = this.restores.get(loaded.number);
    if (kept !== undefined && entry.kind === "untitled") {
      // Its empty text, the kept one on top as one undo step.
      this.restores.delete(loaded.number);
      this.keptOnTop(loaded, kept.text);
      this.restored(loaded, entry, kept);
    }
  }

  /** Whether a kept text is still to come back over buffer `n`'s file, once it is read. */
  keeps(n: BufferId): boolean {
    return this.restores.has(n);
  }

  /** Buffer `n` was unloaded, its changes dropped with it: a kept text it had not got back too. */
  unloaded(n: BufferId): void {
    this.restores.delete(n);
  }

  /** Hot exit: buffer `loaded`'s kept text back on what was read of its file; false when it has none. */
  restoreKept(
    loaded: Loaded,
    file: FileState,
    read: EditorFileReadWire,
  ): boolean {
    const kept = this.restores.get(loaded.number);
    if (kept === undefined) return false;
    this.restores.delete(loaded.number);
    this.restore(loaded, file, kept, read);
    return true;
  }

  /**
   * Hot exit: a kept file buffer back, once its file is read. Its base is
   * the hash it was kept with, and the read goes through the
   * external-change policy (`restoreFile`): at its base, the disk's text is
   * the saved one and the kept text one undo step on; the kept text already
   * there, saved; changed meanwhile,
   * W12's conflict; deleted, E211; not readable now, no conflict. Then the
   * kept text is where undo starts.
   */
  private restore(
    loaded: Loaded,
    file: FileState,
    kept: EditorHotExitBufferWire,
    read: EditorFileReadWire,
  ): void {
    const action = restoreFile(kept, read);
    const unsaved = () => {
      this.editor.texts.retext(loaded, kept.text);
      loaded.unsaved();
    };
    file.status = { kind: "ready" };
    file.encoding = kept.encoding;
    file.bom = kept.bom;
    file.base = kept.base;
    // The kept text is the buffer's lines; how the file ends is the disk's.
    if (read.kind === "text") takeLines(file, read.text);
    switch (action.kind) {
      case "written":
        this.editor.texts.retext(loaded, kept.text);
        file.base = action.hash;
        loaded.saved();
        break;
      case "onBase":
        this.editor.texts.retext(loaded, bufferText(action.saved).text);
        this.keptOnTop(loaded, kept.text);
        break;
      case "conflict":
        unsaved();
        conflicts(this.editor, loaded.number, action.diskHash);
        break;
      case "unread":
        unsaved();
        break;
      case "deleted":
        unsaved();
        fileGone(this.editor, loaded, file);
        break;
    }
    // Its windows start again at the session's cursors, on the text
    // (`retext`).
    this.restored(loaded, bufferOf(this.editor.session, loaded.number), kept);
  }

  /**
   * A kept buffer is back: when it is the buffer it was kept from and as it
   * was kept (its text, its base), main's backup of it stands, and nothing
   * is sent for it until it changes.
   */
  private restored(
    loaded: Loaded,
    entry: BufferEntry,
    kept: EditorHotExitBufferWire,
  ): void {
    if (
      kept.number === loaded.number &&
      (loaded.file ?? NO_FILE).base === kept.base
    )
      this.backedUp.set(loaded.number, this.backupKey(loaded, entry));
  }

  /** `text` over the model's, as one undo step of the least line edits: `u` gives the saved text back. */
  private keptOnTop(loaded: Loaded, text: string): void {
    const origin = { lineNumber: 1, column: 1 };
    this.editor.texts.changing(() => {
      reload(
        new MonacoBuffer(loaded.number, loaded.model),
        text,
        oneCaret(origin),
      );
    });
  }

  /** Send the session and every backup now, if they changed (the page is going away). */
  flushSave(): void {
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.save(true);
  }

  private save(now = false): void {
    this.saveHotExit(now);
    const text = serializeSession(this.editor.session);
    if (text === this.savedSession) return;
    this.savedSession = text;
    this.editor.ports.saveSession(text);
  }

  /**
   * Hot exit, as VS Code's working-copy backups: each modified buffer to
   * main when it changed (by its model's version: a cursor move alone sends
   * nothing; the record's cursor is a fallback), `backupDelayMs` after its
   * last change, or at once when the page goes (`now`); a buffer no longer
   * modified is discarded there. Only the buffer that changed is read, as
   * its snapshot's chunks. A kept buffer not restored yet (its file still
   * being read) stays as it was kept, so a page reloaded again meanwhile
   * loses nothing; one placed in another buffer than its own is sent as
   * that buffer's, and its own number discarded.
   */
  private saveHotExit(now: boolean): void {
    const s = this.editor.session;
    const wanted = new Set<BufferId>();
    for (const loaded of this.editor.texts.models.values()) {
      const entry = s.buffers.get(loaded.number);
      if (entry === undefined || !isWrittenKind(entry.kind)) continue;
      const n = loaded.number;
      const pending = this.restores.get(n);
      if (pending !== undefined) {
        wanted.add(n);
        const key = keptKey(pending);
        if (this.backedUp.get(n) === key) continue;
        this.editor.ports.backup(keptBackup(pending, n));
        this.backedUp.set(n, key);
        continue;
      }
      if (!loaded.modified) continue;
      wanted.add(n);
      const key = this.backupKey(loaded, entry);
      const due = this.backupDue.get(n);
      if (this.backedUp.get(n) === key) {
        if (due !== undefined) clearTimeout(due.timer);
        this.backupDue.delete(n);
        continue;
      }
      if (now) {
        this.backupNow(n);
        continue;
      }
      if (due?.key === key) continue;
      if (due !== undefined) clearTimeout(due.timer);
      this.backupDue.set(n, {
        key,
        timer: setTimeout(() => {
          this.backupDue.delete(n);
          this.backupNow(n);
        }, backupDelayMs(loaded.model.getValueLength())),
      });
    }
    for (const [n, due] of [...this.backupDue])
      if (!wanted.has(n)) {
        clearTimeout(due.timer);
        this.backupDue.delete(n);
      }
    for (const n of [...this.backedUp.keys()])
      if (!wanted.has(n)) {
        this.editor.ports.discardBackup(n);
        this.backedUp.delete(n);
      }
  }

  /** What a modified buffer's backup is of: its model and version, its path, its base and BOM. */
  private backupKey(loaded: Loaded, entry: BufferEntry): string {
    return JSON.stringify([
      loaded.gen,
      loaded.model.getVersionId(),
      entry.file,
      loaded.file?.base,
      loaded.file?.encoding,
      loaded.file?.bom,
    ]);
  }

  /** Send buffer `n`'s backup now, if it is still modified and changed since the last. */
  private backupNow(n: BufferId): void {
    const loaded = this.editor.texts.models.get(n);
    const entry = this.editor.session.buffers.get(n);
    if (
      loaded === undefined ||
      entry === undefined ||
      this.restores.has(n) ||
      !loaded.modified
    )
      return;
    const key = this.backupKey(loaded, entry);
    if (this.backedUp.get(n) === key) return;
    const snapshot = loaded.model.createSnapshot();
    const chunks: string[] = [];
    for (let chunk = snapshot.read(); chunk !== null; chunk = snapshot.read())
      chunks.push(chunk);
    const cursor = entry.lastCursor ?? { lineNumber: 1, column: 1 };
    this.editor.ports.backup(hotExitBackup(entry, chunks, loaded.file, cursor));
    this.backedUp.set(n, key);
  }

  scheduleSave(): void {
    if (this.saveTimer !== undefined) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, SAVE_MS);
  }
}
