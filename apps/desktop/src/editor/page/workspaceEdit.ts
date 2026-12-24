/**
 * The edit applier (`docs/language-servers.md` "The edit applier"):
 * a language server's `WorkspaceEdit` (a rename's, a code action's,
 * `workspace/applyEdit`) carried out on the page's buffers and the
 * Workspace's files.
 *
 * - **Text edits only: all or nothing** (LSP's `textOnlyTransactional`).
 *   Every file not loaded is loaded first as a hidden buffer; then, with
 *   nothing awaited in between, every step is checked (the text it was
 *   made for is the buffer's: `madeFor`; the ranges;
 *   no two edits overlapping; the buffer may be changed) and only then is
 *   any applied. One refused step refuses the whole edit.
 * - **With file operations: in order, stopping at the first failure**
 *   (LSP's `abort`). Each step is checked when its turn comes; the message
 *   says which steps were carried out before it.
 * - **Each buffer gets one undo step** (`EditTarget.edit`, the reload
 *   path's way: its windows' cursors carried through, marks following the
 *   content change). A command's own buffer (`applyHere`) is edited through
 *   its `ChangeContext`, so its edits are the command's undo step.
 * - **A file not loaded** is loaded as a hidden buffer and left modified,
 *   not written, as VS Code leaves it.
 * - **File operations** go through `EditorFiles` (`create`, `rename`,
 *   `remove`, the file tree's); a rename moves the buffers at or under it,
 *   and is refused onto the path of an unsaved buffer (`unsavedAt`).
 *   `overwrite` removes what is at the target first; `ignoreIfExists` and
 *   `ignoreIfNotExists` skip the operation; a delete without `recursive` of
 *   a folder with entries is refused.
 * - **A container file** (`on: "toolchain"`) refuses the whole edit: the
 *   Editor cannot open one yet.
 */

import type {
  EditorListingWire,
  EditorPathDoneWire,
} from "../../ipc/editorFiles";
import { failureText } from "../../model/failure";
import { failureWords } from "../../shell/failure";
import {
  checkRange,
  fromDocument,
  type DocumentLines,
  type TextBuffer,
} from "../core/buffer";
import { sameFile, type FileRef } from "../../model/workspaceFile";
import {
  isFileOperation,
  type FileOperation,
  type FileTextEdit,
  type WorkspaceEdit,
} from "../../model/languageRequests";
import type { WorkspaceEdits } from "../core/languageFeatures";
import { comparePos, rangeEnd, rangeStart, type TextEdit } from "../core/types";
import { bufferOfFile, unsavedAt } from "../session/buffers";
import { baseName, parentPath } from "../../model/pathNames";
import {
  bufferOf,
  isModified,
  machinePath,
  type BufferNumber,
  type Session,
} from "../session/model";
import { isWithin } from "../../model/pathWithin";
import { saysMore, Refusal } from "../../model/refusal";

/** A buffer's text as the applier may check and change it. */
export interface EditedBuffer {
  readonly lines: DocumentLines & Pick<TextBuffer, "getVersionId">;
  /** Why it may not be changed now (loading, read-only, refused), if so. */
  readonly unchangeable?: string;
}

/** What the applier needs of the controller and main. */
export interface EditTarget {
  readonly session: Session;
  /** A loaded buffer's text; `undefined` when it is not loaded. */
  text(buffer: BufferNumber): EditedBuffer | undefined;
  /**
   * The buffer of `path`, loaded (a hidden one added when the session has
   * none), once its file is read: its number, or rejected with why not.
   */
  load(path: string): Promise<BufferNumber>;
  /**
   * `batches` to `buffer`, in order (each batch's ranges in the text the one
   * before left, sorted, none overlapping), as one undo step: its windows'
   * cursors carried through.
   */
  edit(buffer: BufferNumber, batches: readonly (readonly TextEdit[])[]): void;
  /** The version the hosts have of `buffer` (`PageHosts.version`), if it is sent. */
  version(buffer: BufferNumber): number | undefined;
  /** A directory's entries on the Workspace's machine. */
  list(path: string): Promise<EditorListingWire>;
  create(path: string): Promise<EditorPathDoneWire>;
  rename(from: string, to: string): Promise<EditorPathDoneWire>;
  remove(path: string): Promise<EditorPathDoneWire>;
  /** Every buffer at or under `from` is now at or under `to` (a rename landed). */
  moved(from: string, to: string): void;
}

/** A command's own buffer (`WorkspaceEdits.apply`'s `here`). */
export type OwnBuffer = Parameters<WorkspaceEdits["apply"]>[1];

