/**
 * The buffers' files (`docs/editor.md` "Files on the Workspace's machine"):
 * read into their models, written from them, followed on the disk, and what
 * is said when that fails. The rules are `files.ts`'s, which touches no
 * model; the session and the windows are the controller's
 * (`controller.ts`), which gives this what it needs of them
 * (`BufferFilesTarget`).
 *
 * A file buffer's model starts empty and takes the file's text when main's
 * read answers (a new model, `retext`, so its undo starts there), and its
 * windows get new engines at the session's cursors. `writeBuffer` sends the
 * text with the hash it was read at; a change on disk is carried out by the
 * external-change policy (`externalChange`): a reload as one undo step
 * with every window's cursors carried through, W12's conflict, E211.
 * Main is told the files to follow and the modified buffers' names.
 *
 * `writeFile` (`:w {file}`, `:w >>`, `:[range]w`, `:sav`) reads the
 * target first (`E13` when it is there and not forced; an append is its
 * text and the lines, written at the hash read) and only `rename` makes
 * the buffer that file, saved; `readFileInto` (`:r`) inserts the file's
 * lines as one undo step, the cursors on the first of each.
 */

import type { BufferId } from "../core/types";
import { isLargeModel } from "../monaco/options";
import { RETRY_LABEL } from "../../model/noticeWords";
import {
  fileKey,
  machineFile,
  sameFile,
  type FileRef,
} from "../../model/workspaceFile";
import type {
  EditorFileChangeWire,
  EditorFileReadWire,
  EditorFileWrittenWire,
} from "../../ipc/editorFiles";
import {
  type Decoding,
  encodingLabel,
  takesBom,
  type FallbackEncoding,
  type TextEncoding,
} from "../../model/textEncoding";
import type { PageNotice } from "../../shell/pageNotices/registry";
import {
  appendText,
  insertLines,
  rangeText,
  relativeTo,
} from "../core/fileNames";
import type { OptionStore } from "../core/optionStore";
import { cursorsThrough } from "../core/reload";
import { MonacoBuffer } from "../monaco/buffer";
import { monaco } from "../monaco/load";
import {
  fileIsNow,
  hadByAnother,
  joinBuffer,
  updateBuffer,
} from "../session/buffers";
import {
  bufferName,
  bufferOf,
  type SessionEffect,
  type SessionStep,
  type WaitingCommand,
  type WindowId,
  isModified,
  isShown,
} from "../session/model";
import { goOn, waitsOn } from "../session/afterWrites";
import { unsavedWords } from "../../model/editorSession";
import type { BufferTextsTarget } from "./bufferTexts";
import type { EditorPagePorts } from "./controller";
import {
  type ReadText,
  type ReadWaiter,
  AMBIGUOUS_DETAIL,
  ambiguousSummary,
  APPEND_DETAIL,
  changedNotice,
  changedSummary,
  CONFLICT_DETAIL,
  bufferText,
  conflictKey,
  conflictSummary,
  encodingKey,
  externalChange,
  GONE_DETAIL,
  goneKey,
  failedRead,
  goneSummary,
  takeText,
  NO_FILE,
  readKey,
  Told,
  unsavedKey,
  unwritable,
  unwrittenNotice,
  writeFailedSummary,
  writeKey,
  writtenText,
  type FileState,
  type UnopenedFile,
  unopenedOf,
  hearRead,
} from "./files";
import { textClass, type Loaded, type TextVersion } from "./loaded";
import type { Notice, NoticeAction } from "../../model/notice";
import { megabytes } from "../../model/amounts";
import { splitLines } from "../../model/lineDiff";
import { Refusal } from "../../model/refusal";
import { failureWords } from "../../shell/failure";
import { firstNonBlankIndex } from "../core/text";
import { vimError } from "../../model/vimErrors";
import type { EditorController } from "./controller";
import type { EditorPersistence } from "./editorPersistence";
import type { SessionStore } from "../session/host";
import type { PageHosts } from "./hosts";
import type { EditorWindows } from "./editorWindows";

const IS_FILES_OWN =
  "はファイルの設定です: このバッファにはファイルがありません";

const OPEN_ANYWAY = "それでも開く";

const ANOTHER_DETAIL =
  "このファイルは別のバッファで開かれています。そのバッファを閉じてから、もう一度保存してください。";

/** Something that stands about a buffer's file until it is over: what is said of it, and its word in the status bar. */
export interface FileFact {
  readonly notice: PageNotice;
  readonly mark?: string;
}

/** A buffer's facts as its windows' status item (`BufferFiles.mark`). */
export interface FileStatusMark {
  readonly text: string;
  readonly detail: string;
  readonly press: () => void;
}

/** A `:w`: what it saves, as it was typed. */
interface Save {
  readonly loaded: Loaded;
  readonly file: FileState;
  readonly request: Omit<Parameters<EditorPagePorts["writeFile"]>[0], "hash">;
  readonly name: string;
  /** The text, among those its buffer has had. */
  readonly version: TextVersion;
}

/** The save that waits for the one under way, and who waits for it to land. */
interface NextSave {
  save: Save;
  readonly landed: Promise<boolean>;
  readonly begun: (landed: Promise<boolean>) => void;
}

/** What the buffers' files need of the controller (`EditorController.filesTarget`). */
export interface BufferFilesTarget
  extends BufferTextsTarget,
    Pick<
      EditorController,
      | "texts"
      | "sayCannot"
      | "runStep"
      | "say"
      | "report"
      | "stepFailed"
      | "statusChanged"
    > {
  readonly ports: Pick<
    EditorPagePorts,
    | "readFile"
    | "writeFile"
    | "ask"
    | "watchFiles"
    | "tellModified"
    | "declareNotices"
  >;
  /** Whether `window` is drawn in its place, whose page says its notices. */
  readonly drawn: EditorWindows["drawn"];
  /** Whether the person can see `window`: its tab and its Workspace in front. */
  inView(window: WindowId): boolean;
  /** The current window's buffer. */
  currentBuffer(): BufferId | undefined;
  /** The session changed with no effect to carry out. */
  readonly update: SessionStore["update"];
  /** Hot exit: `loaded`'s kept text back on what was read of its file; false when it has none. */
  readonly restoreKept: EditorPersistence["restoreKept"];
  /** `step` carried out, which forgets `buffer` for `into`: a place it was opened at is the other's. */
  join(buffer: BufferId, into: BufferId, step: SessionStep): void;
  askContainerName(): void;
  /** `buffer` beside its file, which changed under it (`diskDiff.ts`). */
  compare(buffer: BufferId): void;
  readonly nameOf: EditorController["nameOf"];
  /** A buffer's file was written: the language hosts hear of it. */
  readonly saved: PageHosts["saved"];
  /** What a read, a write or the disk changed, carried out as after a command. */
  afterFiles(): void;
}

