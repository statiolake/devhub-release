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
 *   lists them again; `R` lists every one again. They are not followed
 *   while the tree is away, so each showing lists them again.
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
 *   the new path, so they stay the same buffers, still modified or not.
 * - **Copy, cut, paste, duplicate, a drop** are one move or copy
 *   (`transfer`): into the folder of the row (a file row: its folder; below
 *   the rows: the root), under a free name when the folder has the name
 *   (`a copy.txt`, Finder's and VS Code's), never over anything. Copy and
 *   cut keep the row in the tree's own clipboard (a cut row is drawn
 *   dragged) until pasted; a cut pasted is moved, once. A drop behaves as
 *   Finder and VS Code's Explorer do, never as an open
 *   (statiolake/project-items#324): a row dragged onto a folder is moved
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

import type {
  ContextMenuItemWire,
  ContextMenuRequestWire,
  EditorDirectoryChangeWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorTreeDoneWire,
  EditorTreeOpWire,
  QuickPickRequestWire,
} from "../../../ipc/contract";
import {
  fileTreeEntryHolds,
  type FileTreeCommandsWire,
} from "../../../ipc/extensionManifest";
import {
  FILE_TREE_COMMANDS,
  transferPlan,
  type FileTreeCommandId,
  type TransferWay,
} from "../../../model/fileTreeCommands";
import { lookupPlace, placeBindings, type PlaceBinding } from "../personKeymap";
import { pageCommandId, pageCommandName } from "../../../model/pagePlaces";
import type { Key } from "../../core/types";
import type { CmdlineEnv } from "../../core/cmdline";
import type { BoundCommands, SharedServices } from "../../core/execute";
import { patternMatchCase } from "../../core/search";
import type { LineContext } from "../CommandLine";
import type { LineNote } from "../controller";
import { searchNote } from "../lineSearch";
import {
  normalisePath,
  ok,
  type Session,
  type Step,
} from "../../session/model";
import { openOutside, type OutsideOpener } from "../openOutside";
import { closeWindow, goToWindow } from "../../session/windows";
import { filesWindow } from "../../session/fileTree";
import { bufferOf, windowOf } from "../../session/model";
import { editorWindowOf } from "../../session/open";
import {
  baseName,
  cursorIndex,
  dropFolder,
  findRow,
  initialTree,
  isWithin,
  movedBuffers,
  parentOf,
  renamed,
  reveal,
  rootAt,
  rowSearchCount,
  setRoot,
  shownDirectories,
  treeKey,
  treeRows,
  withListing,
  type TreeEffect,
  type TreeOpenWay,
  type TreeRow,
  type TreeSearch,
  type TreeState,
  type TreeStep,
} from "./model";
import { errorNotice, type EditorNotice } from "../notices";
import { droppedElsewhere } from "../../../model/droppedPaths";
import {
  DropRefusal,
  type DropLanding,
  type DropSource,
} from "../../../shell/pageDrops/registry";
import type { EditorFileTreeViewWire } from "../../../ipc/contract";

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
  showMenu(request: ContextMenuRequestWire): Promise<string | undefined>;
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
  apply(step: Step): void;
  /** Give the keys to the current window. */
  focus(): void;
  /** Whether the page has the keys (the tree's window is current: it has them then). */
  hasKeys(): boolean;
  /** Hear the session change. */
  subscribe(listener: () => void): () => void;
  /** An error: DevHub's notice (`notices.ts`). */
  report(notice: EditorNotice): void;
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
  readonly rows: readonly TreeRow[];
  /** The cursor's row, or -1 with none. */
  readonly cursor: number;
  /** Whether the tree has the keys. */
  readonly focused: boolean;
  /** The search line is open (`/` `?`). */
  readonly line: "/" | "?" | undefined;
  /** What the line typed so far finds, at its end (`3/17`). */
  readonly lineNote: LineNote | undefined;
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
  /** The search line open: its kind, and the row the cursor was on (`<Esc>` goes back to it). */
  private lineNow:
    | { readonly kind: "/" | "?"; readonly from: string | undefined }
    | undefined;
  private lineNoteNow: LineNote | undefined;
  private viewNow: TreeView | undefined;
  private readonly listeners = new Set<() => void>();
  private followed = "";
  /** The rows' scrolling element (`FileTree.tsx`): its height is the page `<C-d>` halves. */
  rowsElement: HTMLElement | null = null;
  /** A question is out in the quick pick: keys wait for its answer. */
  private asking = false;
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
  /** What copy or cut kept for a paste: the tree's own clipboard. */
  private clipboard:
    | { readonly paths: readonly string[]; readonly way: TransferWay }
    | undefined;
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
    this.scrollTopNow = restored?.scrollTop ?? 0;
    // The cursor given back has not moved: the scroll kept is where it goes.
    this.cursorBefore = this.state.cursor;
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
    const shown = open && !this.openNow;
    this.openNow = open;
    this.focusedNow = focused;
    if (shown) {
      this.ensureListed();
      this.revealOpenFile();
    }
    if (!open) this.lineNow = undefined;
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

  /**
   * A key while the tree has the keys: the `files` table's first (a file
   * operation, `files:<id>`), then the tree's own list keys (`treeKey`);
   * keys that only began a binding and went nowhere are the list's, in
   * order (`g` then `g` is `gg`).
   */
  handleKey(key: Key): void {
    if (this.asking) return;
    const typed = [...this.typed, key];
    const found = lookupPlace("files", typed);
    if (found === "prefix") {
      this.typed = typed;
      return;
    }
    this.typed = [];
    if (found !== undefined) {
      const id = pageCommandId("files", found.command);
      if (id !== undefined) void this.command(id);
      return;
    }
    for (const one of typed) this.listKey(one);
  }

  private listKey(key: Key): void {
    const step = treeKey(this.state, key, this.halfPage());
    this.state = step.state;
    this.changed();
    for (const effect of step.effects) this.carry(effect);
  }

  /** Half the rows the view shows (at least one). */
  private halfPage(): number {
    const element = this.rowsElement;
    const row = element?.querySelector<HTMLElement>("[data-index]");
    if (!element || !row || row.offsetHeight === 0) return 1;
    return Math.max(1, Math.floor(element.clientHeight / row.offsetHeight / 2));
  }

  // ---- the search line ---------------------------------------------------------

  /** `pattern` read as the Editor reads a search: its case and wrap options. */
  private searchOf(pattern: string, backwards: boolean): TreeSearch {
    const { options } = this.editor.lineServices();
    return {
      pattern,
      backwards,
      matchCase: patternMatchCase(
        pattern,
        options.getGlobal("editor.ignore_case") === true,
        options.getGlobal("editor.smart_case") === true,
      ),
      wrap: options.getGlobal("editor.wrap_scan") === true,
    };
  }

  /** The cursor on the row `text` finds from where the line was opened, or back there. */
  private seek(text: string): TreeSearch | undefined {
    const line = this.lineNow;
    if (line === undefined) return undefined;
    // `//` (or `??`): the last search's pattern again, as the Editor's.
    const pattern = text === "" ? (this.state.search?.pattern ?? "") : text;
    const search = this.searchOf(pattern, line.kind === "?");
    const at = { ...this.state, cursor: line.from };
    const rows = treeRows(at);
    const from = cursorIndex(at, rows);
    const found = findRow(rows, search, from, search.backwards, true);
    this.state = {
      ...this.state,
      cursor: found === undefined ? line.from : rows[found]?.path,
    };
    this.lineNoteNow =
      text === ""
        ? undefined
        : searchNote(rowSearchCount(rows, search, found ?? -1));
    return search;
  }

  /**
   * What the one command line (`CommandLine.tsx`) is opened with here: the
   * tree is what it runs in. As it is typed the cursor goes to the row it
   * finds (`seek`); `<CR>` stays there and keeps the search for `n` `N`,
   * `<Esc>` goes back to the row it was opened on. The keys come back to
   * the tree either way.
   */
  lineContext(kind: "/" | "?"): LineContext {
    const closed = () => {
      this.lineNow = undefined;
      this.lineNoteNow = undefined;
    };
    return {
      target: {
        handleLine: (text) => {
          const search = this.seek(text);
          closed();
          if (search !== undefined && search.pattern !== "")
            this.state = { ...this.state, search };
          this.changed();
        },
        cancelLine: () => {
          const from = this.lineNow?.from;
          closed();
          this.state = { ...this.state, cursor: from };
          this.changed();
        },
        lineOpen: () => this.lineNow !== undefined,
        // The tree gives no line its keys back: the keys going anywhere close it.
        keepsLineAt: () => false,
        // The tree's keys are the line's while it is open: none comes here.
        lineOpened: () => () => undefined,
        lineEdited: () => undefined,
        previewSearch: (_kind, text) => {
          this.seek(text);
          this.changed();
        },
        focus: () => {
          this.focus();
        },
      },
      entries: () => Promise.resolve([]),
      editorCommands: [],
      history: this.editor.cmdlineEnv().history(kind),
      cancel: () => undefined,
      commands: this.editor.lineCommands,
      shared: this.editor.lineServices(),
    };
  }

  /** What the status bar says of the search: none while its line is open (the line says it). */
  searchCount(): TreeSearchCount | undefined {
    const search = this.state.search;
    if (!this.openNow || this.lineNow !== undefined || search === undefined)
      return undefined;
    const rows = treeRows(this.state);
    const count = rowSearchCount(rows, search, cursorIndex(this.state, rows));
    return count?.kind === "count"
      ? { pattern: search.pattern, index: count.index, total: count.total }
      : undefined;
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
    else this.openFile(path, "edit", false);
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

  /** Whether `path` is a folder: the root, or a folder row. */
  private isFolder(path: string | undefined): boolean {
    if (path === undefined || path === this.state.root) return true;
    return (
      treeRows(this.state).find((row) => row.path === path)?.directory === true
    );
  }

  /** Whether `id` can act on `path` (undefined: the root, below the rows). */
  private applies(id: FileTreeCommandId, path: string | undefined): boolean {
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
        return path !== undefined && path !== this.state.root;
      case "setRoot":
        return path !== undefined;
    }
  }

  /**
   * A file tree command from a command line opened over the tree
   * (`files:<id>`): on the cursor's row, as its key runs it. Why it does
   * not run now, or nothing.
   */
  lineCommand(id: FileTreeCommandId): string | undefined {
    if (this.editor.waitsForKey()) return "コマンドの応答を待っています";
    if (!this.applies(id, this.cursorPath()))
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
  async command(
    id: FileTreeCommandId,
    path: string | undefined = this.cursorPath(),
  ): Promise<void> {
    if (this.editor.waitsForKey() || !this.applies(id, path)) return;
    const root = this.state.root;
    const at = path ?? root;
    switch (id) {
      case "newFile":
      case "newFolder":
        await this.create(dropFolder(this.state, path), id === "newFolder");
        return;
      case "cut":
      case "copy":
        this.clipboard = { paths: [at], way: id === "cut" ? "move" : "copy" };
        this.changed();
        return;
      case "paste": {
        const kept = this.clipboard;
        if (kept === undefined) return;
        const done = await this.transfer(
          kept.paths,
          dropFolder(this.state, path),
          kept.way,
        );
        // A cut goes once: what was moved is no longer where it was cut.
        if (kept.way === "move" && done) {
          this.clipboard = undefined;
          this.changed();
        }
        return;
      }
      case "duplicate":
        await this.transfer([at], parentOf(at), "copy");
        return;
      case "rename":
        await this.rename(at);
        return;
      case "trash":
        await this.trash(at);
        return;
      case "copyPath":
      case "copyRelativePath":
        await this.ports.writeClipboard(
          id === "copyPath"
            ? at
            : at === root
              ? "."
              : at.slice(root === "/" ? 1 : root.length + 1),
        );
        return;
      case "revealInFinder": {
        const done = await this.ports.reveal(at);
        this.failed("Finder で表示できませんでした。", done);
        return;
      }
      case "setRoot":
        this.show(rootAt(this.state, at));
        return;
      case "openInTerminal":
        try {
          await this.ports.runPane([
            "tab",
            "new",
            "--cwd",
            this.isFolder(path) ? at : parentOf(at),
            "--focus",
          ]);
        } catch (error: unknown) {
          this.editor.report({
            summary: "ターミナルを開けませんでした。",
            technical: String(error),
          });
        }
        return;
    }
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
    if (this.editor.waitsForKey() || this.asking) return;
    if (path !== undefined) {
      this.state = { ...this.state, cursor: path };
      this.changed();
    }
    this.focus();
    const folder = this.isFolder(path);
    let offered: readonly FileTreeCommandsWire[] = [];
    try {
      offered = await this.ports.entries();
    } catch (error: unknown) {
      this.editor.report({
        summary: "拡張のファイルツリーの項目を読めませんでした。",
        technical: String(error),
      });
    }
    const extensions = offered.flatMap((one) =>
      one.entries
        .filter((entry) => fileTreeEntryHolds(entry, folder))
        .map((entry) => ({
          id: `ext\u0000${one.repository}\u0000${entry.id}`,
          label: entry.title,
        })),
    );
    const groups: readonly (readonly FileTreeCommandId[])[] = [
      ["newFile", "newFolder"],
      ["cut", "copy", "paste", "duplicate"],
      ["rename", "trash"],
      ["copyPath", "copyRelativePath"],
      ["setRoot", "revealInFinder", "openInTerminal"],
    ];
    const bindings = placeBindings("files");
    const items: ContextMenuItemWire[] = groups.flatMap((group, g) =>
      group.map((id, i): ContextMenuItemWire => {
        const command = FILE_TREE_COMMANDS.find((one) => one.id === id);
        const accelerator = acceleratorOf(bindings, id);
        return {
          id,
          label: command?.title ?? id,
          ...(g > 0 && i === 0 ? { separatorBefore: true as const } : {}),
          ...(this.applies(id, path) ? {} : { enabled: false as const }),
          ...(accelerator === undefined ? {} : { accelerator }),
        };
      }),
    );
    extensions.forEach((item, i) => {
      items.push(i === 0 ? { ...item, separatorBefore: true } : item);
    });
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
          technical: String(error),
        });
      }
      return;
    }
    const id = pageCommandId("files", pageCommandName("files", chosen));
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
      await this.transfer(paths, folder, copy ? "copy" : "move");
      return;
    }
    if (this.ports.remote !== undefined)
      throw new DropRefusal(
        droppedElsewhere(this.ports.remote),
        paths.join("\n"),
      );
    await this.transfer(paths, folder, "copy", true);
  }

  /**
   * `paths` moved or copied into `folder` by main (`transfer`), each under a
   * free name; the moved buffers follow, the folders are listed again and
   * the last one landed is revealed. Whether anything went.
   */
  private async transfer(
    paths: readonly string[],
    folder: string,
    way: TransferWay,
    outside = false,
  ): Promise<boolean> {
    const result = await this.run({
      kind: "transfer",
      root: this.state.root,
      way,
      paths,
      folder,
      ...(outside ? { outside: true as const } : {}),
    });
    let last: string | undefined;
    for (const { from, path } of result.done) {
      if (way === "move" && from !== undefined) {
        this.moveBuffers(from, path);
        this.state = renamed(this.state, from, path);
        const left = parentOf(from);
        if (this.state.listings.has(left)) this.list(left);
      }
      last = path;
    }
    if (last !== undefined) {
      if (this.state.listings.has(folder)) this.list(folder);
      this.show(reveal(this.state, last));
    }
    this.said(
      `${way === "move" ? "移動" : "コピー"}できなかったものがあります`,
      result,
    );
    return result.done.length > 0;
  }

  /** An operation sent to main; a refusal of the whole (a wire it did not take) as a failure of each path. */
  private async run(op: EditorTreeOpWire): Promise<EditorTreeDoneWire> {
    try {
      return await this.ports.op(op);
    } catch (error: unknown) {
      const paths =
        op.kind === "create"
          ? [op.path]
          : op.kind === "rename"
            ? [op.from]
            : op.paths;
      return {
        done: [],
        failed: paths.map((path) => ({ path, reason: String(error) })),
      };
    }
  }

  /** What an operation could not do, said: each path with why. */
  private said(summary: string, result: EditorTreeDoneWire): void {
    if (result.failed.length === 0) return;
    this.editor.report({
      summary,
      detail: result.failed
        .map((one) => `${baseName(one.path)}: ${one.reason}`)
        .join("\n"),
    });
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
        this.lineNow = {
          kind: effect.backwards ? "?" : "/",
          from: this.state.cursor,
        };
        this.lineNoteNow = undefined;
        this.changed();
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
    this.changed();
  }

  /**
   * Shown: the root listed the first time, and every shown directory
   * listed again after (nothing followed them while the tree was away).
   * What was listed stays shown until its new listing comes.
   */
  private ensureListed(): void {
    if (!this.state.listings.has(this.state.root))
      this.state = withListing(this.state, this.state.root, {
        kind: "loading",
      });
    for (const directory of shownDirectories(this.state)) this.list(directory);
    this.followDirectories();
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
    if (entry.kind !== "file" || entry.on !== undefined) return;
    if (entry.path === undefined) return;
    const step = reveal(this.state, entry.path);
    if (step.state === this.state) return;
    this.sightWanted = true;
    this.show(step);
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
    // A folder open under it that has no listing yet (a tree given back to
    // a page made again, `kept`) is listed now that it is shown.
    for (const shown of shownDirectories(this.state)) {
      if (this.state.listings.has(shown)) continue;
      this.state = withListing(this.state, shown, { kind: "loading" });
      this.list(shown);
    }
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
   * Open `path` the way the key asks (`openOutside`): in the Editor window
   * last used, or a new window right of or below it; with none, a new
   * window right of the tree's. That window has the keys after, unless
   * `focus` is false.
   */
  private openFile(path: string, way: TreeOpenWay, focus = true): void {
    const beside = filesWindow(this.editor.session);
    const step = openOutside(this.editor, {
      path,
      way,
      ...(beside === undefined ? {} : { beside }),
      focus,
    });
    if (step.error !== undefined) {
      this.editor.report(errorNotice(step.error));
      return;
    }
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

  private async create(directory: string, folder: boolean): Promise<void> {
    const where =
      directory === this.state.root ? "" : `${this.shown(directory)}/`;
    const what = folder ? "新しいフォルダ" : "新しいファイル";
    // A name that cannot be taken is said by the dialog that asked, with
    // what was typed still in its field: asked again, not a notice.
    const answer = await this.askName(
      where === "" ? what : `${where} に${what}`,
      "",
      (typed) => {
        const at = normalisePath(directory, typed);
        return !isWithin(at, directory) || at === directory
          ? `${typed} は ${baseName(directory)} の外になります。この中の名前を入力してください。`
          : undefined;
      },
    );
    if (answer === undefined) return;
    const path = normalisePath(directory, answer);
    const result = await this.run({
      kind: "create",
      root: this.state.root,
      path,
      directory: folder || answer.endsWith("/"),
    });
    this.said("作成できませんでした。", result);
    if (result.done.length === 0) return;
    this.relistUpTo(directory, path);
    this.show(reveal(this.state, path));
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
    const result = await this.run({
      kind: "rename",
      root: this.state.root,
      from: path,
      to,
    });
    this.said("名前を変更できませんでした。", result);
    if (result.done.length === 0) return;
    this.moveBuffers(path, to);
    this.state = renamed(this.state, path, to);
    this.list(parent);
    this.relistUpTo(this.state.root, to);
    this.show(reveal(this.state, to));
  }

  private async trash(path: string): Promise<void> {
    const answer = await this.ask({
      title: `${this.shown(path)} をゴミ箱に入れますか？`,
      question: "",
      rows: [
        {
          label: "ゴミ箱に入れる",
          english: "Move to Trash",
          detail: this.isFolder(path)
            ? "フォルダとその中身をゴミ箱に入れます。ゴミ箱から戻せます。"
            : "ファイルをゴミ箱に入れます。ゴミ箱から戻せます。",
        },
        { label: "キャンセル", english: "Cancel", detail: "何もしません。" },
      ],
    });
    if (answer !== 0) return;
    if (this.clipboard?.paths.includes(path) === true)
      this.clipboard = undefined;
    const result = await this.run({
      kind: "trash",
      root: this.state.root,
      paths: [path],
    });
    this.said("ゴミ箱に入れられませんでした。", result);
    if (result.done.length > 0) this.list(parentOf(path));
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
    if (this.state.cursor !== this.cursorBefore) {
      this.cursorBefore = this.state.cursor;
      this.sightWanted = true;
    }
    this.viewNow = undefined;
    for (const listener of [...this.listeners]) listener();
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
      line: this.lineNow?.kind,
      lineNote: this.lineNoteNow,
      ...(root?.kind === "failed" ? { failed: root.reason } : {}),
      ...(this.clipboard?.way === "move"
        ? { cut: this.clipboard.paths[0] }
        : {}),
      ...(this.draggedNow === undefined ? {} : { dragged: this.draggedNow }),
      ...(this.landingNow === undefined ? {} : { landing: this.landingNow }),
    };
  }
}

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  BS: "Backspace",
  Del: "Delete",
  CR: "Return",
  Tab: "Tab",
  Esc: "Escape",
  Space: "Space",
  Up: "Up",
  Down: "Down",
  Left: "Left",
  Right: "Right",
};

