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

import type { Decoding } from "../../model/textEncoding";
import { RETRY_LABEL } from "../../model/noticeWords";
import {
  fileKey,
  fileOfKey,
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
  encodingLabel,
  takesBom,
  type FallbackEncoding,
  type TextEncoding,
} from "../../model/textEncoding";
import type { PageNotice } from "../../shell/pageNotices/registry";
import {
  appendText,
  fileLines,
  insertLines,
  rangeText,
  relativeTo,
} from "../core/fileNames";
import type { OptionStore } from "../core/optionStore";
import { cursorsThrough } from "../core/reload";
import { MonacoBuffer } from "../monaco/buffer";
import { monaco } from "../monaco/load";
import { hadByAnother, joinBuffer, updateBuffer } from "../session/buffers";
import {
  bufferName,
  bufferOf,
  withBuffer,
  type BufferNumber,
  type SessionEffect,
  type Session,
  type SessionStep,
  type WindowId,
  isModified,
} from "../session/model";
import { quitAll } from "../session/quit";
import { unsavedWords } from "../../model/editorSession";
import { closeWindow } from "../session/windows";
import type { BufferTexts } from "./bufferTexts";
import type { EditorPagePorts } from "./controller";
import type { Mounted } from "./editorWindows";
import {
  AMBIGUOUS_DETAIL,
  ambiguousSummary,
  APPEND_DETAIL,
  CHANGED_DETAIL,
  changedSummary,
  CONFLICT_DETAIL,
  bufferText,
  conflictKey,
  conflictSummary,
  encodingKey,
  externalChange,
  GONE_DETAIL,
  goneKey,
  goneSummary,
  takeText,
  loadingFile,
  readKey,
  Told,
  unsavedKey,
  unwritable,
  unwrittenDetail,
  writeFailedSummary,
  writeKey,
  writtenText,
  type FileState,
  type UnopenedFile,
  unopenedOf,
} from "./files";
import { isLargeModel, textClass, type Loaded } from "./loaded";
import type { Notice } from "../../model/notice";
import { Refusal } from "../../model/refusal";
import { failureWords } from "../../shell/failure";
import { firstNonBlankIndex } from "../core/text";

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
  /** The text's version in the model. */
  readonly alt: number;
}

/** The save that waits for the one under way, and who waits for it to land. */
interface NextSave {
  save: Save;
  readonly landed: Promise<boolean>;
  readonly begun: (landed: Promise<boolean>) => void;
}

/** What the buffers' files need of the controller (`EditorController.filesTarget`). */
export interface BufferFilesTarget {
  readonly session: Session;
  readonly texts: BufferTexts;
  readonly mounted: ReadonlyMap<WindowId, Mounted>;
  readonly options: OptionStore;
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
  drawn(window: WindowId): boolean;
  /** Whether the person can see `window`: its tab and its Workspace in front. */
  inView(window: WindowId): boolean;
  /** The current window's buffer. */
  currentBuffer(): BufferNumber | undefined;
  /** What the current window could not do, at its cursor. */
  sayCannot(text: string): void;
  /** The session changed with no effect to carry out. */
  update(change: (session: Session) => Session): void;
  /** A step from outside a command, carried out, or its error said. */
  runStep(step: SessionStep): void;
  /** Run `f` as one engine call of `m`'s. */
  run<T>(m: Mounted, f: () => T): T;
  /** Hot exit: `loaded`'s kept text back on what was read of its file; false when it has none. */
  restoreKept(
    loaded: Loaded,
    file: FileState,
    read: EditorFileReadWire,
  ): boolean;
  /** Whether a kept text is still to come back over buffer `buffer`'s file. */
  keeps(buffer: BufferNumber): boolean;
  /** `step` carried out, which forgets `buffer` for `into`: a place it was opened at is the other's. */
  join(buffer: BufferNumber, into: BufferNumber, step: SessionStep): void;
  askContainerName(): void;
  /** `buffer` beside its file, which changed under it (`diskDiff.ts`). */
  compare(buffer: BufferNumber): void;
  nameOf(buffer: BufferNumber): string;
  /** A buffer's file was written: the language hosts hear of it. */
  saved(buffer: BufferNumber): void;
  say(text: string): void;
  report(notice: Notice): void;
  stepFailed(error: string): void;
  /** What the status bar says of a file changed: drawn again. */
  statusChanged(): void;
  /** What a read, a write or the disk changed, carried out as after a command. */
  afterFiles(): void;
}