/** A command that would lose a buffer's unsaved changes, and what may be answered (`BufferFiles.askUnsaved`). */
export interface UnsavedAsk {
  /** The window the command was given in, and the buffer it showed. */
  readonly window: WindowId;
  readonly shown: BufferId;
  readonly actions: NonNullable<PageNotice["actions"]>;
}

/** `buffer`'s text and its file's on disk are at odds, the file being `diskHash` there; or no more (undefined). */
export function conflicts(
  editor: Pick<BufferFilesTarget, "update">,
  buffer: BufferId,
  diskHash: string | undefined,
): void {
  editor.update((now) =>
    updateBuffer(now, buffer, {
      conflict: diskHash === undefined ? undefined : { diskHash },
    }),
  );
}

/** `loaded`'s file is not on the disk any more: no version left to conflict with, and the text is kept nowhere. */
export function fileGone(
  editor: Pick<BufferFilesTarget, "update">,
  loaded: Loaded,
  file: FileState,
): void {
  file.base = null;
  file.gone = true;
  loaded.unsaved();
  editor.update((now) =>
    updateBuffer(fileIsNow(now, loaded.number), loaded.number, {
      conflict: undefined,
    }),
  );
}

export class BufferFiles {
  /** The writes of a buffer's text under way, to its own file or another: what lets go of the text waits for them (`givenAfter`). */
  private readonly inflight = new Map<Promise<boolean>, BufferId>();
  /**
   * The buffers a `:w` of is under way, each with the one that waits for it to
   * land: until then nobody knows what the next is to be written over.
   */
  private readonly saving = new Map<BufferId, { next?: NextSave }>();
  /** Who waits for a buffer's file to be read (`EditTarget.load`). */
  private readonly reads = new Map<BufferId, ReadWaiter[]>();
  /**
   * The reads and writes that failed, by their key (`readKey`, `writeKey`):
   * facts of their buffer until it is read or written, said with the
   * buffer's other file facts (`syncFileNotices`).
   */
  private readonly fileFailures = new Map<
    string,
    { readonly buffer: BufferId; readonly notice: PageNotice }
  >();
  /**
   * The closes that unsaved changes stopped (`askUnsaved`), by the buffer
   * that stops each.
   */
  private readonly unsavedAsks = new Map<BufferId, UnsavedAsk>();
  /** The buffers' facts as last read (`syncFileNotices`). */
  private facts: ReadonlyMap<BufferId, readonly FileFact[]> = new Map();
  /** Of each fact that holds, by its key: whether it began unseen, and whether the person put it aside. */
  private readonly standing = new Map<
    string,
    { readonly unseen: boolean; aside: boolean }
  >();
  /** What each window's page notices last said (`syncFileNotices`), and the set itself. */
  private readonly fileNoticesSaid = new Map<
    WindowId,
    { readonly words: string; readonly notices: readonly PageNotice[] }
  >();
  private readonly watched: Told<FileRef>;
  private readonly modifiedNames: Told<string>;

  constructor(private readonly editor: BufferFilesTarget) {
    this.watched = new Told((files) => {
      this.editor.ports.watchFiles(files);
    });
    this.modifiedNames = new Told((names) => {
      this.editor.ports.tellModified(names);
    });
    this.bindOptions(this.editor.options);
  }

  /** The settings that are facts of a buffer's file: read of it, and what it is next written in. */
  private bindOptions(options: OptionStore): void {
    // `bomb`: the file's, as it was read (`FileState.bom`).
    options.provide(
      "editor.bom",
      (buffer) => this.editor.texts.models.get(buffer.id)?.file?.bom,
    );
    // `editor.encoding`: the file's, as it was read (`FileState.encoding`);
    // `:set editor.encoding shift_jis` changes what it is next written in.
    options.bind("editor.encoding", {
      get: (buffer) =>
        (this.editor.texts.models.get(buffer.id)?.file ?? NO_FILE).encoding,
      set: (buffer, value) => {
        const loaded = this.editor.texts.models.get(buffer.id);
        const file = loaded?.file;
        if (loaded === undefined || file === undefined)
          return `editor.encoding ${IS_FILES_OWN}`;
        // Another encoding is a change the file does not have yet: the
        // buffer is modified until it is written (`:up`, a quit, hot exit).
        if (file.encoding !== value) loaded.unsaved();
        file.encoding = value as TextEncoding;
        // A legacy encoding has no BOM to write.
        if (!takesBom(file.encoding)) file.bom = false;
        // The person chose: the fallback's choice is no longer to be said.
        if (file.ambiguous !== undefined) {
          file.ambiguous = undefined;
          this.syncFileNotices();
        }
        this.editor.statusChanged();
        return undefined;
      },
    });
    // `editor.end_of_line`: the file's, as it was read (`FileState.eol`); `:set editor.end_of_line false`
    // changes how it is written, as in Vim.
    options.bind("editor.end_of_line", {
      get: (buffer) =>
        (this.editor.texts.models.get(buffer.id)?.file ?? NO_FILE).eol,
      set: (buffer, value) => {
        const loaded = this.editor.texts.models.get(buffer.id);
        const file = loaded?.file;
        if (loaded === undefined || file === undefined)
          return `editor.end_of_line ${IS_FILES_OWN}`;
        const was = this.written(loaded, file);
        file.eol = value as boolean;
        // As another encoding: a change the file does not have yet.
        if (this.written(loaded, file) !== was) loaded.unsaved();
        this.editor.statusChanged();
        return undefined;
      },
    });
  }

  /** A file buffer's file: on the machine, or a container file. */
  fileOf(buffer: BufferId): FileRef {
    const file = bufferOf(this.editor.session, buffer).file;
    if (file === undefined)
      throw new Error(`editor page: buffer ${String(buffer)} has no file`);
    return file;
  }

  /** A file buffer's model, still the one `loaded` is (not unloaded meanwhile). */
  private still(loaded: Loaded): boolean {
    return this.editor.texts.models.get(loaded.number) === loaded;
  }