/**
 * The menu's key column for `id`: the first single key bound to it in the
 * table now (a chord first, as the Mac's menus show), as an Electron
 * accelerator; none when only a sequence (`gy`) runs it.
 */
function acceleratorOf(
  table: readonly PlaceBinding[],
  id: FileTreeCommandId,
): string | undefined {
  const keys = table
    .filter(
      (one) =>
        one.command === pageCommandName("files", id) && one.keys.length === 1,
    )
    .map((one) => one.keys[0]!)
    .sort((a, b) => Number(b.startsWith("<")) - Number(a.startsWith("<")));
  for (const key of keys) {
    const named = /^<((?:[DMCS]-)*)(.+)>$/u.exec(key);
    const mods = named?.[1] ?? "";
    const base = named === null ? key : named[2]!;
    const name =
      ACCELERATOR_KEYS[base] ??
      (/^F\d{1,2}$/u.test(base)
        ? base
        : [...base].length === 1
          ? base.toUpperCase()
          : undefined);
    if (name === undefined) continue;
    const parts = [
      ...(mods.includes("C-") ? ["Ctrl"] : []),
      ...(mods.includes("M-") ? ["Alt"] : []),
      ...(mods.includes("S-") || (named === null && base !== base.toLowerCase())
        ? ["Shift"]
        : []),
      ...(mods.includes("D-") ? ["Cmd"] : []),
      name,
    ];
    return parts.join("+");
  }
  return undefined;
}
