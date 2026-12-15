/**
 * The Editor page's file tree (`docs/editor-tasks.md` FT1): drawn in the
 * window that shows the session's `files` buffer (`session/fileTree.ts`),
 * at its place in the Workspace's tree like any window, in VS Code's
 * Explorer look (`FileTree.tsx`), with nvim-tree's keys as the master's
 * Neovim has them (`model.ts`).
 *
 * - **Opening and the keys.** `<C-b>` in normal mode gives the tree the
 *   keys, opening its window left of the current one first; in the tree it
 *   closes it (as `q` does). The tree has the keys while its window is
 *   current: the page gives them to it before the engine (`mount.tsx`),
 *   all but `:`, which is the window's as in any window. Its width is
 *   its pane's (`<D-q><Left>` / `<D-q><Right>`, the seam).
 * - **Listing** is lazy, on the Workspace's machine (`EditorBridge`
 *   `listEditorDirectory`): the root when the tree is first shown, a
 *   directory when it is first expanded. The shown directories are
 *   followed (`watchEditorDirectories`, F10's watcher), and a change
 *   lists them again; `R` lists every one again.
 * - **Opening a file** is the session's `openPath` in the window that was
 *   current before the tree (a new place right of it, with none), which
 *   then has the keys (nvim-tree's `edit`).
 * - **Create, rename, delete** ask in DevHub's quick pick (`askEditor`): a
 *   line to type (a trailing `/` makes a folder; `a/b/c.txt` makes the
 *   folders on the way), or a confirmation whose first row, the one Return
 *   takes, is Cancel. A rename moves the buffers of what it renamed to the
 *   new path, so they stay the same buffers, still modified or not.
 */

import type {
  EditorDirectoryChangeWire,
  EditorListingWire,
  EditorPathDoneWire,
  QuickPickRequestWire,
} from "../../../ipc/contract";
import type { Key } from "../../core/types";
import {
  andThen,
  normalisePath,
  ok,
  type Session,
  type Step,
  type WindowId,
} from "../../session/model";
import { openPath } from "../../session/open";
import { closeWindow, goToWindow } from "../../session/windows";
import { filesWindow } from "../../session/fileTree";
import {
  baseName,
  cursorIndex,
  initialTree,
  isWithin,
  movedBuffers,
  parentOf,
  renamed,
  reveal,
  setRoot,
  shownDirectories,
  treeKey,
  treeRows,
  withListing,
  type TreeEffect,
  type TreeRow,
  type TreeState,
} from "./model";
import { errorNotice, type EditorNotice } from "../notices";

/** What the tree needs of main (`EditorBridge`). */
export interface TreePorts {
  list(path: string): Promise<EditorListingWire>;
  create(path: string, directory: boolean): Promise<EditorPathDoneWire>;
  rename(from: string, to: string): Promise<EditorPathDoneWire>;
  remove(path: string): Promise<EditorPathDoneWire>;
  watch(directories: readonly string[]): void;
  ask(request: QuickPickRequestWire): Promise<number | string>;
}

/** What the tree needs of the editor (`EditorController`). */
export interface TreeEditor {
  readonly session: Session;
  apply(step: Step): void;
  /** Give the keys to the current window. */
  focus(): void;
  /** Whether the page has the keys (the tree's window is current: it has them then). */
  hasKeys(): boolean;
  /** The window that was current before the tree's: a file opens there. */
  textWindow(): WindowId | undefined;
  /** Hear the session change. */
  subscribe(listener: () => void): () => void;
  /** An error: DevHub's notice (`notices.ts`). */
  report(notice: EditorNotice): void;
  /** An open is a jump of `window`'s (`CTRL-O` comes back). */
  markJump(window: WindowId): void;
  /** A question (`:s///c`) or a shell command waits for the editor's key: the tree takes none. */
  waitsForKey(): boolean;
}