/** A command that would lose a buffer's unsaved changes, and what may be answered (`BufferFiles.askUnsaved`). */
export interface UnsavedAsk {
  /** The window the command was given in, and the buffer it showed. */
  readonly window: WindowId;
  readonly shown: BufferNumber;
  readonly actions: NonNullable<PageNotice["actions"]>;
}

export class BufferFiles {
  /** The writes under way, by buffer: what a quit after them waits for. */
  private readonly inflight = new Map<Promise<boolean>, BufferNumber>();
  /**
   * The buffers a `:w` of is under way, each with the one that waits for it to
   * land: until then nobody knows what the next is to be written over.
   */
  private readonly saving = new Map<BufferNumber, { next?: NextSave }>();
  /** Who waits for a buffer's file to be read (`EditTarget.load`). */
  private readonly reads = new Map<
    BufferNumber,
    { resolve(): void; reject(error: Error): void }[]
  >();
  /**
   * The reads and writes that failed, by their key (`readKey`, `writeKey`):
   * facts of their buffer until it is read or written, said with the
   * buffer's other file facts (`syncFileNotices`).
   */
  private readonly fileFailures = new Map<
    string,
    { readonly buffer: BufferNumber; readonly notice: PageNotice }
  >();
  /**
   * The closes that unsaved changes stopped (`askUnsaved`), by the buffer
   * that stops each.
   */
  private readonly unsavedAsks = new Map<BufferNumber, UnsavedAsk>();
  /** The buffers' facts as last read (`syncFileNotices`). */
  private facts: ReadonlyMap<BufferNumber, readonly FileFact[]> = new Map();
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
  private readonly watched: Told;
  private readonly modifiedNames: Told;