  /** A file's text from main, or that it could not be read (`failedRead`). */
  private read(
    file: FileRef,
    encoding: TextEncoding | undefined,
    large: boolean,
  ): Promise<EditorFileReadWire> {
    return this.editor.ports
      .readFile(file, this.decoding(encoding), large)
      .catch(failedRead);
  }

  /** `read` of a file whatever its size. */
  private async readWhole(
    file: FileRef,
    encoding?: TextEncoding,
  ): Promise<Exclude<EditorFileReadWire, { readonly kind: "large" }>> {
    const read = await this.read(file, encoding, true);
    if (read.kind === "large")
      throw new Error("editor page: a read with large came back large");
    return read;
  }

  /**
   * Read a file buffer's text into its new model. One past the large-file
   * confirmation limit (VS Code's: `CONFIRM_REMOTE_BYTES` on another machine) is
   * read once the person says so in the quick pick, as VS Code's "Open
   * Anyway"; the buffer is loading meanwhile, so what is typed waits. How
   * long the read may take is main's (`runtime.readFile`).
   */
  readFile(loaded: Loaded, large = false, encoding?: TextEncoding): void {
    const file = this.fileOf(loaded.number);
    if (file.on === "toolchain") this.editor.askContainerName();
    void this.read(file, encoding, large).then((read) => {
      if (!this.still(loaded)) return;
      if (read.kind === "large") void this.askLarge(loaded, read.bytes);
      else this.takeRead(loaded, read);
    });
  }

  /** Read the file of a buffer that was not opened as at first: its windows wait for it again. */
  private readAnew(
    loaded: Loaded,
    file: FileState,
    encoding?: TextEncoding,
  ): void {
    file.status = { kind: "loading" };
    if (this.fileFailures.delete(readKey(loaded.number)))
      this.syncFileNotices();
    this.editor.update((now) =>
      updateBuffer(now, loaded.number, { readOnly: undefined }),
    );
    // Large or not, the person has said to open it.
    this.readFile(loaded, true, encoding);
  }

  /** Why buffer `buffer`'s file was not opened, while it is not. */
  unopened(buffer: BufferId): UnopenedFile | undefined {
    const status = this.editor.texts.models.get(buffer)?.file?.status;
    if (status?.kind !== "refused") return undefined;
    return unopenedOf(
      this.editor.nameOf(buffer),
      status,
      status.again === undefined
        ? undefined
        : {
            label: status.again,
            run: () => {
              this.readFileAgain(buffer);
              this.editor.afterFiles();
            },
          },
    );
  }

  /** A large file: open it anyway, or not (it is then refused, read-only, as a file that is too large). */
  private async askLarge(loaded: Loaded, bytes: number): Promise<void> {
    const name = this.editor.nameOf(loaded.number);
    const size = megabytes(bytes);
    const file = loaded.file;
    if (file === undefined) return;
    file.status = { kind: "loading", asking: true };
    this.editor.afterFiles();
    const title = `${name} はとても大きなファイルです（${size}）`;
    const answer = await this.editor.ports.ask({
      title,
      // What is drawn is the question, its first line the heading.
      question: `${title}\nファイル全体を接続経由で読み込みます。大きなファイルでは一部の機能をオフにします。`,
      rows: [
        { label: OPEN_ANYWAY, english: "Open Anyway" },
        { label: "開かない", english: "Don't Open", refuses: true },
      ],
    });
    if (!this.still(loaded)) return;
    file.status = { kind: "loading" };
    if (answer === 0) {
      this.readFile(loaded, true);
      this.editor.afterFiles();
      return;
    }
    this.takeRead(
      loaded,
      {
        kind: "refused",
        reason: `大きすぎるため（${size}）開いていません`,
      },
      OPEN_ANYWAY,
    );
  }

  private takeRead(
    loaded: Loaded,
    read: Exclude<EditorFileReadWire, { readonly kind: "large" }>,
    /** What reads a refused one again. */
    again = read.kind === "refused" && read.failed ? RETRY_LABEL : undefined,
  ): void {
    const file = loaded.file;
    if (!file) return;
    // A read that came back: a failed one before it no longer holds (one
    // that failed again says so anew, `sayRefused`).
    if (this.fileFailures.delete(readKey(loaded.number)))
      this.syncFileNotices();
    if (read.kind === "text" && !this.editor.keeps(loaded.number)) {
      const joined = joinBuffer(this.editor.session, loaded.number, read.real);
      if (joined !== undefined) {
        this.join(loaded, joined);
        return;
      }
    }
    if (this.editor.restoreKept(loaded, file, read)) {
      this.readDone(loaded);
      this.editor.afterFiles();
      return;
    }
    const name = this.editor.nameOf(loaded.number);
    switch (read.kind) {
      case "text":
        // Its windows start again at the session's cursors, on the text.
        this.editor.texts.retext(loaded, this.taken(loaded, file, read));
        break;
      case "absent":
        file.status = { kind: "ready" };
        file.base = null;
        file.eol = true;
        file.empty = true;
        break;
      case "refused":
        file.status = { ...read, ...(again === undefined ? {} : { again }) };
        this.editor.update((now) =>
          updateBuffer(now, loaded.number, { readOnly: true }),
        );
        // A window that shows it says so itself (`unopened`).
        if (
          read.failed === true ||
          !isShown(this.editor.session, loaded.number)
        )
          this.sayRefused(name, read, loaded.number);
        break;
    }
    this.readDone(loaded);
    this.editor.afterFiles();
  }

  /** `loaded`'s file was read: its text (`takeText`), and where the file is. */
  private taken(loaded: Loaded, file: FileState, read: ReadText): string {
    const { number } = loaded;
    const { real, links } = bufferOf(this.editor.session, number);
    if (read.real !== real)
      this.editor.update((now) =>
        updateBuffer(now, number, {
          real: read.real,
          // Another file than the links led to, unless it was not known.
          links: real === undefined ? links : undefined,
        }),
      );
    return takeText(file, read);
  }

  /** `loaded` is the file of another buffer (`joinBuffer`): who waits for its read waits for the other's. */
  private join(
    loaded: Loaded,
    { step, into }: NonNullable<ReturnType<typeof joinBuffer>>,
  ): void {
    const waiting = this.reads.get(loaded.number) ?? [];
    this.reads.delete(loaded.number);
    this.editor.join(loaded.number, into, step);
    void this.whenRead(into).then(() => {
      const file = this.editor.texts.models.get(into)?.file;
      for (const one of waiting) hearRead(file, one);
    });
  }

