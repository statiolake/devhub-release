/**
 * The Editor page's file tree (`docs/editor-tasks.md` FT1): a left pane of
 * the page, in VS Code's Explorer look (`FileTree.tsx`), with nvim-tree's
 * keys as the master's Neovim has them (`model.ts`).
 *
 * - **Opening and the keys.** `<C-b>` in normal mode opens the tree and
 *   gives it the keys, or gives it the keys when it is open; in the tree it
 *   closes it (as `q` does). `CTRL-W h` at the left edge of the windows
 *   gives the tree the keys, `CTRL-W l` in the tree gives them back to the
 *   current window (`page/main.tsx` routes the keys; the page's one
 *   keydown listener is the only one).
 * - **Listing** is lazy, on the Workspace's machine (`EditorBridge`
 *   `listEditorDirectory`): the root when the tree first opens, a
 *   directory when it is first expanded. The shown directories are
 *   followed (`watchEditorDirectories`, F10's watcher), and a change
 *   lists them again; `R` lists every one again.
 * - **Opening a file** is the session's `openPath` in the current window,
 *   which then has the keys (nvim-tree's `edit`).
 * - **Create, rename, delete** ask in DevHub's quick pick (`askEditor`): a
 *   line to type (a trailing `/` makes a folder; `a/b/c.txt` makes the
 *   folders on the way), or a confirmation whose first row, the one Return
 *   takes, is Cancel. A rename moves the buffers of what it renamed to the
 *   new path, so they stay the same buffers, still modified or not.
 * - **Its place** (open, width) is kept per Workspace by main
 *   (`saveEditorTree`, `editor-sessions.json`).
 */

import type {
  EditorDirectoryChangeWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorTreeWire,
  QuickPickRequestWire,
} from "../../../ipc/contract";
import type { Key } from "../../core/types";
import {
  currentWindowId,
  normalisePath,
  ok,
  type Session,
  type Step,
  type WindowId,
} from "../../session/model";
import { openPath } from "../../session/open";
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
  save(tree: EditorTreeWire): void;
}

/** What the tree needs of the editor (`EditorController`). */
export interface TreeEditor {
  readonly session: Session;
  apply(step: Step): void;
  /** Give the keys to the current window. */
  focus(): void;
  /** An error: DevHub's notice (`notices.ts`). */
  report(notice: EditorNotice): void;
  /** An open is a jump of `window`'s (`CTRL-O` comes back). */
  markJump(window: WindowId): void;
  /** A question (`:s///c`) or a shell command waits for the editor's key: the tree takes none. */
  waitsForKey(): boolean;
}

export const DEFAULT_WIDTH = 240;
export const MIN_WIDTH = 120;
/** The windows keep at least this much of the page. */
export const MIN_EDITOR_WIDTH = 320;
/**
 * Each window of the tab page keeps at least this much (some 25 columns):
 * narrower, its lines wrap every few characters. The tree gives way first —
 * it narrows, then folds away — so the windows keep it.
 */
export const MIN_WINDOW_WIDTH = 200;

/** What the pane draws. */
export interface TreeView {
  readonly open: boolean;
  /** The pane's width on the page now. */
  readonly width: number;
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
  private openNow: boolean;
  private widthNow: number;
  private pageWidth = Number.POSITIVE_INFINITY;
  /** Windows in the tab page now: each wants `MIN_WINDOW_WIDTH`. */
  private windowsNow = 1;
  private focusedNow = false;
  private filteringNow = false;
  private viewNow: TreeView | undefined;
  private readonly listeners = new Set<() => void>();
  private followed = "";
  /** The pane's element, which takes the focus (`FileTree.tsx`). */
  element: HTMLElement | null = null;
  /** The filter's field (`FileTree.tsx`). */
  filterElement: HTMLInputElement | null = null;
  /** A question is out in the quick pick: keys wait for its answer. */
  private asking = false;

  constructor(
    root: string,
    kept: EditorTreeWire | undefined,
    private readonly ports: TreePorts,
    private readonly editor: TreeEditor,
  ) {
    this.state = initialTree(normalisePath("/", root));
    this.openNow = kept?.open ?? false;
    this.widthNow = Math.max(MIN_WIDTH, kept?.width ?? DEFAULT_WIDTH);
    if (this.openNow) this.ensureRoot();
  }

  // ---- what the page reads ------------------------------------------------------

  get open(): boolean {
    return this.openNow;
  }

  /** Whether the tree has the keys (its pane or its filter field has the focus). */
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

  /** The pane's width in a page `pageWidth` wide: 0 while closed. */
  paneWidth(pageWidth: number, windows = this.windowsNow): number {
    if (!this.openNow) return 0;
    const need = Math.max(MIN_EDITOR_WIDTH, MIN_WINDOW_WIDTH * windows);
    // Too narrow to have both: the windows keep the page, the pane folds
    // away (it is still open, and shows again when there is room).
    if (pageWidth - MIN_WIDTH < need) return 0;
    return Math.min(pageWidth - need, Math.max(MIN_WIDTH, this.widthNow));
  }

