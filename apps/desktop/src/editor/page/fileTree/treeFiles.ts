/**
 * The file tree's commands on the disk (`docs/editor.md` "The file tree"):
 * create, rename, move and copy, trash, each sent to main and what could not
 * be done said, and the questions they ask; and the tree's own clipboard.
 */

import { failureText } from "../../../model/failure";
import { fileManager } from "../../../model/machineName";
import type { QuickPickRequestWire } from "../../../ipc/quickPick";
import type {
  EditorPathDoneWire,
  EditorTreeDoneWire,
  EditorTreeOpWire,
} from "../../../ipc/editorFiles";
import {
  type FileTreeCommandId,
  type TransferWay,
  NEW_FILE,
  NEW_FOLDER,
  TRANSFER_WORDS,
  TRASH,
} from "../../../model/fileTreeCommands";
import {
  baseName,
  joinPath,
  parentPath,
  normalisePath,
} from "../../../model/pathNames";
import {
  dropFolder,
  renamed,
  reveal,
  rootAt,
  treeRows,
  type TreeState,
} from "./model";
import { failureWords } from "../../../shell/failure";
import {
  isWithin,
  pathBelow,
  isBelow,
  pathFrom,
} from "../../../model/pathWithin";
import type { TreePorts, TreeEditor, FileTree } from "./tree";

/** What the file commands need of the tree (`FileTree`). */
export interface FilesOfTree {
  state: TreeState;
  readonly ports: TreePorts;
  readonly editor: TreeEditor;
  /** Whether the tree has the keys. */
  readonly focused: boolean;
  /** A step's state taken and its effects carried out. */
  readonly show: FileTree["show"];
  /** Read a directory's listing again. */
  readonly list: FileTree["list"];
  changed(): void;
}

export class TreeFiles {
  /** A question is out in the quick pick: keys wait for its answer. */
  private askingNow = false;
  /** What copy or cut kept for a paste: the tree's own clipboard. */
  private clipboard:
    | Pick<
        Extract<EditorTreeOpWire, { readonly kind: "transfer" }>,
        "paths" | "way"
      >
    | undefined;

  constructor(private readonly tree: FilesOfTree) {}

  /** Whether a question is out in the quick pick: keys wait for its answer. */
  get asking(): boolean {
    return this.askingNow;
  }

  /** The row cut and not yet pasted. */
  get cut(): string | undefined {
    return this.clipboard?.way === "move" ? this.clipboard.paths[0] : undefined;
  }

  /** Whether `path` is a folder: the root, or a folder row. */
  isFolder(path: string | undefined): boolean {
    if (path === undefined || path === this.tree.state.root) return true;
    return (
      treeRows(this.tree.state).find((row) => row.path === path)?.parent ===
      true
    );
  }

  /** Whether `id` can act on `path` (undefined: the root, below the rows). */
  applies(id: FileTreeCommandId, path: string | undefined): boolean {
    switch (id) {
      case "newFile":
      case "newFolder":
      case "copyPath":
      case "copyRelativePath":
      case "revealInFinder":
      case "openInTerminal":
        return true;
      case "paste":
        return this.clipboard !== undefined;
      case "cut":
      case "copy":
      case "duplicate":
      case "rename":
      case "trash":
        return path !== undefined && path !== this.tree.state.root;
      case "setRoot":
        return path !== undefined;
    }
  }