/** An edit refused, in words (`E: …`). */
class Refused extends Refusal {}

/** A text step resolved to its buffer. */
interface Resolved {
  readonly step: FileTextEdit;
  readonly buffer: BufferNumber;
  /** The step's edits in the buffer's coordinates (`fromDocument`). */
  readonly edits: readonly TextEdit[];
}

/** The text (`getVersionId`) an edit's own steps left each buffer they touched with. */
type LeftTexts = Map<BufferNumber, number>;

export class EditApplier {
  constructor(private readonly target: EditTarget) {}

  /**
   * Carry out `edit` on the page's own path (`workspace/applyEdit`): the
   * failure whole, for the server or the part that asked, or `undefined`
   * once every step is carried out.
   */
  async apply(edit: WorkspaceEdit): Promise<string | undefined> {
    try {
      refuseContainerFiles(edit);
      if (edit.some(isFileOperation)) await this.inOrder(edit);
      else await this.transaction(edit as readonly FileTextEdit[]);
      return undefined;
    } catch (failure: unknown) {
      if (failure instanceof Refused) return failure.message;
      throw failure;
    }
  }

  /**
   * Carry out `edit` for a command (`WorkspaceEdits.apply`): `here`'s
   * edits through its `ChangeContext` now, the other loaded buffers' now
   * too when every file is loaded and there is no file operation; the rest
   * is handed to `rest`, which carries it out on the page's path once the
   * command is over (never inside it: loading a file applies a session
   * step). The whole edit goes on
   * the page's path when a file operation names `here`'s file or `here`'s
   * file has two text steps. An error refuses the whole edit: nothing is
   * changed, and the person reads why on the command line.
   */
  applyHere(
    edit: WorkspaceEdit,
    here: OwnBuffer,
    rest: (edit: WorkspaceEdit) => void,
  ): string | undefined {
    const later = (left: WorkspaceEdit): undefined => {
      if (left.length > 0) rest(left);
      return undefined;
    };
    try {
      refuseContainerFiles(edit);
      const s = this.target.session;
      const mine = (file: FileRef) =>
        sameFile(s.buffers.get(here.buffer.id)?.file, file);
      const ops = edit.filter(isFileOperation);
      const texts = edit.filter(
        (step): step is FileTextEdit => !isFileOperation(step),
      );
      const hereSteps = texts.filter((step) => mine(step.file));
      if (
        hereSteps.length > 1 ||
        ops.some((op) => operationFiles(op).some(mine))
      )
        return later(edit);
      const resolved = texts.map((step) => this.loaded(step));
      const now =
        ops.length === 0 && resolved.every((one) => one !== undefined)
          ? (resolved as Resolved[])
          : resolved.filter(
              (one): one is Resolved =>
                one !== undefined && one.buffer === here.buffer.id,
            );
      for (const one of now) this.check(one);
      for (const one of now) {
        if (one.buffer === here.buffer.id)
          for (const e of sorted(one.edits)) here.edit(e.range, e.text);
        else this.target.edit(one.buffer, [sorted(one.edits)]);
      }
      const done = new Set(now.map((one) => one.step));
      return later(edit.filter((step) => !done.has(step as FileTextEdit)));
    } catch (failure: unknown) {
      if (!(failure instanceof Refused)) throw failure;
      const more = saysMore(failure);
      if (more !== undefined) console.warn(`[devhub] ${more}`);
      return failure.shown;
    }
  }

  /** Text edits only: every file loaded, every step checked, then all applied. */
  private async transaction(edit: readonly FileTextEdit[]): Promise<void> {
    await Promise.all(
      edit
        .filter((step) => this.loaded(step) === undefined)
        .map((step) => this.load(step.file.path)),
    );
    const resolved = edit.map((step) => {
      const one = this.loaded(step);
      if (one === undefined)
        throw new Refused(
          `E: 編集の待機中に ${step.file.path} が閉じられました`,
        );
      return one;
    });
    // A buffer's later steps are in the text its earlier ones leave: only
    // its first is checked against the text now.
    const first = new Set<BufferNumber>();
    for (const one of resolved) {
      if (first.has(one.buffer)) continue;
      first.add(one.buffer);
      this.check(one);
    }
    const batches = new Map<BufferNumber, TextEdit[][]>();
    for (const one of resolved) {
      const list = batches.get(one.buffer) ?? [];
      list.push(sorted(one.edits));
      batches.set(one.buffer, list);
    }
    for (const [buffer, list] of batches) this.target.edit(buffer, list);
  }