  /** Whoever waits for `loaded`'s read (`EditTarget.load`) hears how it went. */
  private readDone(loaded: Loaded): void {
    const waiting = this.reads.get(loaded.number);
    if (waiting === undefined) return;
    this.reads.delete(loaded.number);
    for (const one of waiting) hearRead(loaded.file, one);
  }

  /** `one` hears how the read of buffer `buffer`'s file went, once it is read (or the buffer unloaded). */
  awaitRead(buffer: BufferId, one: ReadWaiter): void {
    const waiting = this.reads.get(buffer) ?? [];
    waiting.push(one);
    this.reads.set(buffer, waiting);
  }

  /**
   * Settled once buffer `buffer`'s file is read (or refused, or the buffer
   * unloaded): at once for a buffer with no read under way. Something said
   * at a window's cursor waits for it (`drops.ts`): the text arriving would
   * close a float opened before.
   */
  whenRead(buffer: BufferId): Promise<void> {
    const loaded = this.editor.texts.models.get(buffer);
    if (loaded?.beingRead !== true) return Promise.resolve();
    return new Promise((settle) => {
      this.awaitRead(buffer, {
        resolve: settle,
        reject: () => {
          settle();
        },
      });
    });
  }

  /** Buffer `buffer` was unloaded: whoever waits for its read hears so. */
  unloaded(buffer: BufferId): void {
    for (const one of this.reads.get(buffer) ?? [])
      one.reject(new Refusal("読み終わる前にバッファが閉じられました"));
    this.reads.delete(buffer);
  }

  /**
   * A file that was not opened: refused for what it is (a directory,
   * binary, too large) is a reply to opening it, DevHub's notice; a read
   * that itself failed (the machine, the connection) of a buffer is a fact
   * of that buffer (`readKey`) until it is read, with 再試行: its page's
   * notice (`syncFileNotices`), but where a window that never got the file
   * says it in its place (`unopened`).
   */
  private sayRefused(
    name: string,
    read: Extract<EditorFileReadWire, { kind: "refused" }>,
    buffer?: BufferId,
  ): void {
    if (read.failed === true && buffer !== undefined) {
      this.fileFailures.set(readKey(buffer), {
        buffer,
        notice: {
          key: readKey(buffer),
          level: "error",
          ...unopenedOf(name, read),
          actions: [
            {
              label: RETRY_LABEL,
              run: () => {
                this.readFileAgain(buffer);
              },
            },
          ],
        },
      });
      this.syncFileNotices();
      return;
    }
    this.editor.report(unopenedOf(name, read));
  }

  /**
   * How a read takes a file's bytes as text (`Decoding`): in
   * `encoding` (`:reopen`), else in the encoding found, with
   * `editor.fallback_encoding` when Shift_JIS and EUC-JP both read it.
   */
  decoding(encoding?: TextEncoding): Decoding {
    return {
      fallback: this.editor.options.getGlobal(
        "editor.fallback_encoding",
      ) as FallbackEncoding,
      ...(encoding === undefined ? {} : { encoding }),
    };
  }

  /** The text `:w` writes of `loaded` (`writtenText`: `editor.end_of_line`, `editor.fix_end_of_line`). */
  written(loaded: Loaded, file: FileState): string {
    return writtenText(
      loaded.model.getValue(),
      loaded.model.getEOL(),
      file,
      this.editor.options.get(
        "editor.fix_end_of_line",
        new MonacoBuffer(loaded.number, loaded.model),
      ) as boolean,
    );
  }

  /** Whether `:w` of buffer `buffer` would leave its last line ended (`written`): not of an empty file, nor of one read without that it leaves so. */
  finalLineEnd(buffer: BufferId): boolean {
    const loaded = this.editor.texts.models.get(buffer);
    return (
      loaded?.file !== undefined &&
      this.written(loaded, loaded.file).endsWith("\n")
    );
  }

  /** Whether the buffer's file may be written; why not is said. */
  private writable(buffer: BufferId, file: FileState): boolean {
    const why = unwritable(file);
    if (why !== undefined)
      this.editor.report({
        summary: writeFailedSummary(this.editor.nameOf(buffer)),
        detail: why,
      });
    return why === undefined;
  }

