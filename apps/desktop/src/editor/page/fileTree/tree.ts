/**
 * The Editor page's file tree: drawn in the
 * window that shows the session's `files` buffer (`session/ownBuffers.ts`),
 * at its place in the Workspace's tree like any window, in VS Code's
 * Explorer look (`FileTree.tsx`), with nvim-tree's keys as a common
 * Neovim setup has them (`model.ts`).
 *
 * - **Opening and the keys.** The tree is a row of the new-page picker
 *   (`docs/editor.md`, "The file tree"); `q` in it closes it. The tree has the keys while its window is
 *   current: the page gives them to it before the engine (`mount.tsx`),
 *   all but `:`, which is the window's as in any window. Its width is
 *   its pane's (`<D-q><Left>` / `<D-q><Right>`, the seam).
 * - **Listing** is lazy, on the Workspace's machine (`EditorBridge`
 *   `listEditorDirectory`): a directory each time it comes to be shown,
 *   its last listing staying until the new one is there. The shown
 *   directories that have answered are followed (`watchEditorDirectories`,
 *   main's watcher), and a change lists them again; `R` lists every one
 *   again.
 * - **What it shows, kept** (`TreeState` and `scrollTop`, this object's,
 *   which outlives the tree's window: the Workspace's Editor page has it
 *   for its life, and a page discarded and made again is given it back,
 *   its folders listed again (`kept`, `EditorStartWire.fileTree`), as the
 *   windows' scroll is kept; not across a restart):
 *   each showing finds the tree as it was left, its folders open or closed
 *   and scrolled where it was. One rule changes that: shown while an Editor
 *   window shows a file under the root (the Editor window last used,
 *   `TreeEditor.textWindow`), the tree opens the folders down to that file
 *   and puts the cursor on it, brought into sight (`reveal`). With no such
 *   file nothing moves.
 * - **Into sight** goes the cursor's row whenever the cursor moves (a key,
 *   a click, the search, a reveal), and only then: a listing that comes or
 *   changes leaves the scroll where it is. A row still being listed is
 *   brought into sight when it comes (`sightWanted`).
 * - **Opening a file** is nvim-tree's (`TreeOpenWay`, `openOutside`):
 *   `<CR>` `o` `l` and a click show it in the Editor window last used (the
 *   one current before the tree, back past a browser or any pane that is
 *   not an Editor window: `TreeEditor.textWindow`), which switches the
 *   buffer it shows, as `:e` does; `<C-v>` opens it in a new window right
 *   of that one, `<C-x>` below. With no Editor window in the tab, a new
 *   window right of the tree's. The keys go to that window, but for a
 *   click, which leaves them to the tree.
 * - **The file operations** are the commands of `model/fileTreeCommands.ts`
 *   (`files:<id>`): a key of the binding table's `files` place, looked up
 *   before the list keys above (`handleKey`), and an item of the
 *   right-click menu (`openMenu`) run the same `command`. They act on the
 *   cursor's row (a right-click puts the cursor there first; below the
 *   rows, the root). One row: the tree has one cursor, no selection of
 *   several.
 * - **In main, confined to the root.** Every operation is one
 *   `EditorTreeOpWire` (`ports.op`), carried out on the Workspace's
 *   machine under the tree's root (`files.ts` `treeOp`: symbolic links
 *   resolved, the root itself never renamed, moved or trashed). What it
 *   could not do is said, each path with why.
 * - **Create and rename** ask in DevHub's quick pick (`askEditor`): a line
 *   to type (a trailing `/` makes a folder; `a/b/c.txt` makes the folders
 *   on the way). A rename or a move moves the buffers of what it moved to
 *   the new path, so they stay the same buffers, still modified or not. A
 *   path an unsaved buffer has takes nothing (`TreeEditor.unsavedAt`): a
 *   file has one buffer.
 * - **Copy, cut, paste, duplicate, a drop** are one move or copy
 *   (`transfer`): into the folder of the row (a file row: its folder; below
 *   the rows: the root), under a free name when the folder has the name
 *   (`a copy.txt`, Finder's and VS Code's), never over anything. Copy and
 *   cut keep the row in the tree's own clipboard (a cut row is drawn
 *   dragged) until pasted; a cut pasted is moved, once. A drop behaves as
 *   Finder and VS Code's Explorer do, never as an open:
 *   a row dragged onto a folder is moved
 *   there, copied with the platform's copy modifier (Option on the Mac,
 *   Control on Windows and Linux: `copiesOnDrop`); files dragged from the
 *   OS are copied there, as a file manager copies across disks (this Mac's
 *   files: refused for a Workspace on another machine). The drop comes
 *   through the document's one router (`shell/pageDrops/router.ts`), as
 *   the tree window's page's handling (`editor/page/drops.ts`). The folder
 *   that would take it wears the drop mark; a folder a row cannot go into
 *   (itself, under itself) wears none.
 * - **Trash** puts the row in the Trash (`shell.trashItem`), after a
 *   question whose first row, the one Return takes, is the trash; nothing is
 *   deleted for good. A Workspace on another machine has no Trash: refused,
 *   and said.
 * - **The menu** is DevHub's native context menu (`showContextMenu`): the
 *   commands, each with its first single key from the table, then the
 *   enabled extensions' `command.fileTree` entries whose `when` holds for
 *   the row, run with the row's path (`runEntry`).
 */