/** What the pane draws. */
export interface TreeView {
  readonly open: boolean;
  readonly root: string;
  readonly rows: readonly TreeRow[];
  /** The cursor's row, or -1 with none. */
  readonly cursor: number;
  /** Whether the tree has the keys. */
  readonly focused: boolean;
  /** The filter's field is open (`/`). */
  readonly filtering: boolean;
  readonly filter: string;
  /** The root could not be listed: why. */
  readonly failed?: string;
}

export class FileTree {
  private state: TreeState;
  /** Whether its window was there when the session last changed. */
  private openNow = false;
  private focusedNow = false;
  private filteringNow = false;
  private viewNow: TreeView | undefined;
  private readonly listeners = new Set<() => void>();
  private followed = "";
  /** The filter's field (`FileTree.tsx`). */
  filterElement: HTMLInputElement | null = null;
  /** A question is out in the quick pick: keys wait for its answer. */
  private asking = false;

  constructor(
    root: string,
    private readonly ports: TreePorts,
    private readonly editor: TreeEditor,
  ) {
    this.state = initialTree(normalisePath("/", root));
    editor.subscribe(() => {
      this.follow();
    });
    this.follow();
  }

  /** Its window came, went, or became current or not: listed once shown, followed while it is. */
  private follow(): void {
    const s = this.editor.session;
    const window = filesWindow(s);
    const open = window !== undefined;
    const focused = open && s.current === window && this.editor.hasKeys();
    if (open === this.openNow && focused === this.focusedNow) return;
    if (open && !this.openNow) this.ensureRoot();
    this.openNow = open;
    this.focusedNow = focused;
    if (!open) this.filteringNow = false;
    this.followDirectories();
    this.changed();
  }

  // ---- what the page reads ------------------------------------------------------

  get open(): boolean {
    return this.openNow;
  }

  /** Whether the tree has the keys: its window is current, and the page has them. */
  get focused(): boolean {
    return this.focusedNow;
  }