  /** File operations among the steps: each in turn, stopping at the first that fails. */
  private async inOrder(edit: WorkspaceEdit): Promise<void> {
    let done = 0;
    const left: LeftTexts = new Map();
    const leave = (buffer: BufferNumber) => {
      const text = this.target.text(buffer);
      if (text !== undefined) left.set(buffer, text.lines.getVersionId());
    };
    try {
      for (const step of edit) {
        if (isFileOperation(step)) {
          // What it moves is, under its new path, the text it was before.
          if (step.kind === "rename")
            for (const entry of this.target.session.buffers.values()) {
              const path = machinePath(entry);
              if (
                path !== undefined &&
                isWithin(path, step.from.path) &&
                !left.has(entry.number)
              )
                leave(entry.number);
            }
          await this.operate(step);
        } else {
          const one =
            this.loaded(step) ??
            this.resolved(step, await this.load(step.file.path));
          if (one === undefined)
            throw new Refused(
              `E: 編集の待機中に ${step.file.path} が閉じられました`,
            );
          this.check(one, left);
          this.target.edit(one.buffer, [sorted(one.edits)]);
          leave(one.buffer);
        }
        done += 1;
      }
    } catch (failure: unknown) {
      if (failure instanceof Refused && done > 0) {
        const where = `（編集はそこで停止: ${String(done)}/${String(edit.length)} ステップを実行済み）`;
        throw new Refused(
          `${failure.message}${where}`,
          `${failure.shown}${where}`,
          { cause: failure },
        );
      }
      throw failure;
    }
  }

  private async operate(op: FileOperation): Promise<void> {
    const t = this.target;
    switch (op.kind) {
      case "create": {
        const at = await this.stat(op.file.path);
        if (at.kind !== "none") {
          if (op.overwrite !== true) {
            if (op.ignoreIfExists === true) return;
            throw new Refused(
              `E: ${op.file.path} を作成できません: 既に存在します`,
            );
          }
          done(await t.remove(op.file.path), `${op.file.path} を置き換え`);
        }
        done(await t.create(op.file.path), `${op.file.path} を作成`);
        return;
      }
      case "rename": {
        const at = await this.stat(op.to.path);
        if (at.kind !== "none") {
          if (op.overwrite !== true) {
            if (op.ignoreIfExists === true) return;
            throw new Refused(
              `E: ${op.from.path} を ${op.to.path} に名前変更できません: 既に存在します`,
            );
          }
        }
        const unsaved = unsavedAt(t.session, op.to.path);
        if (unsaved !== undefined)
          throw new Refused(
            `E: ${op.from.path} を ${op.to.path} に名前変更できません: ${unsaved}`,
          );
        if (at.kind !== "none")
          done(await t.remove(op.to.path), `${op.to.path} を置き換え`);
        done(
          await t.rename(op.from.path, op.to.path),
          `${op.from.path} を ${op.to.path} に名前変更`,
        );
        t.moved(op.from.path, op.to.path);
        return;
      }
      case "delete": {
        const at = await this.stat(op.file.path);
        if (at.kind === "none") {
          if (op.ignoreIfNotExists === true) return;
          throw new Refused(
            `E: ${op.file.path} を削除できません: 存在しません`,
          );
        }
        if (at.kind === "directory" && at.entries > 0 && op.recursive !== true)
          throw new Refused(
            `E: ${op.file.path} を削除できません: フォルダが空ではなく、編集は中身を削除しません`,
          );
        done(await t.remove(op.file.path), `${op.file.path} を削除`);
        return;
      }
    }
  }

  /** What is at `path`: nothing, a file, or a folder with its count of entries. */
  private async stat(
    path: string,
  ): Promise<
    | { readonly kind: "none" | "file" }
    | { readonly kind: "directory"; readonly entries: number }
  > {
    const parent = await this.target.list(parentPath(path));
    // Its folder is not there: nor is it. One that did not answer says nothing of it.
    if (parent.kind === "failed" && parent.unanswered)
      throw new Refused(
        `E: ${path} があるか確かめられません: ${parent.reason}`,
      );
    const entry =
      parent.kind === "entries"
        ? parent.entries.find((one) => one.name === baseName(path))
        : undefined;
    if (entry === undefined) return { kind: "none" };
    if (!entry.directory) return { kind: "file" };
    const inside = await this.target.list(path);
    if (inside.kind === "failed")
      throw new Refused(`E: ${path} を一覧できません: ${inside.reason}`);
    return { kind: "directory", entries: inside.entries.length };
  }