import { ownWindow } from "../../session/ownBuffers";
import { normalisePath } from "../../../model/pathNames";
import { machineFile } from "../../../model/workspaceFile";
import { Listeners } from "../../../model/listeners";
import type { QuickPickRequestWire } from "../../../ipc/quickPick";
import type {
  EditorDirectoryChangeWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorTreeDoneWire,
  EditorTreeOpWire,
} from "../../../ipc/editorFiles";
import type { ContextMenu } from "../../../ipc/contextMenu";
import type { FileTreeCommandsWire } from "../../../ipc/extensionCommands";
import {
  transferPlan,
  type FileTreeCommandId,
} from "../../../model/fileTreeCommands";
import { lookupPlace } from "../personKeymap";
import { boundPageCommandId, pageCommandName } from "../../../model/pagePlaces";
import type { Key } from "../../core/types";
import type { CmdlineEnv } from "../../core/cmdline";
import type { BoundCommands, SharedServices } from "../../core/services";
import type { LineContext, LineNote } from "../CommandLine";
import {
  bufferOf,
  machinePath,
  windowOf,
  type Session,
  type SessionStep,
} from "../../session/model";
import { openOutside, type OutsideOpener } from "../openOutside";
import { closeWindow, goToWindow } from "../../session/windows";
import { editorWindowOf } from "../../session/open";
import {
  cursorIndex,
  dropFolder,
  initialTree,
  listAnew,
  reveal,
  setRoot,
  shownDirectories,
  treeKey,
  untyped,
  treeRows,
  withListing,
  type TreeEffect,
  type TreeOpenWay,
  type FileTreeRow,
  type TreeState,
  type TreeStep,
} from "./model";
import type { Notice } from "../../../model/notice";
import { droppedElsewhere } from "../../../model/droppedPaths";
import type {
  DropLanding,
  DropSource,
} from "../../../shell/pageDrops/registry";
import type { EditorFileTreeViewWire } from "../../../ipc/editor";
import { failureWords, operationFailed } from "../../../shell/failure";
import { failureText, NamedFailure } from "../../../model/failure";
import { TreeFiles } from "./treeFiles";
import { TreeSearchLine } from "./treeSearchLine";
import { treeMenuItems } from "./treeMenu";

/** The tree's element (`FileTree.tsx`): what is dropped on it is the tree's. */
export const TREE_ELEMENT_CLASS = "devhub-editor-tree";

/** Whether `target` is in the tree: a drop there is the tree's, never the page's open. */
export function overTree(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(`.${TREE_ELEMENT_CLASS}`) !== null
  );
}

/** The row of the tree under `target` (its path), or undefined below the rows. */
export function treeRowAt(target: Element): string | undefined {
  if (!overTree(target)) return undefined;
  return (
    target.closest<HTMLElement>("[data-path]")?.getAttribute("data-path") ??
    undefined
  );
}

