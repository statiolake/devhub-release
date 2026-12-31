/**
 * The edit applier (`docs/language-servers.md` "The edit applier"): a language
 * server's `WorkspaceEdit` (a rename's, a code action's, `workspace/applyEdit`)
 * carried out on the page's buffers and the Workspace's files.
 *
 * Text edits only are all or nothing: between checking the steps and applying
 * them nothing is awaited, so no buffer changes in between.
 */

import { UNSAVED } from "../../model/editorSession";
import { overlapIn } from "../core/cursors";
import type { EditorPathDoneWire } from "../../ipc/editorFiles";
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
import {
  type BufferId,
  comparePos,
  rangeStart,
  type TextEdit,
} from "../core/types";
import { bufferOfFile, unsavedAt } from "../session/buffers";
import { baseName, parentPath } from "../../model/pathNames";
import { bufferOf, isModified, machinePath } from "../session/model";
import { isWithin } from "../../model/pathWithin";
import { saysMore, Refusal } from "../../model/refusal";
import type { EditorController, EditorPagePorts } from "./controller";
import type { BufferTexts } from "./bufferTexts";
import type { PageHosts } from "./hosts";

export interface EditedBuffer {
  readonly lines: DocumentLines & Pick<TextBuffer, "getVersionId">;
  /** Why it may not be changed now (loading, read-only, refused), if so. */
  readonly unchangeable?: string;
}

export interface EditTarget
  extends Pick<EditorController, "session" | "moved"> {
  /** Undefined when it is not loaded. */
  text(bufferId: BufferId): EditedBuffer | undefined;
  /**
   * Adds a hidden buffer when the session has none of `path`; rejected with why
   * the file could not be read.
   */
  load(path: string): Promise<BufferId>;
  edit: BufferTexts["edit"];
  /** Undefined: the hosts were never sent the buffer. */
  readonly version: PageHosts["version"];
  list: EditorPagePorts["listDirectory"];
  create(path: string): Promise<EditorPathDoneWire>;
  rename: EditorPagePorts["renamePath"];
  remove: EditorPagePorts["removePath"];
}

export type OwnBuffer = Parameters<WorkspaceEdits["apply"]>[1];

class Refused extends Refusal {}

interface Resolved {
  readonly step: FileTextEdit;
  readonly bufferId: BufferId;
  /** In the buffer's coordinates (`fromDocument`). */
  readonly edits: readonly TextEdit[];
}

/** The version an edit's own steps left each buffer they touched with. */
type LeftTexts = Map<BufferId, number>;

const closedMeanwhile = (path: string) =>
  `編集の待機中に ${path} が閉じられました`;

export class EditApplier {
  constructor(private readonly target: EditTarget) {}

  /**
   * Answers the failure whole, for the server or the part that asked; undefined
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
   * For a command (`WorkspaceEdits.apply`). What `rest` is handed is carried
   * out once the command is over, never inside it: loading a file applies a
   * session step. An error refuses the whole edit, and the person reads why on
   * the command line.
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
                one !== undefined && one.bufferId === here.buffer.id,
            );
      for (const one of now) this.check(one);
      for (const one of now) {
        if (one.bufferId === here.buffer.id)
          for (const e of sorted(one.edits)) here.edit(e.range, e.text);
        else this.target.edit(one.bufferId, [sorted(one.edits)]);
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

  private async transaction(edit: readonly FileTextEdit[]): Promise<void> {
    await Promise.all(
      edit
        .filter((step) => this.loaded(step) === undefined)
        .map((step) => this.load(step.file.path)),
    );
    const resolved = edit.map((step) => {
      const one = this.loaded(step);
      if (one === undefined) throw new Refused(closedMeanwhile(step.file.path));
      return one;
    });
    // A buffer's later steps are in the text its earlier ones leave: only its
    // first is checked against the text now.
    const first = new Set<BufferId>();
    for (const one of resolved) {
      if (first.has(one.bufferId)) continue;
      first.add(one.bufferId);
      this.check(one);
    }
    const batches = new Map<BufferId, TextEdit[][]>();
    for (const one of resolved) {
      const list = batches.get(one.bufferId) ?? [];
      list.push(sorted(one.edits));
      batches.set(one.bufferId, list);
    }
    for (const [buffer, list] of batches) this.target.edit(buffer, list);
  }

  private async inOrder(edit: WorkspaceEdit): Promise<void> {
    let done = 0;
    const left: LeftTexts = new Map();
    const leave = (bufferId: BufferId) => {
      const text = this.target.text(bufferId);
      if (text !== undefined) left.set(bufferId, text.lines.getVersionId());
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
            throw new Refused(closedMeanwhile(step.file.path));
          this.check(one, left);
          this.target.edit(one.bufferId, [sorted(one.edits)]);
          leave(one.bufferId);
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
    // Undefined: the edit leaves what is there, and does nothing.
    const occupied = async (
      path: string,
      option: {
        readonly overwrite?: boolean;
        readonly ignoreIfExists?: boolean;
      },
      refused: (why: string) => Refused,
    ): Promise<boolean | undefined> => {
      if ((await this.stat(path)).kind === "none") return false;
      if (option.overwrite === true) return true;
      if (option.ignoreIfExists === true) return undefined;
      throw refused("既に存在します");
    };
    const replace = async (path: string) =>
      done(await t.remove(path), `${path} を置き換え`);
    switch (op.kind) {
      case "create": {
        const there = await occupied(
          op.file.path,
          op,
          (why) => new Refused(`${op.file.path} を作成できません: ${why}`),
        );
        if (there === undefined) return;
        if (there) await replace(op.file.path);
        done(await t.create(op.file.path), `${op.file.path} を作成`);
        return;
      }
      case "rename": {
        const notRenamed = (why: string): Refused =>
          new Refused(
            `${op.from.path} を ${op.to.path} に名前変更できません: ${why}`,
          );
        const there = await occupied(op.to.path, op, notRenamed);
        if (there === undefined) return;
        const unsaved = unsavedAt(t.session, op.to.path);
        if (unsaved !== undefined) throw notRenamed(unsaved);
        if (there) await replace(op.to.path);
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
          throw new Refused(`${op.file.path} を削除できません: 存在しません`);
        }
        if (at.kind === "directory" && at.entries > 0 && op.recursive !== true)
          throw new Refused(
            `${op.file.path} を削除できません: フォルダが空ではなく、編集は中身を削除しません`,
          );
        done(await t.remove(op.file.path), `${op.file.path} を削除`);
        return;
      }
    }
  }

  /** `entries` counts what the folder holds. */
  private async stat(
    path: string,
  ): Promise<
    | { readonly kind: "none" | "file" }
    | { readonly kind: "directory"; readonly entries: number }
  > {
    const parent = await this.target.list(parentPath(path));
    // Its folder is not there: nor is it. One that did not answer says nothing
    // of it.
    if (parent.kind === "failed" && parent.unanswered)
      throw new Refused(`${path} があるか確かめられません: ${parent.reason}`);
    const entry =
      parent.kind === "entries"
        ? parent.entries.find((one) => one.name === baseName(path))
        : undefined;
    if (entry === undefined) return { kind: "none" };
    if (!entry.directory) return { kind: "file" };
    const inside = await this.target.list(path);
    if (inside.kind === "failed")
      throw new Refused(`${path} を一覧できません: ${inside.reason}`);
    return { kind: "directory", entries: inside.entries.length };
  }