  /**
   * `:w[!]`: the text to main, checked against the hash it was read at. One at
   * a time per buffer: one more while another is under way is written once that
   * has landed, over what it left, and takes the place of one waiting already.
   */
  private writeFile(buffer: BufferId, force: boolean): Promise<boolean> {
    const loaded = this.editor.texts.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.editor.stepFailed(vimError.noFileName);
      return Promise.resolve(false);
    }
    if (!this.writable(buffer, file)) return Promise.resolve(false);
    const name = this.editor.nameOf(buffer);
    const save: Save = {
      loaded,
      file,
      request: {
        file: this.fileOf(buffer),
        text: this.written(loaded, file),
        encoding: file.encoding,
        bom: file.bom,
        force,
      },
      name,
      version: loaded.version,
    };
    const under = this.saving.get(buffer);
    if (under === undefined) return this.save(buffer, save);
    const { next } = under;
    if (next !== undefined) {
      // A `:w!` that waits is not taken back by the `:w` after it.
      const forced = force || next.save.request.force;
      next.save = { ...save, request: { ...save.request, force: forced } };
      return next.landed;
    }
    let begun: NextSave["begun"] = () => undefined;
    const landed = new Promise<boolean>((settle) => {
      begun = settle;
    });
    under.next = { save, landed, begun };
    return landed;
  }

  private save(buffer: BufferId, save: Save): Promise<boolean> {
    const { loaded, version } = save;
    const { text, force } = save.request;
    const { file } = save;
    // Whether the buffer still is of the file this was asked of: `:sav` makes
    // it of another, which has a later text than this.
    const its = () => this.still(loaded) && loaded.file === file;
    // One that waited its turn writes the text of when it was asked for, to
    // where its file is by now (a rename).
    const here = its();
    const request = here
      ? { ...save.request, file: this.fileOf(buffer) }
      : save.request;
    const name = here ? this.editor.nameOf(buffer) : save.name;
    const under: { next?: NextSave } = {};
    this.saving.set(buffer, under);
    const done = (written: EditorFileWrittenWire): boolean => {
      // Before anything else: the one that waits is written over this.
      if (written.kind === "written") file.base = written.hash;
      this.saving.delete(buffer);
      if (under.next !== undefined)
        under.next.begun(this.save(buffer, under.next.save));
      if (!this.still(loaded)) return false;
      if (!its()) {
        // Nothing of the buffer's file now: said, and there is no more to do.
        if (written.kind !== "written")
          this.editor.report(
            written.kind === "changed"
              ? changedNotice(name)
              : unwrittenNotice(name, written),
          );
        this.editor.afterFiles();
        return written.kind === "written";
      }
      let landed = false;
      switch (written.kind) {
        case "written":
          landed = true;
          file.empty = text === "";
          file.gone = undefined;
          loaded.saved(version);
          conflicts(this.editor, buffer, undefined);
          this.fileFailures.delete(writeKey(buffer));
          this.syncFileNotices();
          this.editor.saved(buffer);
          break;
        case "changed": {
          // The choice comes up now, whether or not main has told of the
          // change yet; and the write is answered: at the cursor of the
          // window that asked, else (`:wa`) as a notice.
          conflicts(this.editor, buffer, "unread");
          this.syncFileNotices();
          this.askAgain(buffer);
          const changed = changedNotice(name);
          if (this.editor.currentBuffer() === buffer)
            this.editor.sayCannot(`${changed.summary}。${changed.detail}`);
          else this.editor.report(changed);
          break;
        }
        case "failed":
          this.fileFailures.set(writeKey(buffer), {
            buffer,
            notice: {
              key: writeKey(buffer),
              level: "error",
              ...unwrittenNotice(name, written),
              actions: [
                {
                  label: RETRY_LABEL,
                  run: () => {
                    void this.writeOwn(buffer, force);
                  },
                },
              ],
            },
          });
          this.syncFileNotices();
          break;
      }
      this.editor.afterFiles();
      return landed;
    };
    return this.writtenByMain({ ...request, hash: file.base }).then(done);
  }

  /** What became of `request`, written by main: one main refuses failed too. */
  private writtenByMain(
    request: Parameters<EditorPagePorts["writeFile"]>[0],
  ): Promise<EditorFileWrittenWire> {
    return this.editor.ports.writeFile(request).catch((error: unknown) => ({
      kind: "failed",
      reason: failureWords(error),
    }));
  }

  /** `:w[!]` of `buffer` to its own file (`writeFile`), under way until it lands. */
  writeOwn(buffer: BufferId, force: boolean): Promise<boolean> {
    return this.tracked(buffer, this.writeFile(buffer, force));
  }

  /** Note `write` as under way for `buffer` until it lands. */
  private tracked(buffer: BufferId, write: Promise<boolean>): Promise<boolean> {
    this.inflight.set(write, buffer);
    void write.finally(() => {
      this.inflight.delete(write);
    });
    return write;
  }

  /** The buffers a write of is queued or under way. */
  writing(queue: readonly SessionEffect[]): ReadonlySet<BufferId> {
    const set = new Set<BufferId>(this.inflight.values());
    for (const e of queue)
      if (e.type === "writeBuffer" || e.type === "writeFile") set.add(e.buffer);
    return set;
  }

  /**
   * A command that waits for the writes under way (`WaitingCommand`): once
   * those of its buffers have all landed, given on the session as it is then
   * (`goOn`). A write that failed has said so, and nothing is let go of.
   */
  givenAfter(then: WaitingCommand): void {
    const on = waitsOn(this.editor.session, then);
    const writes = [...this.inflight].flatMap(([write, buffer]) =>
      on === undefined || on === buffer ? [write] : [],
    );
    void Promise.all(writes).then((landed) => {
      if (!landed.every(Boolean)) return;
      const now = goOn(this.editor.session, then);
      if (now !== undefined) this.editor.runStep(now.step, now);
    });
  }

  /**
   * `:e!`: the file's text again, as one undo step; the buffer's
   * changes stay one `u` away. `encoding` (`:reopen`): read in it.
   */
  readFileAgain(buffer: BufferId, encoding?: TextEncoding): void {
    const loaded = this.editor.texts.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.editor.stepFailed(vimError.noFileName);
      return;
    }
    // It is being read already.
    if (loaded.beingRead) return;
    if (file.status.kind === "refused") {
      this.readAnew(loaded, file, encoding);
      return;
    }
    const name = this.editor.nameOf(buffer);
    // A loaded buffer was opened already, large or not.
    void this.readWhole(this.fileOf(buffer), encoding).then((read) => {
      if (!this.still(loaded)) return;
      // As `takeRead`: the read came back, so the failed one before it is over.
      if (this.fileFailures.delete(readKey(buffer))) this.syncFileNotices();
      if (read.kind === "absent") {
        fileGone(this.editor, loaded, file);
      } else if (read.kind === "refused") {
        this.sayRefused(name, read, buffer);
      } else {
        this.reload(loaded, file, read);
      }
      this.editor.afterFiles();
    });
  }

  /** The buffer's text over the file's, whatever is there (`:w!`). */
  overwrite(buffer: BufferId): void {
    void this.writeOwn(buffer, true);
  }

  /** What ends a conflict of `buffer`: the file's text, or the buffer's. */
  conflictAnswers(buffer: BufferId): readonly NoticeAction[] {
    return [
      {
        label: "再読み込み",
        run: () => {
          this.readFileAgain(buffer);
        },
      },
      {
        label: "上書き保存",
        run: () => {
          this.overwrite(buffer);
        },
      },
    ];
  }

  /** Which text of the disk's `buffer` is in conflict with; none: it is in none. */
  conflictOf(buffer: BufferId): string | undefined {
    return this.editor.session.buffers.get(buffer)?.conflict?.diskHash;
  }

  /**
   * `buffer`'s file as it is now, as the buffer would hold it, which is left
   * as it is; none, said, when there is no text to be had.
   */
  async diskText(buffer: BufferId): Promise<string | undefined> {
    const encoding = this.editor.texts.models.get(buffer)?.file?.encoding;
    const read = await this.readWhole(this.fileOf(buffer), encoding);
    const name = this.editor.nameOf(buffer);
    switch (read.kind) {
      case "text":
        return bufferText(read.text).text;
      case "refused":
        this.sayRefused(name, read);
        break;
      case "absent":
        this.editor.report({ summary: goneSummary(name) });
        break;
    }
    this.editor.afterFiles();
    return undefined;
  }

  /** A followed file changed on disk: the external-change policy (`files.ts`). */
  fileChanged(change: EditorFileChangeWire): void {
    for (const loaded of [...this.editor.texts.models.values()]) {
      const file = loaded.file;
      const entry = this.editor.session.buffers.get(loaded.number);
      const ref = entry?.file;
      if (!file || entry === undefined || !sameFile(ref, change.file)) continue;
      const action = externalChange(
        file,
        {
          modified: loaded.modified,
          conflict: entry.conflict !== undefined,
        },
        change.read,
      );
      switch (action.kind) {
        case "none":
          break;
        case "settled":
          conflicts(this.editor, loaded.number, undefined);
          break;
        case "reload":
          this.reload(loaded, file, action.read);
          break;
        case "conflict":
          file.gone = undefined;
          conflicts(this.editor, loaded.number, action.diskHash);
          break;
        case "deleted":
          fileGone(this.editor, loaded, file);
          break;
      }
    }
    this.editor.afterFiles();
  }

  /**
   * Whether `text` takes a new model rather than the least edits to this
   * one: only when it crosses Monaco's large-file threshold, either way
   * (the mode is decided when Monaco makes a model: `isTooLargeForTokenization`),
   * and the buffer has its saved text (unmodified), so its undo has nothing
   * of the person's to lose. Otherwise the reload is the least edits, one
   * undo step, cursors and marks kept; a modified buffer's changes stay one
   * `u` away.
   */
  private retextInstead(loaded: Loaded, text: string): boolean {
    if (loaded.modified) return false;
    return isLargeModel(loaded.model) !== (textClass(text) === "large");
  }

  /**
   * The windows on `loaded` wrap as a text of `text`'s size is wrapped
   * (`wrappingFor`), before the text becomes it: a buffer grown past the
   * DOM's measure is wrapped by count, so its new lines are not measured.
   */
  private wrapFor(loaded: Loaded, text: string): void {
    const want = textClass(text) === "advanced" ? "advanced" : "simple";
    for (const m of this.editor.mounted.values())
      if (
        m.model === loaded.model &&
        m.editor.getOption(monaco.editor.EditorOption.wrappingStrategy) !== want
      )
        m.editor.updateOptions({ wrappingStrategy: want });
  }

  /** `loaded`'s text becomes `text` (`BufferTexts.become`), its windows wrapped for it first. */
  private become(loaded: Loaded, text: string) {
    this.wrapFor(loaded, text);
    return this.editor.texts.become(loaded, text);
  }

  /** The disk's text over the buffer's: nothing is left to conflict with. */
  private reload(loaded: Loaded, file: FileState, read: ReadText): void {
    this.reloadText(loaded, this.taken(loaded, file, read));
    conflicts(this.editor, loaded.number, undefined);
  }

  /** A file's new text (`become`), the buffer unmodified at it. */
  private reloadText(loaded: Loaded, text: string): void {
    if (this.retextInstead(loaded, text)) {
      this.editor.texts.retext(loaded, text);
      return;
    }
    const { edits, before } = this.become(loaded, text);
    loaded.saved();
    if (edits.length === 0) return;
    for (const [m, set] of before) {
      this.editor.run(m, () => {
        m.engine.handleViewCursors(cursorsThrough(set, edits));
      });
    }
  }

  /**
   * `:w {file}`, `:w >>`, `:[range]w`, `:sav`: the lines to `path`.
   * The file is read first: one that is there is not overwritten without
   * `force` (E13). An append is the file's text and the lines, so the file is
   * read however large it is, and written only over what was read, `!` or not
   * (E949 when it changed meanwhile). Only `rename` makes
   * the buffer that file and saved; otherwise the buffer is left as it is.
   */
  writeElsewhere(e: Extract<SessionEffect, { type: "writeFile" }>): void {
    void this.tracked(e.buffer, this.elsewhere(e));
  }

  private elsewhere(
    e: Extract<SessionEffect, { type: "writeFile" }>,
  ): Promise<boolean> {
    const loaded = this.editor.texts.models.get(e.buffer);
    if (!loaded) return Promise.resolve(false);
    // What stands in for a file that is not read is not its text.
    if (loaded.file !== undefined && !this.writable(e.buffer, loaded.file))
      return Promise.resolve(false);
    const text = rangeText(
      loaded.model.getLinesContent(),
      loaded.model.getEOL(),
      e.spans,
      this.written(loaded, loaded.file ?? NO_FILE),
    );
    const version = loaded.version;
    const name = relativeTo(this.editor.session.root, e.path);
    const stop = (notice: Notice) => {
      this.editor.report(notice);
      this.editor.afterFiles();
    };
    // As the command asked, and again: the file may have been opened since.
    const another = (path: string) =>
      hadByAnother(this.editor.session, e.buffer, path, e.rename);
    const file = machineFile(e.path);
    const reading = e.append
      ? this.readWhole(file)
      : this.read(file, undefined, false);
    return reading.then((read): Promise<boolean> | boolean => {
      if (!this.still(loaded)) return false;
      const real = read.kind === "text" ? read.real : undefined;
      if (another(real ?? e.path)) {
        stop({ summary: writeFailedSummary(name), detail: ANOTHER_DETAIL });
        return false;
      }
      let out = text;
      let hash: string | null = null;
      let { encoding, bom } = loaded.file ?? NO_FILE;
      switch (read.kind) {
        case "refused":
          this.sayRefused(name, read);
          this.editor.afterFiles();
          return false;
        case "absent":
          break;
        case "large":
          if (!e.force) {
            stop(this.existsNotice(name, e));
            return false;
          }
          break;
        case "text":
          if (!e.append && !e.force) {
            stop(this.existsNotice(name, e));
            return false;
          }
          hash = read.hash;
          if (e.append) {
            out = appendText(read.text, text);
            encoding = read.encoding;
            bom = read.bom;
          }
          break;
      }
      const done = (written: EditorFileWrittenWire): boolean => {
        if (!this.still(loaded)) return false;
        switch (written.kind) {
          case "written":
            if (e.rename && another(real ?? e.path)) {
              stop({
                summary: `${name} に書き込みましたが、このバッファのファイルにはしていません`,
                detail: ANOTHER_DETAIL,
              });
              return false;
            }
            if (e.rename) {
              loaded.file = {
                status: { kind: "ready" },
                base: written.hash,
                encoding,
                bom,
                eol: (loaded.file ?? NO_FILE).eol,
                empty: out === "",
              };
              loaded.saved(version);
              this.editor.update((now) =>
                updateBuffer(fileIsNow(now, e.buffer, file), e.buffer, {
                  readOnly: undefined,
                  conflict: undefined,
                }),
              );
              this.tellMain();
            }
            this.editor.afterFiles();
            return true;
          case "changed":
            stop(
              e.append
                ? { summary: changedSummary(name), detail: APPEND_DETAIL }
                : this.existsNotice(name, e),
            );
            return false;
          case "failed":
            stop({
              ...unwrittenNotice(name, written),
              // Nothing appends to a file whose version cannot be told.
              ...(e.append ? { detail: written.reason } : {}),
            });
            return false;
        }
      };
      return this.writtenByMain({
        file: machineFile(e.path),
        text: out,
        encoding,
        bom,
        hash,
        force: e.force && !e.append,
      }).then(done);
    });
  }

  /** `:w {file}` onto a file that is there: asked, as Save As asks (上書き). */
  private existsNotice(
    name: string,
    e: Extract<SessionEffect, { type: "writeFile" }>,
  ): Notice {
    return {
      // A question with its answer, not a failure.
      level: "info",
      summary: `${name} は既にあります。`,
      actions: [
        {
          label: "上書き",
          run: () => {
            this.writeElsewhere({ ...e, force: true, append: false });
          },
        },
      ],
    };
  }

  /** `:r {file}`: its lines below each line of `after`, one undo step, the cursors on the first of each. */
  readInto(e: Extract<SessionEffect, { type: "readFileInto" }>): void {
    const loaded = this.editor.texts.models.get(e.buffer);
    if (!loaded) return;
    const name = relativeTo(this.editor.session.root, e.path);
    void this.readWhole(machineFile(e.path)).then((read) => {
      if (!this.still(loaded)) return;
      if (read.kind === "absent") {
        this.editor.say(`${name} はありません。`);
      } else if (read.kind === "refused") {
        this.sayRefused(name, read);
      } else {
        const file = splitLines(read.text);
        if (file.length > 0) {
          const inserted = insertLines(
            loaded.model.getLinesContent(),
            e.after,
            file,
          );
          const text = inserted.lines.join(loaded.model.getEOL());
          if (!isLargeModel(loaded.model) && textClass(text) === "large") {
            // Past Monaco's large-file threshold: a new model, in its
            // large-file mode. Its undo starts here (`u` cannot go back
            // across it), and it is modified until written.
            this.editor.texts.retext(loaded, text);
            loaded.unsaved();
            // Said once its windows are on the new model.
            this.editor.afterFiles();
            // What the screen does not show: undo stops here.
            this.editor.say(
              `「${name}」は大きなファイルになりました。ここより前の変更は元に戻せません。`,
            );
            this.editor.afterFiles();
            return;
          }
          const { edits, before } = this.become(loaded, text);
          const here = this.editor.session.current;
          for (const [m, set] of before) {
            this.editor.run(m, () => {
              if (m.window !== here) {
                m.engine.handleViewCursors(cursorsThrough(set, edits));
                return;
              }
              const cursors = inserted.first.map((line) => {
                const text = inserted.lines[line - 1] ?? "";
                const column = firstNonBlankIndex(text) + 1;
                const pos = { lineNumber: line, column };
                return { head: pos, anchor: pos };
              });
              m.engine.handleViewCursors({
                cursors,
                primary: cursors.length - 1,
              });
            });
          }
        }
      }
      this.editor.afterFiles();
    });
  }

  /** Tell main which files to follow and which buffers are modified. */
  tellMain(): void {
    const s = this.editor.session;
    const files = new Map<string, FileRef>();
    for (const loaded of this.editor.texts.models.values()) {
      const entry = s.buffers.get(loaded.number);
      const file = entry?.file;
      if (file !== undefined && loaded.textAbsent === undefined)
        files.set(fileKey(file), file);
    }
    this.watched.set(
      [...files.keys()].sort().map((key) => {
        const { on, path } = files.get(key)!;
        return { on, path };
      }),
    );
    this.modifiedNames.set(
      [...s.buffers.values()]
        .filter(isModified)
        .map((entry) => bufferName(s, entry)),
    );
  }

  /**
   * What stands about the buffers' files (`files.ts`), each while it holds: a
   * conflict (the file changed on disk and the buffer too, with 差分を見る,
   * 再読み込み and 上書き保存), a file gone from disk (with 保存, which writes it back),
   * a close its unsaved changes stopped (`askUnsaved`), and a read or a write
   * that failed (said where it failed, with 再試行) until the buffer is read
   * or written. A buffer unloaded takes its facts
   * with it.
   *
   * It is said where the file is: over the text of every window that shows
   * it (`asks`, `FileAsks.tsx`), until it no longer holds; put aside there,
   * its mark in the status bar brings it back (`mark`). One that began
   * where the person could not see it (a tab behind, a buffer no window
   * shows) is a page notice as well (`docs/page-notices.md`), of a window
   * that shows it, else of the Editor's current one: the page the person
   * reaches it from. With no window drawn they wait for one.
   */
  syncFileNotices(): void {
    const facts = this.fileFacts();
    const s = this.editor.session;
    // The windows drawn in their places: a slot is its page's, which hosts
    // its notices.
    const windows = [...s.windows.values()].filter((one) =>
      this.editor.drawn(one.id),
    );
    const home = windows.find((one) => one.id === s.current) ?? windows[0];
    const holding = new Set<string>();
    const now = new Map<WindowId, PageNotice[]>();
    for (const [buffer, list] of facts) {
      const showing = windows.filter((one) => one.buffer === buffer);
      const at = (showing[0] ?? home)?.id;
      for (const { notice } of list) {
        holding.add(notice.key);
        if (at === undefined) continue;
        let stands = this.standing.get(notice.key);
        if (stands === undefined) {
          const seen = showing.some((one) => this.editor.inView(one.id));
          stands = { unseen: !seen, aside: false };
          this.standing.set(notice.key, stands);
        }
        if (stands.unseen) now.set(at, [...(now.get(at) ?? []), notice]);
      }
    }
    for (const key of [...this.standing.keys()])
      if (!holding.has(key)) this.standing.delete(key);
    this.facts = facts;
    for (const window of [...this.fileNoticesSaid.keys()])
      if (!now.has(window)) {
        this.fileNoticesSaid.delete(window);
        this.editor.ports.declareNotices(window, []);
      }
    for (const [window, notices] of now) {
      const words = JSON.stringify(
        notices.map((one) => [
          one.key,
          one.summary,
          one.detail,
          one.actions?.map((action) => action.label),
        ]),
      );
      if (this.fileNoticesSaid.get(window)?.words === words) continue;
      this.fileNoticesSaid.set(window, { words, notices });
      this.editor.ports.declareNotices(window, notices);
    }
  }

  /** Every buffer's facts now. */
  private fileFacts(): ReadonlyMap<BufferId, readonly FileFact[]> {
    const s = this.editor.session;
    const facts = new Map<BufferId, FileFact[]>();
    const say = (buffer: BufferId, notice: PageNotice, mark?: string) => {
      const said = facts.get(buffer) ?? [];
      said.push({ notice, ...(mark === undefined ? {} : { mark }) });
      facts.set(buffer, said);
    };
    const holding = new Set<string>();
    for (const loaded of this.editor.texts.models.values()) {
      const file = loaded.file;
      const entry = s.buffers.get(loaded.number);
      if (file === undefined || entry === undefined) continue;
      const n = loaded.number;
      const name = bufferName(s, entry);
      if (entry.conflict !== undefined)
        say(
          n,
          {
            key: conflictKey(n),
            // Nothing failed: a choice only the person can make.
            level: "info",
            summary: conflictSummary(name),
            detail: CONFLICT_DETAIL,
            actions: [
              {
                label: "差分を見る",
                run: () => {
                  this.editor.compare(n);
                },
              },
              ...this.conflictAnswers(n),
            ],
          },
          "競合",
        );
      else if (file.gone === true)
        say(
          n,
          {
            key: goneKey(n),
            level: "error",
            summary: goneSummary(name),
            detail: GONE_DETAIL,
            actions: [
              {
                label: "保存",
                run: () => {
                  void this.writeOwn(n, false);
                },
              },
            ],
          },
          "削除済み",
        );
      const other = file.ambiguous;
      if (other !== undefined)
        say(n, {
          key: encodingKey(n),
          level: "info",
          summary: ambiguousSummary(name, file.encoding, other),
          detail: AMBIGUOUS_DETAIL,
          actions: [
            {
              label: `${encodingLabel(other)} で開き直す`,
              run: () => {
                this.readFileAgain(n, other);
              },
            },
          ],
          close: () => {
            file.ambiguous = undefined;
            this.syncFileNotices();
          },
        });
      // A failed read or write holds while its buffer is loaded, until the
      // buffer is read (`takeRead`, `readFileAgain`) or written.
      holding.add(readKey(n));
      holding.add(writeKey(n));
    }
    for (const [n, ask] of [...this.unsavedAsks]) {
      const entry = s.buffers.get(n);
      if (
        entry === undefined ||
        !isModified(entry) ||
        s.windows.get(ask.window)?.buffer !== ask.shown
      ) {
        this.unsavedAsks.delete(n);
        continue;
      }
      say(n, {
        key: unsavedKey(n),
        // Nothing failed: a choice only the person can make.
        level: "info",
        summary: unsavedWords(bufferName(s, entry)),
        actions: ask.actions,
        close: () => {
          this.unsavedAsks.delete(n);
          this.syncFileNotices();
          this.editor.statusChanged();
        },
      });
    }
    for (const [key, failure] of [...this.fileFailures]) {
      if (!holding.has(key)) this.fileFailures.delete(key);
      // A window that never got the file says so in its place (`unopened`).
      else if (
        key !== readKey(failure.buffer) ||
        this.unopened(failure.buffer) === undefined ||
        !isShown(this.editor.session, failure.buffer)
      )
        say(
          failure.buffer,
          failure.notice,
          key === writeKey(failure.buffer) ? "保存失敗" : "読み込み失敗",
        );
    }
    return facts;
  }

  /**
   * The unsaved-changes question: a fact of `buffer` for as long as it has
   * those changes and the window the command was given in shows what it
   * showed. Saved, read again (`:e!`), undone or closed, it goes.
   */
  askUnsaved(buffer: BufferId, ask: UnsavedAsk): void {
    // Asked anew: it is seen, or not, from where the person is now.
    this.standing.delete(unsavedKey(buffer));
    this.unsavedAsks.set(buffer, ask);
    this.syncFileNotices();
    this.editor.statusChanged();
  }

  /** What `buffer`'s windows say over its text: its facts, but those put aside. */
  asks(buffer: BufferId): readonly PageNotice[] {
    return (this.facts.get(buffer) ?? [])
      .filter(({ notice }) => this.standing.get(notice.key)?.aside !== true)
      .map(({ notice }) => ({
        ...notice,
        close:
          notice.close ??
          (() => {
            const stands = this.standing.get(notice.key);
            if (stands !== undefined) stands.aside = true;
            this.editor.statusChanged();
          }),
      }));
  }

  /** What stands about `buffer`'s file, for its status item: in a word, in full, and brought back over the text. */
  mark(buffer: BufferId): FileStatusMark | undefined {
    const marked = (this.facts.get(buffer) ?? []).filter(
      (one) => one.mark !== undefined,
    );
    if (marked.length === 0) return undefined;
    return {
      text: marked.map((one) => one.mark).join(" · "),
      detail: marked.map((one) => one.notice.summary).join("\n"),
      press: () => {
        this.askAgain(buffer);
      },
    };
  }

  /** What was put aside of `buffer`'s file is over its text again. */
  private askAgain(buffer: BufferId): void {
    for (const { notice } of this.facts.get(buffer) ?? []) {
      const stands = this.standing.get(notice.key);
      if (stands !== undefined) stands.aside = false;
    }
    this.editor.statusChanged();
  }

  /** Every buffer's facts as last read (the probe's). */
  allFacts(): ReadonlyMap<BufferId, readonly FileFact[]> {
    return this.facts;
  }

  /** The Editor stopping: its windows' page notices go with it. */
  endFileNotices(): void {
    for (const window of [...this.fileNoticesSaid.keys()])
      this.editor.ports.declareNotices(window, []);
    this.fileNoticesSaid.clear();
  }
}