/** What the tree needs of main (`EditorBridge`). */
export interface TreePorts {
  list(path: string): Promise<EditorListingWire>;
  /** A file operation, carried out in main under the root (`EditorTreeOpWire`). */
  op(op: EditorTreeOpWire): Promise<EditorTreeDoneWire>;
  /** Show a path in Finder (refused for a Workspace elsewhere). */
  reveal(path: string): Promise<EditorPathDoneWire>;
  writeClipboard(text: string): Promise<void>;
  /** A `pane` line of the Workspace's (`ターミナルで開く`). */
  runPane(words: readonly string[]): Promise<void>;
  /** DevHub's native context menu: the id chosen, or none. */
  showMenu(request: ContextMenu): Promise<string | undefined>;
  /** The enabled extensions' `command.fileTree` entries. */
  entries(): Promise<readonly FileTreeCommandsWire[]>;
  /** An extension's file tree entry, run with these paths under `root`. */
  runEntry(
    repository: string,
    id: string,
    root: string,
    paths: readonly string[],
  ): Promise<void>;
  watch(directories: readonly string[]): void;
  ask(request: QuickPickRequestWire): Promise<number | string>;
  /** The Workspace's machine when it is not this Mac: the OS's files cannot be copied there. */
  readonly remote: string | undefined;
}

/** What the tree needs of the editor (`EditorController`). */
export interface TreeEditor extends OutsideOpener {
  readonly session: Session;
  apply(step: SessionStep): void;
  /** A step carried out, or its error said. */
  runStep(step: SessionStep): void;
  /** What was at or under the path `from` is at `to` now: its buffers follow. */
  moved(from: string, to: string): void;
  /** Why nothing may be moved to `path`, if so: an unsaved buffer has it. */
  unsavedAt(path: string): string | undefined;
  /** Give the keys to the current window. */
  focus(): void;
  /** Whether the page has the keys (the tree's window is current: it has them then). */
  hasKeys(): boolean;
  /** Hear the session change. */
  subscribe(listener: () => void): () => void;
  /** An error: DevHub's notice (`notices.ts`). */
  report(notice: Notice): void;
  /** A question (`:s///c`) or a shell command waits for the editor's key: the tree takes none. */
  waitsForKey(): boolean;
  /** What the search line is given: the Editor's registers and settings (its case options too). */
  lineServices(): SharedServices;
  /** DevHub's commands for the line's own bindings. */
  readonly lineCommands: BoundCommands;
  /** The Editor's histories: the search line's is its `/` lines. */
  cmdlineEnv(): CmdlineEnv;
}

/** What the status bar says of the tree's search: the row among those it finds (`3/17`). */
export interface TreeSearchCount {
  readonly pattern: string;
  readonly index: number;
  readonly total: number;
}

/** What the pane draws. */
export interface TreeView {
  readonly open: boolean;
  readonly root: string;
  readonly rows: readonly FileTreeRow[];
  /** The cursor's row, or -1 with none. */
  readonly cursor: number;
  /** Whether the tree has the keys. */
  readonly focused: boolean;
  /** The search line is open (`/` `?`). */
  readonly line: "/" | "?" | undefined;
  /** What the line typed so far finds, at its end (`3/17`). */
  readonly lineNote: LineNote | undefined;
  /** The root has not been listed yet: no rows is not an empty folder. */
  readonly listing: boolean;
  /** The root could not be listed: why. */
  readonly failed?: string;
  /** The row cut and not yet pasted (drawn as dragged). */
  readonly cut?: string;
  /** The row being dragged (drawn as dragged). */
  readonly dragged?: string;
  /** The folder a drag over the tree would land in now (it wears the drop mark). */
  readonly landing?: string;
  /**
   * The cursor moved and its row is shown: bring it into sight now
   * (`FileTree.sighted` says it was).
   */
  readonly sight: boolean;
}

export class FileTree {
  private state: TreeState;
  /** Whether its window was there when the session last changed. */
  private openNow = false;
  private focusedNow = false;
  private viewNow: TreeView | undefined;
  private readonly listeners = new Listeners<() => void>();
  private followed = "";
  /** The directories shown, each with whether it has answered since it came to be. */
  private readonly answered = new Map<string, boolean>();
  /** The rows' scrolling element (`FileTree.tsx`): its height is the page `<C-d>` halves. */
  rowsElement: HTMLElement | null = null;
  /**
   * How far the rows are scrolled, in pixels: what the view is put back to
   * when the tree is shown again (`FileTree.tsx`).
   */
  private scrollTopNow = 0;
  /** The cursor moved and its row has not been brought into sight yet. */
  private sightWanted = false;
  /** The cursor when the tree last changed: a move wants sight. */
  private cursorBefore: string | undefined;
  /** Keys typed toward a binding of the `files` table, a prefix so far. */
  private typed: readonly Key[] = [];
  /** What its file commands do on the disk, and ask. */
  private readonly files: TreeFiles;
  /** Its search line. */
  private readonly searchLine: TreeSearchLine;
  /** The row being dragged, and the folder a drag over the tree lands in now. */
  private draggedNow: string | undefined;
  private landingNow: string | undefined;