  private loaded(step: FileTextEdit): Resolved | undefined {
    const buffer = bufferOfFile(this.target.session, step.file);
    if (buffer === undefined) return undefined;
    return this.resolved(step, buffer);
  }

  private resolved(
    step: FileTextEdit,
    bufferId: BufferId,
  ): Resolved | undefined {
    const text = this.target.text(bufferId);
    if (text === undefined) return undefined;
    return {
      step,
      bufferId,
      edits: fromDocument(text.lines, step.edits),
    };
  }

  private async load(path: string): Promise<BufferId> {
    try {
      return await this.target.load(path);
    } catch (failure: unknown) {
      throw new Refused(
        `編集のために ${path} を開けません: ${failureWords(failure)}`,
      );
    }
  }

  /**
   * The one rule of every edit: its positions are places in the text it was
   * made for, so it goes into that text only. That is the version it names or,
   * naming none, the file on the disk; a later step of one edit is made for
   * what the steps before it left (`left`).
   */
  private madeFor(
    { file: { path }, version }: FileTextEdit,
    bufferId: BufferId,
    lines: EditedBuffer["lines"],
    left: number | undefined,
  ): void {
    if (left !== undefined) {
      if (lines.getVersionId() !== left)
        throw new Refused(
          `編集の途中で ${path} が変更されました: 続きを適用していません`,
        );
      return;
    }
    if (version === undefined) {
      if (isModified(bufferOf(this.target.session, bufferId)))
        throw new Refused(
          `編集はディスク上の ${path} に対して作られましたが、${baseName(path)} には${UNSAVED}があります: 何も変更していません。保存してから、もう一度実行してください`,
        );
      return;
    }
    const now = this.target.version(bufferId);
    if (now !== version)
      throw new Refused(
        now === undefined
          ? `編集は ${path} のバージョン ${String(version)} 向けですが、そのバージョンはどの言語サーバーにも送っていません`
          : `編集の作成後に ${path} が変更されました（バージョン ${String(version)}、現在 ${String(now)}）: 何も変更していません`,
      );
  }

  private check(
    { step, bufferId: buffer, edits }: Resolved,
    left?: LeftTexts,
  ): void {
    const path = step.file.path;
    const text = this.target.text(buffer);
    if (text === undefined)
      throw new Refused(`${path} は編集用に読み込まれていません`);
    if (text.unchangeable !== undefined)
      throw new Refused(`${path} を編集できません: ${text.unchangeable}`);
    this.madeFor(step, buffer, text.lines, left?.get(buffer));
    for (const e of edits) {
      try {
        checkRange(text.lines, e.range);
      } catch (failure: unknown) {
        // Which range it was is the server's to read (and the log's).
        const said = `${path} への編集がテキストの範囲外です`;
        throw new Refused(`${said}: ${failureText(failure)}`, said, {
          cause: failure,
        });
      }
    }
    if (overlapIn(sorted(edits).map((e) => e.range)) !== undefined)
      throw new Refused(`${path} への編集に重なる変更があります`);
  }
}

/** The edits that start together keep their order (LSP's inserts at one place). */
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
          `編集はコンテナ内の ${file.path} を変更しますが、エディタはまだそれを編集できません`,
        );
  }
}

/** `what` is what was asked of the machine (`<path> を作成`). */
function done(result: EditorPathDoneWire, what: string): void {
  if (result.kind !== "done")
    throw new Refused(`${what}できません: ${result.reason}`);
}