  /** The step's buffer when it is loaded now. */
  private loaded(step: FileTextEdit): Resolved | undefined {
    const buffer = bufferOfFile(this.target.session, step.file);
    if (buffer === undefined) return undefined;
    return this.resolved(step, buffer);
  }

  /**
   * The step on its loaded buffer, its edits in the buffer's coordinates:
   * a host edits the file's text, whose final line end the buffer does not
   * hold (`fromDocument`).
   */
  private resolved(
    step: FileTextEdit,
    buffer: BufferNumber,
  ): Resolved | undefined {
    const text = this.target.text(buffer);
    if (text === undefined) return undefined;
    return {
      step,
      buffer,
      edits: step.edits.map((one) => fromDocument(text.lines, one)),
    };
  }

  private async load(path: string): Promise<BufferNumber> {
    try {
      return await this.target.load(path);
    } catch (failure: unknown) {
      throw new Refused(
        `E: 編集のために ${path} を開けません: ${failureWords(failure)}`,
      );
    }
  }

  /**
   * The one rule of every edit: its positions are places in the text it was
   * made for, so it goes into that text only. That is the version it names
   * or, naming none, the file on the disk; a later step of one edit is made
   * for what the steps before it left (`left`).
   */
  private madeFor(
    { file: { path }, version }: FileTextEdit,
    buffer: BufferNumber,
    lines: EditedBuffer["lines"],
    left: number | undefined,
  ): void {
    if (left !== undefined) {
      if (lines.getVersionId() !== left)
        throw new Refused(
          `E: 編集の途中で ${path} が変更されました: 続きを適用していません`,
        );
      return;
    }
    if (version === undefined) {
      if (isModified(bufferOf(this.target.session, buffer)))
        throw new Refused(
          `E: 編集はディスク上の ${path} に対して作られましたが、${baseName(path)} には保存していない変更があります: 何も変更していません。保存してから、もう一度実行してください`,
        );
      return;
    }
    const now = this.target.version(buffer);
    if (now !== version)
      throw new Refused(
        now === undefined
          ? `E: 編集は ${path} のバージョン ${String(version)} 向けですが、そのバージョンはどの言語サーバーにも送っていません`
          : `E: 編集の作成後に ${path} が変更されました（バージョン ${String(version)}、現在 ${String(now)}）: 何も変更していません`,
      );
  }

  /** A step's buffer, the text it was made for, its ranges and overlaps, as they are now. */
  private check({ step, buffer, edits }: Resolved, left?: LeftTexts): void {
    const path = step.file.path;
    const text = this.target.text(buffer);
    if (text === undefined)
      throw new Refused(`E: ${path} は編集用に読み込まれていません`);
    if (text.unchangeable !== undefined)
      throw new Refused(`E: ${path} を編集できません: ${text.unchangeable}`);
    this.madeFor(step, buffer, text.lines, left?.get(buffer));
    for (const e of edits) {
      try {
        checkRange(text.lines, e.range);
      } catch (failure: unknown) {
        // Which range it was is the server's to read (and the log's).
        const said = `E: ${path} への編集がテキストの範囲外です`;
        throw new Refused(`${said}: ${failureText(failure)}`, said, {
          cause: failure,
        });
      }
    }
    const order = sorted(edits);
    for (let i = 0; i + 1 < order.length; i++)
      if (
        comparePos(rangeStart(order[i + 1].range), rangeEnd(order[i].range)) < 0
      )
        throw new Refused(`E: ${path} への編集に重なる変更があります`);
  }
}

/** The edits by their start, in their order where they start together (LSP's inserts at one place). */
function sorted(edits: readonly TextEdit[]): TextEdit[] {
  return edits
    .map((edit, index) => ({ edit, index }))
    .sort(
      (a, b) =>
        comparePos(rangeStart(a.edit.range), rangeStart(b.edit.range)) ||
        a.index - b.index,
    )
    .map(({ edit }) => edit);
}

function operationFiles(op: FileOperation): FileRef[] {
  return op.kind === "rename" ? [op.from, op.to] : [op.file];
}

function refuseContainerFiles(edit: WorkspaceEdit): void {
  for (const step of edit) {
    const files = isFileOperation(step) ? operationFiles(step) : [step.file];
    for (const file of files)
      if (file.on === "toolchain")
        throw new Refused(
          `E: 編集はコンテナ内の ${file.path} を変更しますが、エディタはまだそれを編集できません`,
        );
  }
}

/** `what` was asked of the machine (`<path> を作成`): refused, with why, when it was not done. */
function done(result: EditorPathDoneWire, what: string): void {
  if (result.kind !== "done")
    throw new Refused(`E: ${what}できません: ${result.reason}`);
}