  constructor(
    root: string,
    private readonly ports: TreePorts,
    private readonly editor: TreeEditor,
    /** The tree as the page this one replaces went (`kept`). */
    restored?: EditorFileTreeViewWire,
  ) {
    this.state =
      restored === undefined
        ? initialTree(normalisePath("/", root))
        : {
            ...initialTree(restored.root),
            expanded: new Set(restored.expanded),
            cursor: restored.cursor,
          };
    const part = this.part();
    this.files = new TreeFiles(part);
    this.searchLine = new TreeSearchLine(part);
    this.scrollTopNow = restored?.scrollTop ?? 0;
    // The cursor given back has not moved: the scroll kept is where it goes.
    this.cursorBefore = this.state.cursor;
    editor.subscribe(() => {
      this.follow();
    });
    this.follow();
  }

  /** What its parts work on (`treeFiles.ts`, `treeSearchLine.ts`): the tree as it is at each moment. */
  private part() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const tree = this;
    return {
      get state() {
        return tree.state;
      },
      set state(next: TreeState) {
        tree.state = next;
      },
      ports: this.ports,
      editor: this.editor,
      get focused() {
        return tree.focusedNow;
      },
      show: (step: TreeStep) => {
        this.show(step);
      },
      list: (directory: string) => {
        this.list(directory);
      },
      focus: () => {
        this.focus();
      },
      changed: () => {
        this.changed();
      },
    };
  }

  /** Its window came, went, or became current or not: listed once shown, followed while it is. */
  private follow(): void {
    const s = this.editor.session;
    const window = ownWindow(s, "files");
    const open = window !== undefined;
    const focused = open && s.current === window && this.editor.hasKeys();
    if (open === this.openNow && focused === this.focusedNow) return;
    const shown = open && !this.openNow;
    this.openNow = open;
    this.focusedNow = focused;
    if (shown) {
      this.followDirectories();
      this.revealOpenFile();
    }
    if (!open) this.searchLine.dropped();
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
    return this.listeners.add(listener);
  }

  /** Make `directory` the root (listed now when the tree is open, else when it opens). */
  changeRoot(directory: string): void {
    const root = normalisePath("/", directory);
    if (this.openNow) this.show(setRoot(this.state, root, undefined));
    else {
      this.state = { ...this.state, root, cursor: undefined };
      this.changed();
    }
  }

  /**
   * What the page made again shows the tree from (`editorFlushed`): its
   * root, its folders open, its cursor and its scroll. The listings are
   * not carried: they are read again as each folder is shown.
   */
  kept(): EditorFileTreeViewWire {
    return {
      root: this.state.root,
      expanded: [...this.state.expanded],
      ...(this.state.cursor === undefined ? {} : { cursor: this.state.cursor }),
      scrollTop: this.scrollTopNow,
    };
  }

  /** How far the rows are scrolled (`FileTree.tsx` puts a new view there). */
  get scrollTop(): number {
    return this.scrollTopNow;
  }

  /** The rows were scrolled (the person, a key, a row brought into sight). */
  scrolled(top: number): void {
    this.scrollTopNow = top;
  }

  /** The cursor's row was brought into sight (`TreeView.sight`). */
  sighted(top: number): void {
    this.scrollTopNow = top;
    if (!this.sightWanted) return;
    this.sightWanted = false;
    this.changed();
  }

  // ---- opening, closing, the keys -----------------------------------------------

  /** Close its window. */
  close(): void {
    const window = ownWindow(this.editor.session, "files");
    if (window === undefined) return;
    this.editor.apply(closeWindow(this.editor.session, { window }));
  }

  /** The tree has the keys: its window is current, the page has them. */
  focus(): void {
    const s = this.editor.session;
    const window = ownWindow(s, "files");
    // From a press on it or its own field: its place has the keyboard already.
    if (window !== undefined && s.current !== window)
      this.editor.apply(goToWindow(s, window, { place: false }));
    this.editor.focus();
  }

  /**
   * A key while the tree has the keys: the `files` table's first (a file
   * operation, `files:<id>`), then the tree's own list keys (`treeKey`);
   * keys that only began a binding and went nowhere are the list's, in
   * order (`g` then `g` is `gg`).
   */
  handleKey(key: Key): void {
    if (this.files.asking) return;
    const typed = [...this.typed, key];
    const found = lookupPlace("files", typed);
    if (found === "prefix") {
      this.typed = typed;
      return;
    }
    this.typed = [];
    if (found !== undefined) {
      this.state = untyped(this.state);
      const id = boundPageCommandId("files", found.command);
      if (id !== undefined) void this.command(id);
      return;
    }
    for (const one of typed) this.listKey(one);
  }

  private listKey(key: Key): void {
    this.show(treeKey(this.state, key, this.halfPage()));
  }

  /** Half the rows the view shows (at least one). */
  private halfPage(): number {
    const element = this.rowsElement;
    const row = element?.querySelector<HTMLElement>("[data-index]");
    if (!element || !row || row.offsetHeight === 0) return 1;
    return Math.max(1, Math.floor(element.clientHeight / row.offsetHeight / 2));
  }

  /** What the one command line is opened with here (`TreeSearchLine.lineContext`). */
  lineContext(kind: "/" | "?"): LineContext {
    return this.searchLine.lineContext(kind);
  }

  /** What the status bar says of the search (`TreeSearchLine.searchCount`): none while the tree is closed. */
  searchCount(): TreeSearchCount | undefined {
    return this.openNow ? this.searchLine.searchCount() : undefined;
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
    if (row.directory) this.listKey("<CR>");
    else this.openFile(path, "edit", false);
  }

  /** 再試行, where a folder says it could not be listed: it is listed as at first. */
  listAgain(directory: string): void {
    this.show(listAnew(this.state, directory));
    this.focus();
  }

  /**
   * A row was double-clicked: a file opens (the click before opened it
   * already: the same window) and its window has the keys.
   */
  openRow(path: string): void {
    if (this.editor.waitsForKey()) return;
    const row = treeRows(this.state).find((one) => one.path === path);
    if (row === undefined || row.directory) return;
    this.openFile(path, "edit");
    this.editor.focus();
  }

  // ---- the file operations --------------------------------------------------------

  /** The cursor's row's path, or undefined with none (the root). */
  private cursorPath(): string | undefined {
    const rows = treeRows(this.state);
    return rows[cursorIndex(this.state, rows)]?.path;
  }

  /**
   * A file tree command from a command line opened over the tree
   * (`files:<id>`): on the cursor's row, as its key runs it. Why it does
   * not run now, or nothing.
   */
  lineCommand(id: FileTreeCommandId): string | undefined {
    if (this.editor.waitsForKey()) return "コマンドの応答を待っています";
    if (!this.files.applies(id, this.cursorPath()))
      return id === "paste"
        ? "貼り付けるものがありません"
        : "カーソルの行に使えないコマンドです";
    void this.command(id);
    return undefined;
  }

  /**
   * A file tree command (`files:<id>`, a key or a menu item) on `path`: the
   * cursor's row by default; undefined, the root.
   */
  command(
    id: FileTreeCommandId,
    path: string | undefined = this.cursorPath(),
  ): Promise<void> {
    return this.files.run(id, path);
  }

  /**
   * The right-click menu on the row at `path` (undefined: below the rows,
   * the root), at the window's point `at`: the cursor goes to the row, the
   * file tree commands are listed with their keys, then the extensions'
   * entries for the row, and the one chosen runs.
   */
  async openMenu(
    path: string | undefined,
    at: { readonly x: number; readonly y: number },
  ): Promise<void> {
    if (this.editor.waitsForKey() || this.files.asking) return;
    if (path !== undefined) {
      this.state = { ...this.state, cursor: path };
      this.changed();
    }
    this.focus();
    const folder = this.files.isFolder(path);
    let offered: readonly FileTreeCommandsWire[] = [];
    try {
      offered = await this.ports.entries();
    } catch (error: unknown) {
      this.editor.report({
        summary: "拡張のファイルツリーの項目を読めませんでした。",
        technical: failureText(error),
      });
    }
    const items = treeMenuItems(offered, folder, (id) =>
      this.files.applies(id, path),
    );
    const chosen = await this.ports.showMenu({ items, at });
    if (chosen === undefined) return;
    const [kind, repository, entry] = chosen.split("\u0000");
    if (kind === "ext" && repository !== undefined && entry !== undefined) {
      try {
        await this.ports.runEntry(repository, entry, this.state.root, [
          path ?? this.state.root,
        ]);
      } catch (error: unknown) {
        this.editor.report({
          summary: "拡張の項目を実行できませんでした。",
          technical: failureText(error),
        });
      }
      return;
    }
    const id = boundPageCommandId("files", pageCommandName("files", chosen));
    if (id !== undefined) await this.command(id, path);
  }

  /**
   * The folder a drop over the row at `path` lands in (below the rows:
   * undefined), or undefined when the row dragged (`dragged`) cannot go
   * there (itself, under itself): no folder is marked then.
   */
  dropFolder(path: string | undefined, dragged?: string): string | undefined {
    const folder = dropFolder(this.state, path);
    if (
      dragged !== undefined &&
      transferPlan(dragged, folder, "copy").kind === "refused"
    )
      return undefined;
    return folder;
  }

  /** A row of the tree is dragged (drawn so), until `dragEnded`. */
  dragStarted(path: string): void {
    this.draggedNow = path;
    this.changed();
  }

  dragEnded(): void {
    if (this.draggedNow === undefined && this.landingNow === undefined) return;
    this.draggedNow = undefined;
    this.landingNow = undefined;
    this.changed();
  }

  /**
   * A drag over the row at `row` (below the rows: undefined): the folder it
   * would land in wears the drop mark, and how it lands — a row of this
   * tree moved, or copied with the copy modifier (`copy`); the OS's files
   * copied. Undefined where nothing takes it (a row over itself).
   */
  dragOver(
    row: string | undefined,
    source: DropSource,
    copy: boolean,
  ): DropLanding | undefined {
    const folder = this.dropFolder(
      row,
      source === "tree" ? this.draggedNow : undefined,
    );
    if (folder !== this.landingNow) {
      this.landingNow = folder;
      this.changed();
    }
    if (folder === undefined) return undefined;
    return { effect: source === "os" || copy ? "copy" : "move" };
  }

  /** The drag left the tree: no folder wears the mark. */
  dragLeft(): void {
    if (this.landingNow === undefined) return;
    this.landingNow = undefined;
    this.changed();
  }

  /**
   * `paths` let go over the row at `row`: rows of a tree moved into its
   * folder, or copied (`copy`); the OS's files copied there (this Mac's:
   * refused for a Workspace elsewhere, with why).
   */
  async dropped(
    row: string | undefined,
    source: DropSource,
    copy: boolean,
    paths: readonly string[],
  ): Promise<void> {
    const folder = this.dropFolder(
      row,
      source === "tree" ? paths[0] : undefined,
    );
    this.dragEnded();
    if (folder === undefined || this.editor.waitsForKey()) return;
    if (source === "tree") {
      await this.files.transfer(paths, folder, copy ? "copy" : "move");
      return;
    }
    if (this.ports.remote !== undefined)
      throw new NamedFailure(
        operationFailed(droppedElsewhere(this.ports.remote), paths.join("\n")),
      );
    await this.files.transfer(paths, folder, "copy", true);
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
        this.openFile(effect.path, effect.way);
        break;
      case "search":
        this.searchLine.open(effect.backwards);
        break;
      case "scroll": {
        // Scrolled before the cursor's row is brought into sight
        // (`FileTree.tsx`), so the cursor keeps its place in the view.
        const element = this.rowsElement;
        const row = element?.querySelector<HTMLElement>("[data-index]");
        if (element && row) element.scrollTop += effect.rows * row.offsetHeight;
        break;
      }
      case "close":
        this.close();
        break;
    }
  }

  /** A step's state taken and its effects carried out. */
  private show(step: TreeStep): void {
    this.state = step.state;
    for (const effect of step.effects) this.carry(effect);
    this.followDirectories();
    this.changed();
  }

  /**
   * Shown while the Editor window last used shows a file under the root:
   * the folders down to it opened, the cursor on it, brought into sight.
   */
  private revealOpenFile(): void {
    const s = this.editor.session;
    const window = editorWindowOf(s, this.editor.textWindow());
    if (window === undefined) return;
    const entry = bufferOf(s, windowOf(s, window).buffer);
    // A container file's path is the container's, not the tree's machine.
    const path = machinePath(entry);
    if (path === undefined) return;
    const step = reveal(this.state, path);
    if (step.state === this.state) return;
    this.sightWanted = true;
    this.show(step);
  }

  private list(directory: string): void {
    if (!this.answered.has(directory)) this.answered.set(directory, false);
    if (!this.state.listings.has(directory))
      this.state = withListing(this.state, directory, { kind: "loading" });
    void this.ports.list(directory).then(
      (listing) => {
        this.take(directory, listing);
      },
      (error: unknown) => {
        this.take(directory, { kind: "failed", reason: failureWords(error) });
      },
    );
  }

  private take(directory: string, listing: EditorListingWire): void {
    // One whose machine did not answer keeps its rows: they are what was last
    // known, and that the machine is silent is said of the machine.
    const kept =
      listing.kind === "failed" &&
      listing.unanswered === true &&
      this.state.listings.get(directory)?.kind === "entries";
    if (!kept) this.state = withListing(this.state, directory, listing);
    if (this.answered.has(directory)) this.answered.set(directory, true);
    this.followDirectories();
    this.changed();
  }

  /**
   * Keep up with the directories shown. One that comes to be shown (its
   * folder opened, the tree back) is listed, again if it was before, since
   * nothing followed it meanwhile; what was listed stays until the new
   * listing comes. Only once it has answered is main told to follow it: on
   * this machine that asks the disk on main's own thread.
   */
  private followDirectories(): void {
    const shown = this.openNow ? shownDirectories(this.state) : [];
    for (const directory of [...this.answered.keys()])
      if (!shown.includes(directory)) this.answered.delete(directory);
    for (const directory of shown)
      if (!this.answered.has(directory)) this.list(directory);
    const directories = shown.filter((directory) =>
      this.answered.get(directory),
    );
    const key = JSON.stringify(directories);
    if (key === this.followed) return;
    this.followed = key;
    this.ports.watch(directories);
  }

  /**
   * Open `path` the way the key asks (`openOutside`): in the Editor window
   * last used, or a new window right of or below it; with none, a new
   * window right of the tree's. That window has the keys after, unless
   * `focus` is false.
   */
  private openFile(path: string, way: TreeOpenWay, focus = true): void {
    const beside = ownWindow(this.editor.session, "files");
    this.editor.runStep(
      openOutside(this.editor, {
        file: machineFile(path),
        way,
        ...(beside === undefined ? {} : { beside }),
        focus,
      }),
    );
  }

  private changed(): void {
    if (this.state.cursor !== this.cursorBefore) {
      this.cursorBefore = this.state.cursor;
      this.sightWanted = true;
    }
    this.viewNow = undefined;
    this.listeners.tell();
  }

  private computeView(): TreeView {
    const rows = treeRows(this.state);
    const root = this.state.listings.get(this.state.root);
    const cursor = cursorIndex(this.state, rows);
    return {
      open: this.openNow,
      root: this.state.root,
      rows,
      cursor,
      // Only the cursor's own row: an opened folder above it still being
      // listed is not where it goes.
      sight:
        this.sightWanted &&
        cursor >= 0 &&
        rows[cursor]?.path === this.state.cursor,
      focused: this.focusedNow,
      line: this.searchLine.kind,
      lineNote: this.searchLine.note,
      listing: root === undefined || root.kind === "loading",
      ...(root?.kind === "failed" ? { failed: root.reason } : {}),
      ...(this.files.cut === undefined ? {} : { cut: this.files.cut }),
      ...(this.draggedNow === undefined ? {} : { dragged: this.draggedNow }),
      ...(this.landingNow === undefined ? {} : { landing: this.landingNow }),
    };
  }
}