  view(): TreeView {
    this.viewNow ??= this.computeView();
    return this.viewNow;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Make `directory` the root (listed now when the tree is open, else when it opens). */
  changeRoot(directory: string): void {
    const root = normalisePath("/", directory);
    if (this.openNow) {
      const step = setRoot(this.state, root, undefined);
      this.state = step.state;
      for (const effect of step.effects) this.carry(effect);
    } else this.state = { ...this.state, root, cursor: undefined };
    this.changed();
  }

  // ---- opening, closing, the keys -----------------------------------------------

  /** Close its window. */
  close(): void {
    const window = filesWindow(this.editor.session);
    if (window === undefined) return;
    this.editor.apply(closeWindow(this.editor.session, { window }));
  }

  /** The tree has the keys: its window is current, the page has them. */
  focus(): void {
    const s = this.editor.session;
    const window = filesWindow(s);
    // From a press on it or its own field: its place has the keyboard already.
    if (window !== undefined && s.current !== window)
      this.editor.apply(goToWindow(s, window, { place: false }));
    this.editor.focus();
  }

  /** A key while the tree has the keys. */
  handleKey(key: Key): void {
    if (this.asking) return;
    const step = treeKey(this.state, key);
    this.state = step.state;
    this.changed();
    for (const effect of step.effects) this.carry(effect);
  }

  /** The filter's text changed (`/`): live. */
  setFilter(text: string): void {
    this.state = { ...this.state, filter: text };
    this.changed();
  }

  /** The filter's field is done: `<CR>` keeps the filter, `<Esc>` clears it. */
  endFilter(keep: boolean): void {
    this.filteringNow = false;
    if (!keep) this.state = { ...this.state, filter: "" };
    this.changed();
    this.focus();
  }

  /**
   * A row was clicked, as in VS Code's Explorer: the cursor there, a
   * directory opens or closes, a file opens and the tree keeps the keys.
   */
  clickRow(path: string): void {
    if (this.editor.waitsForKey()) return;
    this.state = { ...this.state, cursor: path };
    const row = treeRows(this.state).find((one) => one.path === path);
    this.changed();
    this.focus();
    if (row === undefined) return;
    if (row.directory) this.handleKey("<CR>");
    else this.openFile(path, false);
  }

  /** A row was double-clicked: a file opens and its window has the keys. */
  openRow(path: string): void {
    if (this.editor.waitsForKey()) return;
    const row = treeRows(this.state).find((one) => one.path === path);
    const window = this.editor.textWindow();
    if (row === undefined || row.directory || window === undefined) return;
    this.editor.apply(goToWindow(this.editor.session, window));
    this.editor.focus();
  }

  // ---- main's answers ----------------------------------------------------------

  /** A followed directory's entries changed on disk. */
  listingChanged(change: EditorDirectoryChangeWire): void {
    if (!this.state.listings.has(change.directory)) return;
    this.take(change.directory, change.listing);
  }

  // ---- carrying out a key's effects ----------------------------------------------

  private carry(effect: TreeEffect): void {
    switch (effect.type) {
      case "list":
        for (const directory of effect.directories) this.list(directory);
        this.followDirectories();
        break;
      case "open":
        this.openFile(effect.path);
        break;
      case "create":
        void this.create(effect.directory);
        break;
      case "rename":
        void this.rename(effect.path);
        break;
      case "delete":
        void this.remove(effect.path);
        break;
      case "filter":
        this.filteringNow = true;
        this.changed();
        requestAnimationFrame(() => this.filterElement?.focus());
        break;
      case "close":
        this.close();
        break;
    }
  }

  private ensureRoot(): void {
    if (this.state.listings.has(this.state.root)) {
      this.followDirectories();
      return;
    }
    this.state = withListing(this.state, this.state.root, { kind: "loading" });
    this.list(this.state.root);
    this.followDirectories();
  }

  private list(directory: string): void {
    void this.ports.list(directory).then(
      (listing) => {
        this.take(directory, listing);
      },
      (error: unknown) => {
        this.take(directory, { kind: "failed", reason: String(error) });
      },
    );
  }

  private take(directory: string, listing: EditorListingWire): void {
    this.state = withListing(this.state, directory, listing);
    this.followDirectories();
    this.changed();
  }

  /** Tell main the shown directories, when they changed. */
  private followDirectories(): void {
    const directories = this.openNow ? shownDirectories(this.state) : [];
    const key = JSON.stringify(directories);
    if (key === this.followed) return;
    this.followed = key;
    this.ports.watch(directories);
  }

  /**
   * Open `path` in the window that was current before the tree's; that
   * window has the keys after, unless `focus` is false. With none, in a
   * new place right of the tree's, which has them.
   */
  private openFile(path: string, focus = true): void {
    const s = this.editor.session;
    const window = this.editor.textWindow();
    const files = filesWindow(s);
    const step =
      window !== undefined
        ? andThen(openPath(s, { path, window }), (t) =>
            focus ? goToWindow(t, window) : ok(t),
          )
        : openPath(s, {
            path,
            ...(files === undefined ? {} : { window: files }),
            split: "right",
          });
    if (step.error !== undefined) {
      this.editor.report(errorNotice(step.error));
      return;
    }
    if (window !== undefined) this.editor.markJump(window);
    this.editor.apply(step);
  }

  /** The cursor's path relative to the root, for a question's words. */
  private shown(path: string): string {
    const root = this.state.root;
    if (path === root) return baseName(root);
    return isWithin(path, root)
      ? path.slice(root === "/" ? 1 : root.length + 1)
      : path;
  }

  /** Ask in the quick pick; the keys wait meanwhile. */
  private async ask(request: QuickPickRequestWire): Promise<number | string> {
    this.asking = true;
    try {
      return await this.ports.ask(request);
    } finally {
      this.asking = false;
      if (this.focusedNow) this.editor.focus();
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
    this.editor.report({ summary: what, technical: done.reason });
    return true;
  }

  private async create(directory: string): Promise<void> {
    const where =
      directory === this.state.root ? "" : `${this.shown(directory)}/`;
    // A name that cannot be taken is said by the dialog that asked, with
    // what was typed still in its field: asked again, not a notice.
    const answer = await this.askName(
      where === ""
        ? "新しいファイルまたはフォルダ"
        : `${where} に新しいファイルまたはフォルダ`,
      "",
      (typed) => {
        const at = normalisePath(directory, typed);
        return !isWithin(at, directory) || at === directory
          ? `${typed} は ${baseName(directory)} の外になります。この中の名前を入力してください。`
          : undefined;
      },
    );
    if (answer === undefined) return;
    const folder = answer.endsWith("/");
    const path = normalisePath(directory, answer);
    const done = await this.ports.create(path, folder);
    if (this.failed("作成できませんでした。", done)) return;
    this.relistUpTo(directory, path);
    const shown = reveal(this.state, path);
    this.state = shown.state;
    for (const effect of shown.effects) this.carry(effect);
    this.changed();
  }

  private async rename(path: string): Promise<void> {
    const parent = parentOf(path);
    const answer = await this.askName(
      `${this.shown(path)} の名前を変更`,
      baseName(path),
      (typed) => {
        const at = normalisePath(parent, typed);
        return at !== path && isWithin(at, path)
          ? `${typed} は ${baseName(path)} 自身の中になります。別の名前を入力してください。`
          : undefined;
      },
    );
    if (answer === undefined) return;
    const to = normalisePath(parent, answer);
    if (to === path) return;
    const done = await this.ports.rename(path, to);
    if (this.failed("名前を変更できませんでした。", done)) return;
    this.moveBuffers(path, to);
    this.state = renamed(this.state, path, to);
    this.list(parent);
    this.relistUpTo(this.state.root, to);
    const shown = reveal(this.state, to);
    this.state = shown.state;
    for (const effect of shown.effects) this.carry(effect);
    this.changed();
  }

  private async remove(path: string): Promise<void> {
    const directory = treeRows(this.state).find(
      (row) => row.path === path,
    )?.directory;
    const answer = await this.ask({
      title: `${this.shown(path)} を削除しますか？`,
      question: "",
      rows: [
        { label: "キャンセル", english: "Cancel", detail: "削除しません。" },
        {
          label: "削除",
          english: "Delete",
          detail:
            directory === true
              ? "フォルダとその中身をすべてディスクから削除します。元に戻せません。"
              : "ファイルをディスクから削除します。元に戻せません。",
        },
      ],
    });
    if (answer !== 1) return;
    const done = await this.ports.remove(path);
    if (this.failed("削除できませんでした。", done)) return;
    this.list(parentOf(path));
  }

  /** List again `directory` and those between it and `path`'s parent (a create or rename landed there). */
  private relistUpTo(directory: string, path: string): void {
    for (let up = parentOf(path); isWithin(up, directory); up = parentOf(up)) {
      if (this.state.listings.has(up)) this.list(up);
      if (up === directory || up === "/") break;
    }
  }

  /** A rename: every buffer at or under `from` is now at or under `to`. */
  private moveBuffers(from: string, to: string): void {
    const session = movedBuffers(this.editor.session, from, to);
    if (session !== this.editor.session) this.editor.apply(ok(session));
  }

  private changed(): void {
    this.viewNow = undefined;
    for (const listener of [...this.listeners]) listener();
  }

  private computeView(): TreeView {
    const rows = treeRows(this.state);
    const root = this.state.listings.get(this.state.root);
    return {
      open: this.openNow,
      root: this.state.root,
      rows,
      cursor: cursorIndex(this.state, rows),
      focused: this.focusedNow,
      filtering: this.filteringNow,
      filter: this.state.filter,
      ...(root?.kind === "failed" ? { failed: root.reason } : {}),
    };
  }
}