  constructor(private readonly editor: BufferFilesTarget) {
    this.watched = new Told((keys) => {
      this.editor.ports.watchFiles(keys.map(fileOfKey));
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
        this.editor.texts.models.get(buffer.id)?.file?.encoding ?? "utf-8",
      set: (buffer, value) => {
        const loaded = this.editor.texts.models.get(buffer.id);
        const file = loaded?.file;
        if (loaded === undefined || file === undefined)
          return "E: editor.encoding はファイルの設定です: このバッファにはファイルがありません";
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
        this.editor.texts.models.get(buffer.id)?.file?.eol ?? true,
      set: (buffer, value) => {
        const file = this.editor.texts.models.get(buffer.id)?.file;
        if (file === undefined)
          return "E: editor.end_of_line はファイルの設定です: このバッファにはファイルがありません";
        file.eol = value as boolean;
        return undefined;
      },
    });
  }

  /** A file buffer's file: on the machine, or a container file. */
  fileOf(buffer: BufferNumber): FileRef {
    const file = bufferOf(this.editor.session, buffer).file;
    if (file === undefined)
      throw new Error(`editor page: buffer ${String(buffer)} has no file`);
    return file;
  }

  /** A file buffer's model, still the one `loaded` is (not unloaded meanwhile). */
  private still(loaded: Loaded): boolean {
    return this.editor.texts.models.get(loaded.number) === loaded;
  }

  /**
   * Read a file buffer's text into its new model. One past the large-file
   * confirmation limit (VS Code's: a file on another machine over 10 MB) is
   * read once the person says so in the quick pick, as VS Code's "Open
   * Anyway"; the buffer is loading meanwhile, so what is typed waits. How
   * long the read may take is main's (`runtime.readFile`).
   */
  readFile(loaded: Loaded, large = false, encoding?: TextEncoding): void {
    const file = this.fileOf(loaded.number);
    if (file.on === "toolchain") this.editor.askContainerName();
    void this.editor.ports.readFile(file, this.decoding(encoding), large).then(
      (read) => {
        if (!this.still(loaded)) return;
        if (read.kind === "large") void this.askLarge(loaded, read.bytes);
        else this.takeRead(loaded, read);
      },
      (error: unknown) => {
        if (this.still(loaded))
          this.takeRead(loaded, {
            kind: "refused",
            reason: failureWords(error),
            failed: true,
          });
      },
    );
  }

  /** Read the file of a buffer that was not opened as at first: its windows wait for it again. */
  private readAnew(
    loaded: Loaded,
    file: FileState,
    encoding?: TextEncoding,
  ): void {
    file.status = "loading";
    file.reason = undefined;
    file.again = undefined;
    file.failed = undefined;
    if (this.fileFailures.delete(readKey(loaded.number)))
      this.syncFileNotices();
    this.editor.update((now) =>
      updateBuffer(now, loaded.number, { readOnly: undefined }),
    );
    // Large or not, the person has said to open it.
    this.readFile(loaded, true, encoding);
  }

  /** Why buffer `buffer`'s file was not opened, while it is not. */
  unopened(buffer: BufferNumber): UnopenedFile | undefined {
    const file = this.editor.texts.models.get(buffer)?.file;
    if (file?.status !== "refused") return undefined;
    return unopenedOf(
      this.editor.nameOf(buffer),
      file,
      file.again === undefined
        ? undefined
        : {
            label: file.again,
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
    const size = `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    const file = loaded.file;
    if (file === undefined) return;
    file.asking = true;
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
    file.asking = undefined;
    if (answer === 0) {
      this.readFile(loaded, true);
      this.editor.afterFiles();
      return;
    }
    file.again = OPEN_ANYWAY;
    this.takeRead(loaded, {
      kind: "refused",
      reason: `大きすぎるため（${size}）開いていません`,
    });
  }

  private takeRead(
    loaded: Loaded,
    read: Exclude<EditorFileReadWire, { readonly kind: "large" }>,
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
        file.status = "ready";
        file.base = null;
        file.eol = true;
        file.empty = true;
        break;
      case "refused":
        file.status = "refused";
        file.reason = read.reason;
        if (read.failed === true) {
          file.failed = true;
          file.again = RETRY_LABEL;
        }
        this.editor.update((now) =>
          updateBuffer(now, loaded.number, { readOnly: true }),
        );
        // A window that shows it says so itself (`unopened`).
        if (read.failed === true || !this.shown(loaded.number))
          this.sayRefused(name, read, loaded.number);
        break;
    }
    this.readDone(loaded);
    this.editor.afterFiles();
  }

  /** `loaded`'s file was read: its text (`takeText`), and where the file is. */
  private taken(
    loaded: Loaded,
    file: FileState,
    read: Extract<EditorFileReadWire, { kind: "text" }>,
  ): string {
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
      const why = this.editor.texts.models.get(into)?.file;
      for (const one of waiting)
        if (why?.status === "refused")
          one.reject(new Refusal(why.reason ?? "読み込めませんでした"));
        else one.resolve();
    });
  }

  /** Whether a window shows `buffer`. */
  private shown(buffer: BufferNumber): boolean {
    return [...this.editor.session.windows.values()].some(
      (one) => one.buffer === buffer,
    );
  }

  /** Whoever waits for `loaded`'s read (`EditTarget.load`) hears how it went. */
  private readDone(loaded: Loaded): void {
    const waiting = this.reads.get(loaded.number);
    if (waiting === undefined) return;
    this.reads.delete(loaded.number);
    for (const one of waiting) {
      if (loaded.file?.status === "refused")
        one.reject(new Refusal(loaded.file.reason ?? "読み込めませんでした"));
      else one.resolve();
    }
  }

  /** `one` hears how the read of buffer `buffer`'s file went, once it is read (or the buffer unloaded). */
  awaitRead(
    buffer: BufferNumber,
    one: { resolve(): void; reject(error: Error): void },
  ): void {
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
  whenRead(buffer: BufferNumber): Promise<void> {
    const loaded = this.editor.texts.models.get(buffer);
    if (loaded === undefined || loaded.file?.status !== "loading")
      return Promise.resolve();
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
  unloaded(buffer: BufferNumber): void {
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
    buffer?: BufferNumber,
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
  private written(loaded: Loaded, file: FileState): string {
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

  /**
   * `:w[!]`: the text to main, checked against the hash it was read at. One at
   * a time per buffer: one more while another is under way is written once that
   * has landed, over what it left, and takes the place of one waiting already.
   */
  writeFile(buffer: BufferNumber, force: boolean): Promise<boolean> {
    const loaded = this.editor.texts.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.editor.stepFailed("ファイル名がありません");
      return Promise.resolve(false);
    }
    const name = this.editor.nameOf(buffer);
    const why = unwritable(file);
    if (why !== undefined) {
      this.editor.report({ summary: writeFailedSummary(name), detail: why });
      return Promise.resolve(false);
    }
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
      alt: loaded.version,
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

  private save(buffer: BufferNumber, save: Save): Promise<boolean> {
    const { loaded, file, request, name, alt } = save;
    const { text, force } = request;
    const under: { next?: NextSave } = {};
    this.saving.set(buffer, under);
    const done = (written: EditorFileWrittenWire): boolean => {
      // Before anything else: the one that waits is written over this.
      if (written.kind === "written") file.base = written.hash;
      this.saving.delete(buffer);
      if (under.next !== undefined)
        under.next.begun(this.save(buffer, under.next.save));
      if (!this.still(loaded)) return false;
      let landed = false;
      switch (written.kind) {
        case "written":
          landed = true;
          file.empty = text === "";
          file.gone = undefined;
          loaded.saved(alt);
          this.editor.update((now) =>
            updateBuffer(now, buffer, { conflict: undefined }),
          );
          this.fileFailures.delete(writeKey(buffer));
          this.syncFileNotices();
          this.editor.saved(buffer);
          break;
        case "changed":
          // The choice comes up now, whether or not main has told of the
          // change yet; and the write is answered: at the cursor of the
          // window that asked, else (`:wa`) as a notice.
          this.editor.update((now) =>
            updateBuffer(now, buffer, { conflict: { diskHash: "unread" } }),
          );
          this.syncFileNotices();
          this.askAgain(buffer);
          if (this.editor.currentBuffer() === buffer)
            this.editor.sayCannot(`${changedSummary(name)}。${CHANGED_DETAIL}`);
          else
            this.editor.report({
              summary: changedSummary(name),
              detail: CHANGED_DETAIL,
            });
          break;
        case "failed":
          this.fileFailures.set(writeKey(buffer), {
            buffer,
            notice: {
              key: writeKey(buffer),
              level: "error",
              summary: writeFailedSummary(name),
              detail: unwrittenDetail(written),
              actions: [
                {
                  label: RETRY_LABEL,
                  run: () => {
                    void this.tracked(buffer, this.writeFile(buffer, force));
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
    return this.editor.ports
      .writeFile({ ...request, hash: file.base })
      .then(done, (error: unknown) =>
        done({ kind: "failed", reason: failureWords(error) }),
      );
  }

  /** Note `write` as under way for `buffer` until it lands. */
  tracked(buffer: BufferNumber, write: Promise<boolean>): Promise<boolean> {
    this.inflight.set(write, buffer);
    void write.finally(() => {
      this.inflight.delete(write);
    });
    return write;
  }

  /** The buffers a write of is queued or under way, whose `modified` it is about to clear. */
  writing(queue: readonly SessionEffect[]): ReadonlySet<BufferNumber> {
    const set = new Set<BufferNumber>(this.inflight.values());
    for (const e of queue) {
      if (e.type === "writeBuffer" || (e.type === "writeFile" && e.rename)) {
        set.add(e.buffer);
      }
    }
    return set;
  }

  /**
   * A quit that waited for the writes before it (`quitAfterWrites`), those
   * under way and `writes`, started with it: once they have all landed, the
   * quit as the session then has it. A write that failed has said so, and
   * nothing quits.
   */
  quitAfter(
    writes: readonly Promise<boolean>[],
    effect: Extract<SessionEffect, { type: "quitAfterWrites" }>,
  ): void {
    void Promise.all([...this.inflight.keys(), ...writes]).then((landed) => {
      if (!landed.every(Boolean)) return;
      const now = this.editor.session;
      if (!effect.all && !(effect.window && now.windows.has(effect.window))) {
        return;
      }
      this.editor.runStep(
        effect.all
          ? quitAll(now, { force: effect.force })
          : closeWindow(now, { window: effect.window, force: effect.force }),
      );
    });
  }

  /**
   * `:e!`: the file's text again, as one undo step; the buffer's
   * changes stay one `u` away. `encoding` (`:reopen`): read in it.
   */
  readFileAgain(buffer: BufferNumber, encoding?: TextEncoding): void {
    const loaded = this.editor.texts.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.editor.stepFailed("ファイル名がありません");
      return;
    }
    // It is being read already.
    if (file.status === "loading") return;
    if (file.status === "refused") {
      this.readAnew(loaded, file, encoding);
      return;
    }
    const name = this.editor.nameOf(buffer);
    // A loaded buffer was opened already, large or not.
    void this.editor.ports
      .readFile(this.fileOf(buffer), this.decoding(encoding), true)
      .then((read) => {
        if (!this.still(loaded)) return;
        // As `takeRead`: the read came back, so the failed one before it is over.
        if (this.fileFailures.delete(readKey(buffer))) this.syncFileNotices();
        if (read.kind === "absent") {
          this.gone(loaded, file);
        } else if (read.kind === "large") {
          throw new Error("editor page: a read with large came back large");
        } else if (read.kind === "refused") {
          this.sayRefused(name, read, buffer);
        } else {
          this.reloadText(loaded, this.taken(loaded, file, read));
          this.editor.update((now) =>
            updateBuffer(now, buffer, { conflict: undefined }),
          );
        }
        this.editor.afterFiles();
      });
  }

  /** `loaded`'s file is not on the disk any more: no version left to conflict with, and the text is kept nowhere. */
  private gone(loaded: Loaded, file: FileState): void {
    file.base = null;
    file.gone = true;
    loaded.unsaved();
    this.editor.update((now) =>
      updateBuffer(now, loaded.number, {
        conflict: undefined,
        real: undefined,
        links: undefined,
      }),
    );
  }

  /** The buffer's text over the file's, whatever is there (`:w!`). */
  overwrite(buffer: BufferNumber): void {
    void this.tracked(buffer, this.writeFile(buffer, true));
  }

  /** Which text of the disk's `buffer` is in conflict with; none: it is in none. */
  conflictOf(buffer: BufferNumber): string | undefined {
    return this.editor.session.buffers.get(buffer)?.conflict?.diskHash;
  }

  /**
   * `buffer`'s file as it is now, as the buffer would hold it, which is left
   * as it is; none, said, when there is no text to be had.
   */
  async diskText(buffer: BufferNumber): Promise<string | undefined> {
    const encoding = this.editor.texts.models.get(buffer)?.file?.encoding;
    const read = await this.editor.ports.readFile(
      this.fileOf(buffer),
      this.decoding(encoding),
      true,
    );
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
      case "large":
        throw new Error("editor page: a read with large came back large");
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
          this.editor.update((now) =>
            updateBuffer(now, loaded.number, { conflict: undefined }),
          );
          break;
        case "reload":
          this.reloadText(loaded, this.taken(loaded, file, action.read));
          break;
        case "conflict":
          file.gone = undefined;
          this.editor.update((now) =>
            updateBuffer(now, loaded.number, {
              conflict: { diskHash: action.diskHash },
            }),
          );
          break;
        case "deleted":
          this.gone(loaded, file);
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

  /** A file's new text (`BufferTexts.become`), the buffer unmodified at it. */
  private reloadText(loaded: Loaded, text: string): void {
    if (this.retextInstead(loaded, text)) {
      this.editor.texts.retext(loaded, text);
      return;
    }
    this.wrapFor(loaded, text);
    const { edits, before } = this.editor.texts.become(loaded, text);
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
  writeElsewhere(
    e: Extract<SessionEffect, { type: "writeFile" }>,
  ): Promise<boolean> {
    const loaded = this.editor.texts.models.get(e.buffer);
    if (!loaded) return Promise.resolve(false);
    // What stands in for a file that is not read is not its text.
    const why = loaded.file === undefined ? undefined : unwritable(loaded.file);
    if (why !== undefined) {
      this.editor.report({
        summary: writeFailedSummary(this.editor.nameOf(e.buffer)),
        detail: why,
      });
      return Promise.resolve(false);
    }
    const text = rangeText(
      loaded.model.getLinesContent(),
      loaded.model.getEOL(),
      e.spans,
      this.written(loaded, loaded.file ?? loadingFile()),
    );
    const alt = loaded.version;
    const name = relativeTo(this.editor.session.root, e.path);
    const stop = (notice: Notice) => {
      this.editor.report(notice);
      this.editor.afterFiles();
    };
    // As the command asked, and again: the file may have been opened since.
    const another = (path: string) =>
      hadByAnother(this.editor.session, e.buffer, path, e.rename);
    return this.editor.ports
      .readFile(machineFile(e.path), this.decoding(), e.append)
      .then((read): Promise<boolean> | boolean => {
        if (!this.still(loaded)) return false;
        const real = read.kind === "text" ? read.real : undefined;
        if (another(real ?? e.path)) {
          stop({ summary: writeFailedSummary(name), detail: ANOTHER_DETAIL });
          return false;
        }
        let out = text;
        let hash: string | null = null;
        let encoding = loaded.file?.encoding ?? "utf-8";
        let bom = loaded.file?.bom ?? false;
        switch (read.kind) {
          case "refused":
            this.sayRefused(name, read);
            this.editor.afterFiles();
            return false;
          case "absent":
            break;
          case "large":
            if (e.append)
              throw new Error("editor page: a read with large came back large");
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
                  status: "ready",
                  base: written.hash,
                  encoding,
                  bom,
                  eol: loaded.file?.eol ?? true,
                  empty: out === "",
                };
                loaded.saved(alt);
                this.editor.update((now) =>
                  withBuffer(now, {
                    ...bufferOf(now, e.buffer),
                    kind: "file",
                    file: machineFile(e.path),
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
                summary: writeFailedSummary(name),
                // Nothing appends to a file whose version cannot be told.
                detail: e.append ? written.reason : unwrittenDetail(written),
              });
              return false;
          }
        };
        return this.editor.ports
          .writeFile({
            file: machineFile(e.path),
            text: out,
            encoding,
            bom,
            hash,
            force: e.force && !e.append,
          })
          .then(done, (error: unknown) =>
            done({ kind: "failed", reason: failureWords(error) }),
          );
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
            void this.writeElsewhere({ ...e, force: true, append: false });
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
    void this.editor.ports
      .readFile(machineFile(e.path), this.decoding(), true)
      .then((read) => {
        if (!this.still(loaded)) return;
        if (read.kind === "absent") {
          this.editor.say(`${name} はありません。`);
        } else if (read.kind === "large") {
          throw new Error("editor page: a read with large came back large");
        } else if (read.kind === "refused") {
          this.sayRefused(name, read);
        } else {
          const file = fileLines(read.text);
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
            this.wrapFor(loaded, text);
            const { edits, before } = this.editor.texts.become(loaded, text);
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
    const keys: string[] = [];
    for (const loaded of this.editor.texts.models.values()) {
      const entry = s.buffers.get(loaded.number);
      const file = entry?.file;
      if (loaded.file?.status === "ready" && file !== undefined)
        keys.push(fileKey(file));
    }
    this.watched.set(keys.sort());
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
  private fileFacts(): ReadonlyMap<BufferNumber, readonly FileFact[]> {
    const s = this.editor.session;
    const facts = new Map<BufferNumber, FileFact[]>();
    const say = (buffer: BufferNumber, notice: PageNotice, mark?: string) => {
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
              {
                label: "再読み込み",
                run: () => {
                  this.readFileAgain(n);
                },
              },
              {
                label: "上書き保存",
                run: () => {
                  this.overwrite(n);
                },
              },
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
                  void this.tracked(n, this.writeFile(n, false));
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
        !this.shown(failure.buffer)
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
  askUnsaved(buffer: BufferNumber, ask: UnsavedAsk): void {
    // Asked anew: it is seen, or not, from where the person is now.
    this.standing.delete(unsavedKey(buffer));
    this.unsavedAsks.set(buffer, ask);
    this.syncFileNotices();
    this.editor.statusChanged();
  }

  /** What `buffer`'s windows say over its text: its facts, but those put aside. */
  asks(buffer: BufferNumber): readonly PageNotice[] {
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
  mark(buffer: BufferNumber): FileStatusMark | undefined {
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
  private askAgain(buffer: BufferNumber): void {
    for (const { notice } of this.facts.get(buffer) ?? []) {
      const stands = this.standing.get(notice.key);
      if (stands !== undefined) stands.aside = false;
    }
    this.editor.statusChanged();
  }

  /** Every buffer's facts as last read (the probe's). */
  allFacts(): ReadonlyMap<BufferNumber, readonly FileFact[]> {
    return this.facts;
  }

  /** The Editor stopping: its windows' page notices go with it. */
  endFileNotices(): void {
    for (const window of [...this.fileNoticesSaid.keys()])
      this.editor.ports.declareNotices(window, []);
    this.fileNoticesSaid.clear();
  }
}