  /**
   * A file tree command (`files:<id>`, a key or a menu item) on `path`;
   * undefined, the root.
   */
  async run(id: FileTreeCommandId, path: string | undefined): Promise<void> {
    if (this.tree.editor.waitsForKey() || !this.applies(id, path)) return;
    const root = this.tree.state.root;
    const at = path ?? root;
    switch (id) {
      case "newFile":
      case "newFolder":
        await this.create(
          dropFolder(this.tree.state, path),
          id === "newFolder",
        );
        return;
      case "cut":
      case "copy":
        this.clipboard = { paths: [at], way: id === "cut" ? "move" : "copy" };
        this.tree.changed();
        return;
      case "paste": {
        const kept = this.clipboard;
        if (kept === undefined) return;
        // A cut goes once, and is taken as it goes: pressed again before it is
        // moved, there is nothing more to paste.
        if (kept.way === "move") {
          this.clipboard = undefined;
          this.tree.changed();
        }
        const done = await this.transfer(
          kept.paths,
          dropFolder(this.tree.state, path),
          kept.way,
        );
        // Nothing was moved: it is still cut, unless another was meanwhile.
        if (kept.way === "move" && !done && this.clipboard === undefined) {
          this.clipboard = kept;
          this.tree.changed();
        }
        return;
      }
      case "duplicate":
        await this.transfer([at], parentPath(at), "copy");
        return;
      case "rename":
        await this.rename(at);
        return;
      case "trash":
        await this.trash(at);
        return;
      case "copyPath":
      case "copyRelativePath":
        await this.tree.ports.writeClipboard(
          id === "copyPath" ? at : pathBelow(at, root) || ".",
        );
        return;
      case "revealInFinder": {
        const done = await this.tree.ports.reveal(at);
        this.failed(`${fileManager("で表示")}できませんでした。`, done);
        return;
      }
      case "setRoot":
        this.tree.show(rootAt(this.tree.state, at));
        return;
      case "openInTerminal":
        try {
          await this.tree.ports.runPane([
            "tab",
            "new",
            "--cwd",
            this.isFolder(path) ? at : parentPath(at),
            "--focus",
          ]);
        } catch (error: unknown) {
          this.tree.editor.report({
            summary: "ターミナルを開けませんでした。",
            technical: failureText(error),
          });
        }
        return;
    }
  }

  /** `from` is `to` now: the open buffers' paths and the tree's rows follow. */
  private movedTo(from: string, to: string): void {
    this.tree.editor.moved(from, to);
    this.tree.state = renamed(this.tree.state, from, to);
  }

  /**
   * `paths` moved or copied into `folder` by main (`transfer`), each under a
   * free name, but one that would move onto an unsaved buffer's path; the
   * moved buffers follow, the folders are listed again and the last one
   * landed is revealed. Whether anything went.
   */
  async transfer(
    paths: readonly string[],
    folder: string,
    way: TransferWay,
    outside = false,
  ): Promise<boolean> {
    const refused = paths.flatMap((path) => {
      const reason =
        way === "move"
          ? this.tree.editor.unsavedAt(joinPath(folder, baseName(path)))
          : undefined;
      return reason === undefined ? [] : [{ path, reason }];
    });
    const sent = paths.filter(
      (path) => !refused.some((one) => one.path === path),
    );
    const answer: EditorTreeDoneWire =
      sent.length === 0
        ? { done: [], failed: [] }
        : await this.send({
            kind: "transfer",
            root: this.tree.state.root,
            way,
            paths: sent,
            folder,
            ...(outside ? { outside: true as const } : {}),
          });
    const result = {
      done: answer.done,
      failed: [...refused, ...answer.failed],
    };
    let last: string | undefined;
    for (const { from, path } of result.done) {
      if (way === "move" && from !== undefined) {
        this.movedTo(from, path);
        const left = parentPath(from);
        if (this.tree.state.listings.has(left)) this.tree.list(left);
      }
      last = path;
    }
    if (last !== undefined) {
      if (this.tree.state.listings.has(folder)) this.tree.list(folder);
      this.tree.show(reveal(this.tree.state, last));
    }
    this.said(`${TRANSFER_WORDS[way]}できなかったものがあります`, result);
    return result.done.length > 0;
  }

  /** An operation sent to main; a refusal of the whole (a wire it did not take) as a failure of each path. */
  private async send(op: EditorTreeOpWire): Promise<EditorTreeDoneWire> {
    try {
      return await this.tree.ports.op(op);
    } catch (error: unknown) {
      const paths =
        op.kind === "create"
          ? [op.path]
          : op.kind === "rename"
            ? [op.from]
            : op.paths;
      return {
        done: [],
        failed: paths.map((path) => ({ path, reason: failureWords(error) })),
      };
    }
  }

  /** What an operation could not do, said: each path with why. */
  private said(summary: string, result: EditorTreeDoneWire): void {
    if (result.failed.length === 0) return;
    this.tree.editor.report({
      summary,
      detail: result.failed
        .map((one) => `${baseName(one.path)}: ${one.reason}`)
        .join("\n"),
    });
  }

  /** The cursor's path relative to the root, for a question's words. */
  private shown(path: string): string {
    const root = this.tree.state.root;
    if (path === root) return baseName(root);
    return pathFrom(path, root);
  }

  /** Ask in the quick pick, for the person's key or row; the keys wait meanwhile. */
  private async ask(request: QuickPickRequestWire): Promise<number | string> {
    this.askingNow = true;
    try {
      return await this.tree.ports.ask({ ...request, own: true });
    } finally {
      this.askingNow = false;
      if (this.tree.focused) this.tree.editor.focus();
    }
  }

