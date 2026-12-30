/**
 * What the Editor's page leaves behind for the one after it (`docs/editor.md`
 * "Buffers, windows, tab pages", "Hot exit"): the session, saved as it changes,
 * and a backup of each modified buffer. The rules of hot exit are
 * `hotExit.ts`'s, which touches no model; when the page changed is the
 * controller's to say (`scheduleSave`).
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

export interface EditorPersistenceTarget
  extends Pick<EditorController, "session" | "texts"> {
  readonly ports: Pick<
    EditorPagePorts,
    "saveSession" | "backup" | "discardBackup"
  >;
  readonly update: SessionStore["update"];
}

/** How long a change of the session waits before it is saved, with those that follow it. */
export const SAVE_MS = 300;

export class EditorPersistence {
  /** The session as it was kept, the kept buffers placed in it. */
  readonly initial: SessionStep;
  private savedSession: string | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Hot exit's kept buffers not restored yet, by the buffer each restores. */
  private readonly restores = new Map<BufferId, EditorHotExitBufferWire>();
  /** What main keeps of each buffer number (`backupKey`; `kept:N`: record N as it was kept). */
  private readonly backedUp = new Map<BufferId, string>();
  /** The backups waiting their delay, by buffer, with the key they will send. */
  private readonly backupDue = new Map<
    BufferId,
    { readonly key: string; readonly timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly editor: EditorPersistenceTarget,
    start: Pick<EditorStartWire, "session" | "root" | "hotExit">,
  ) {
    const parsed: SessionStep = parseSession(start.session, start.root);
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

  restoreUntitled(loaded: Loaded, entry: BufferEntry): void {
    const kept = this.restores.get(loaded.number);
    if (kept !== undefined && entry.kind === "untitled") {
      // Its saved text is the empty one, the kept one on top.
      this.restores.delete(loaded.number);
      this.keptOnTop(loaded, kept.text);
      this.restored(loaded, entry, kept);
    }
  }

  keeps(n: BufferId): boolean {
    return this.restores.has(n);
  }

  /** Its changes were dropped with it: a kept text it had not got back too. */
  unloaded(n: BufferId): void {
    this.restores.delete(n);
  }

  /** False when it has none. */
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

  /** A kept file buffer back, once its file is read (`restoreFile`). */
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
    this.restored(loaded, bufferOf(this.editor.session, loaded.number), kept);
  }

  /**
   * When it is the buffer it was kept from and as it was kept (its text, its
   * base), main's backup of it stands, and nothing is sent for it until it
   * changes.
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

  /** `u` gives the saved text back. */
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

  /** The page is going away: the session and every backup now, if they changed. */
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
   * The backups of the modified buffers (`docs/editor.md` "Hot exit"): each its
   * delay after its last change, or at once when the page goes (`now`).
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

  /** If it is still modified and changed since the last. */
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