  /** Whether the pane is open but folded away for want of room. */
  get folded(): boolean {
    return this.openNow && this.paneWidth(this.pageWidth) === 0;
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

  /** The page's width (its layout, `page/main.tsx`). */
  setPageWidth(width: number, windows = 1): void {
    if (width === this.pageWidth && windows === this.windowsNow) return;
    this.pageWidth = width;
    this.windowsNow = windows;
    this.changed();
  }

  // ---- opening, closing, the keys -----------------------------------------------

  /** `<C-b>` from the editor: open the tree, or give it the keys when it is open. */
  fromEditor(): void {
    if (this.folded) return;
    if (!this.openNow) {
      this.openNow = true;
      this.ensureRoot();
      this.save();
      this.changed();
    }
    this.focus();
  }

  /** `CTRL-W h` at the windows' left edge: the keys to the tree when it is open. */
  takeFocus(): boolean {
    if (!this.openNow || this.folded) return false;
    this.focus();
    return true;
  }

  close(): void {
    if (!this.openNow) return;
    const had = this.focusedNow;
    this.openNow = false;
    this.filteringNow = false;
    this.followDirectories();
    this.save();
    this.changed();
    if (had) this.editor.focus();
  }

  /** The pane or its field took or lost the focus (`FileTree.tsx`). */
  setFocused(focused: boolean): void {
    // A click into the pane while the editor waits for its key: the
    // focus goes back, the key is still the editor's.
    if (focused && this.editor.waitsForKey()) {
      this.editor.focus();
      return;
    }
    if (this.focusedNow === focused) return;
    this.focusedNow = focused;
    this.changed();
  }

  focus(): void {
    // Drawn on the next frame when it was closed: focus once it is there.
    const element = this.element;
    if (element) element.focus();
    else requestAnimationFrame(() => this.element?.focus());
  }

  /** A key while the tree has the keys. */
  handleKey(key: Key): void {
    if (this.asking) return;
    const step = treeKey(this.state, key);
    this.state = step.state;
    this.changed();
    for (const effect of step.effects) this.carry(effect);
  }

  setWidth(width: number, save: boolean): void {
    this.widthNow = Math.max(MIN_WIDTH, Math.round(width));
    if (save) this.save();
    this.changed();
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
    if (row !== undefined && !row.directory) this.editor.focus();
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
      case "focusEditor":
        this.editor.focus();
        break;
      case "resize":
        this.setWidth(this.widthNow + effect.by, true);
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

  /** Open `path` in the current window; that window has the keys after, unless `focus` is false. */
  private openFile(path: string, focus = true): void {
    const step = openPath(this.editor.session, { path });
    if (step.error !== undefined) {
      this.editor.report(errorNotice(step.error));
      return;
    }
    this.editor.markJump(currentWindowId(this.editor.session));
    this.editor.apply(step);
    if (focus) this.editor.focus();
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
      if (this.openNow) this.focus();
    }
  }

  private failed(what: string, done: EditorPathDoneWire): boolean {
    if (done.kind === "done") return false;
    this.editor.report({ summary: what, detail: done.reason });
    return true;
  }

  private async create(directory: string): Promise<void> {
    const where =
      directory === this.state.root ? "" : `${this.shown(directory)}/`;
    const answer = await this.ask({
      title:
        where === ""
          ? "新しいファイルまたはフォルダ"
          : `${where} に新しいファイルまたはフォルダ`,
      question: "",
      rows: [],
      input: { default: "" },
    });
    if (typeof answer !== "string" || answer.trim() === "") return;
    const folder = answer.endsWith("/");
    const path = normalisePath(directory, answer);
    if (!isWithin(path, directory) || path === directory) {
      this.editor.report({
        summary: `作成しませんでした: ${answer} は ${baseName(directory)} の中にありません`,
      });
      return;
    }
    const done = await this.ports.create(path, folder);
    if (this.failed(`作成できませんでした`, done)) return;
    this.relistUpTo(directory, path);
    const shown = reveal(this.state, path);
    this.state = shown.state;
    for (const effect of shown.effects) this.carry(effect);
    this.changed();
  }

  private async rename(path: string): Promise<void> {
    const parent = parentOf(path);
    const answer = await this.ask({
      title: `${this.shown(path)} の名前を変更`,
      question: "",
      rows: [],
      input: { default: baseName(path) },
    });
    if (typeof answer !== "string" || answer.trim() === "") return;
    const to = normalisePath(parent, answer);
    if (to === path) return;
    if (isWithin(to, path)) {
      this.editor.report({
        summary: `名前を変更しませんでした: ${answer} は ${baseName(path)} の中にあります`,
      });
      return;
    }
    const done = await this.ports.rename(path, to);
    if (this.failed("名前を変更できませんでした", done)) return;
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
        { label: "キャンセル", detail: "削除しません。" },
        {
          label: "削除",
          detail:
            directory === true
              ? "フォルダとその中身をすべてディスクから削除します。元に戻せません。"
              : "ファイルをディスクから削除します。元に戻せません。",
        },
      ],
    });
    if (answer !== 1) return;
    const done = await this.ports.remove(path);
    if (this.failed("削除できませんでした", done)) return;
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

  private save(): void {
    this.ports.save({ open: this.openNow, width: this.widthNow });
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
      width: this.paneWidth(this.pageWidth),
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