  /**
   * Ask for a name until one can be taken or the person gives up. What is
   * wrong with a name (`refused`) is the field's error the next time it
   * asks, on the name as typed.
   */
  private async askName(
    title: string,
    initial: string,
    refused: (typed: string) => string | undefined,
  ): Promise<string | undefined> {
    let problem: string | undefined;
    let typed = initial;
    for (;;) {
      const answer = await this.ask({
        title,
        question: "",
        rows: [],
        input: {
          default: typed,
          ...(problem === undefined ? {} : { problem }),
        },
      });
      if (typeof answer !== "string" || answer.trim() === "") return undefined;
      const why = refused(answer);
      if (why === undefined) return answer;
      problem = why;
      typed = answer;
    }
  }

  private failed(what: string, done: EditorPathDoneWire): boolean {
    if (done.kind === "done") return false;
    // The reason is the file system's own word: copied, not the sentence.
    this.tree.editor.report({ summary: what, technical: done.reason });
    return true;
  }

  private async create(directory: string, folder: boolean): Promise<void> {
    const where =
      directory === this.tree.state.root ? "" : `${this.shown(directory)}/`;
    const what = folder ? NEW_FOLDER : NEW_FILE;
    // A name that cannot be taken is said by the dialog that asked, with
    // what was typed still in its field: asked again, not a notice.
    const answer = await this.askName(
      where === "" ? what : `${where} に${what}`,
      "",
      (typed) => {
        const at = normalisePath(directory, typed);
        return !isBelow(at, directory)
          ? `${typed} は ${baseName(directory)} の外になります。この中の名前を入力してください。`
          : undefined;
      },
    );
    if (answer === undefined) return;
    const path = normalisePath(directory, answer);
    const result = await this.send({
      kind: "create",
      root: this.tree.state.root,
      path,
      directory: folder || answer.endsWith("/"),
    });
    this.said("作成できませんでした。", result);
    if (result.done.length === 0) return;
    this.relistUpTo(directory, path);
    this.tree.show(reveal(this.tree.state, path));
  }

  private async rename(path: string): Promise<void> {
    const parent = parentPath(path);
    const answer = await this.askName(
      `${this.shown(path)} の名前を変更`,
      baseName(path),
      (typed) => {
        const at = normalisePath(parent, typed);
        return isBelow(at, path)
          ? `${typed} は ${baseName(path)} 自身の中になります。別の名前を入力してください。`
          : at === path
            ? undefined
            : this.tree.editor.unsavedAt(at);
      },
    );
    if (answer === undefined) return;
    const to = normalisePath(parent, answer);
    if (to === path) return;
    const result = await this.send({
      kind: "rename",
      root: this.tree.state.root,
      from: path,
      to,
    });
    this.said("名前を変更できませんでした。", result);
    if (result.done.length === 0) return;
    this.movedTo(path, to);
    this.tree.list(parent);
    this.relistUpTo(this.tree.state.root, to);
    this.tree.show(reveal(this.tree.state, to));
  }

  private async trash(path: string): Promise<void> {
    const title = `${this.shown(path)} をゴミ箱に入れますか？`;
    const answer = await this.ask({
      title,
      // What is drawn is the question, its first line the heading. Out of
      // the trash it comes back: nothing is destroyed.
      question: `${title}\n${
        this.isFolder(path) ? "フォルダとその中身" : "ファイル"
      }をゴミ箱に入れます。ゴミ箱から戻せます。`,
      rows: [
        { label: TRASH.title, english: TRASH.english },
        { label: "キャンセル", english: "Cancel", refuses: true },
      ],
    });
    if (answer !== 0) return;
    const result = await this.send({
      kind: "trash",
      root: this.tree.state.root,
      paths: [path],
    });
    this.said("ゴミ箱に入れられませんでした。", result);
    if (result.done.length === 0) return;
    if (this.clipboard?.paths.includes(path) === true)
      this.clipboard = undefined;
    this.tree.list(parentPath(path));
  }

  /** List again `directory` and those between it and `path`'s parent (a create or rename landed there). */
  private relistUpTo(directory: string, path: string): void {
    for (
      let up = parentPath(path);
      isWithin(up, directory);
      up = parentPath(up)
    ) {
      if (this.tree.state.listings.has(up)) this.tree.list(up);
      if (up === directory || up === "/") break;
    }
  }
}
