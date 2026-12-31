/**
 * The Editor page's file tree (`docs/editor.md` "The file tree").
 * - **Listing** is lazy, on the Workspace's machine: a directory each time it
 *   comes to be shown, its last listing staying until the new one is there. The
 *   shown directories that have answered are followed (main's watcher), and a
 *   change lists them again.
 * - **What it shows, kept** is this object's (`TreeState` and the scroll),
 *   which outlives the tree's window and, by `kept`, the page.
 * - **A rename or a move** moves the buffers of what it moved to the new path,
 *   so they stay the same buffers, still modified or not. A path an unsaved
 *   buffer has takes nothing (`TreeEditor.unsavedAt`): a file has one buffer.
 */

import type { ExtensionKey } from "../../../model/extensionKey";
import { FILES_NAME } from "../../../model/editorSession";
import { INDEXED_ROW, rowsInSight } from "../../../shell/scrollRoom";
import type { EditorController, EditorPagePorts } from "../controller";
import type { Point } from "../../../model/geometry";
import type { SearchKind } from "../../core/cmdline";
import type { SearchCount } from "../../core/search";
import { ownWindow } from "../../session/ownBuffers";
import { tidyPath } from "../../../model/pathNames";
import { machineFile } from "../../../model/workspaceFile";
import { halfPage } from "../../../model/halfPage";
import { Listeners } from "../../../model/listeners";
import type {
  EditorDirectoryChangeWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorTreeDoneWire,
  EditorTreeOpWire,
} from "../../../ipc/editorFiles";
import type { FileTreeCommandsWire } from "../../../ipc/extensionCommands";
import {
  transferPlan,
  type FileTreeCommandId,
} from "../../../model/fileTreeCommands";
import { lookupPlace } from "../personKeymap";
import { boundPageCommandId } from "../../../model/pagePlaces";
import type { Key } from "../../core/types";
import type { LineContext, LineNote } from "../CommandLine";
import { machinePath, type SessionStep, bufferIn } from "../../session/model";
import { openOutside, type OutsideOpener } from "../openOutside";
import { closeWindow, goToWindow } from "../../session/windows";
import { type OpenWay, editorWindowOf } from "../../session/open";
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
  type FileTreeRow,
  type TreeState,
  type TreeStep,
  rowAt,
} from "./model";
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

export const TREE_ELEMENT_CLASS = "devhub-editor-tree";

export function overTree(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(`.${TREE_ELEMENT_CLASS}`) !== null
  );
}

/** Undefined below the rows. */
export function treeRowAt(target: Element): string | undefined {
  if (!overTree(target)) return undefined;
  return (
    target.closest<HTMLElement>("[data-path]")?.getAttribute("data-path") ??
    undefined
  );
}

export interface TreePorts
  extends Pick<EditorPagePorts, "writeClipboard" | "showMenu" | "ask"> {
  readonly list: EditorPagePorts["listDirectory"];
  op(op: EditorTreeOpWire): Promise<EditorTreeDoneWire>;
  /** Refused for a Workspace elsewhere. */
  reveal(path: string): Promise<EditorPathDoneWire>;
  runPane(words: readonly string[]): Promise<void>;
  entries(): Promise<readonly FileTreeCommandsWire[]>;
  runEntry(
    repository: ExtensionKey,
    id: string,
    root: string,
    paths: readonly string[],
  ): Promise<void>;
  watch(directories: readonly string[]): void;
  /**
   * The Workspace's machine when it is not this one: the OS's files cannot be
   * copied there.
   */
  readonly remote: string | undefined;
}

export interface TreeEditor
  extends OutsideOpener,
    Pick<
      EditorController,
      | "moved"
      | "unsavedAt"
      | "focus"
      | "hasKeys"
      | "subscribe"
      | "report"
      | "waitsForKey"
      | "lineServices"
      | "lineCommands"
      | "cmdlineEnv"
    > {
  apply(step: SessionStep): void;
  /** Its error is said. */
  runStep(step: SessionStep): void;
}

export interface TreeView {
  readonly open: boolean;
  readonly root: string;
  readonly rows: readonly FileTreeRow[];
  /** -1 with none. */
  readonly cursor: number;
  readonly focused: boolean;
  readonly line: SearchKind | undefined;
  readonly lineNote: LineNote | undefined;
  /** No rows is not an empty folder then. */
  readonly listing: boolean;
  readonly failed?: string;
  readonly cut?: string;
  readonly dragged?: string;
  readonly landing?: string;
  /**
   * The cursor moved and its row is shown: bring it into sight now, and tell
   * `FileTree.sighted`.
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
  /**
   * The directories shown, each with whether it has answered since it came to
   * be.
   */
  private readonly answered = new Map<string, boolean>();
  /** Its height is the page `<C-d>` halves. */
  rowsElement: HTMLElement | null = null;
  private scrollTopNow = 0;
  /**
   * The cursor moved and its row, still being listed perhaps, has not been
   * brought into sight yet.
   */
  private sightWanted = false;
  /** The cursor when the tree last changed. */
  private cursorBefore: string | undefined;
  /** Keys typed toward a binding of the `files` table, a prefix so far. */
  private typed: readonly Key[] = [];
  private readonly files: TreeFiles;
  private readonly searchLine: TreeSearchLine;
  private draggedNow: string | undefined;
  private landingNow: string | undefined;

  constructor(
    root: string,
    private readonly ports: TreePorts,
    private readonly editor: TreeEditor,
    /** As the page this one replaces left it. */
    restored?: EditorFileTreeViewWire,
  ) {
    this.state =
      restored === undefined
        ? initialTree(tidyPath(root))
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

  /** What its parts work on: the tree as it is at each moment. */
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

  /** Its window came, went, or became current or not. */
  private follow(): void {
    const s = this.editor.session;
    const windowId = ownWindow(s, "files");
    const open = windowId !== undefined;
    const focused = open && s.current === windowId && this.editor.hasKeys();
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

  get open(): boolean {
    return this.openNow;
  }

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

  changeRoot(directory: string): void {
    const root = tidyPath(directory);
    if (this.openNow) this.show(setRoot(this.state, root, undefined));
    else {
      this.state = { ...this.state, root, cursor: undefined };
      this.changed();
    }
  }

  /**
   * What the page made again is given (`editorFlushed`). The listings are not
   * carried: they are read again as each folder is shown.
   */
  kept(): EditorFileTreeViewWire {
    return {
      root: this.state.root,
      expanded: [...this.state.expanded],
      ...(this.state.cursor === undefined ? {} : { cursor: this.state.cursor }),
      scrollTop: this.scrollTopNow,
    };
  }

  get scrollTop(): number {
    return this.scrollTopNow;
  }

  scrolled(top: number): void {
    this.scrollTopNow = top;
  }

  sighted(top: number): void {
    this.scrollTopNow = top;
    if (!this.sightWanted) return;
    this.sightWanted = false;
    this.changed();
  }

  close(): void {
    const windowId = ownWindow(this.editor.session, "files");
    if (windowId === undefined) return;
    this.editor.apply(closeWindow(this.editor.session, { windowId }));
  }

  focus(): void {
    const s = this.editor.session;
    const windowId = ownWindow(s, "files");
    // From a press on it or its own field: its place has the keyboard already.
    if (windowId !== undefined && s.current !== windowId)
      this.editor.apply(goToWindow(s, windowId, { place: false }));
    this.editor.focus();
  }

  /**
   * The `files` table's keys first, then the list's (`treeKey`): keys that only
   * began a binding and went nowhere are the list's, in order (`g` then `g` is
   * `gg`).
   */
  handleKey(key: Key): void {
    if (this.files.asking) return;
    const typed = [...this.typed, key];
    const found = lookupPlace("files", typed);
    if (found?.kind === "prefix") {
      this.typed = typed;
      return;
    }
    this.typed = [];
    if (found !== undefined) {
      this.state = untyped(this.state);
      const id = boundPageCommandId("files", found.binding.command);
      if (id !== undefined) void this.command(id);
      return;
    }
    for (const one of typed) this.listKey(one);
  }

  private listKey(key: Key): void {
    const rows = rowsInSight(this.rowsElement, INDEXED_ROW);
    this.show(treeKey(this.state, key, halfPage(rows)));
  }

  lineContext(kind: SearchKind): LineContext {
    return this.searchLine.lineContext(kind);
  }

  searchCount(): SearchCount | undefined {
    return this.openNow ? this.searchLine.searchCount() : undefined;
  }

  /** As in VS Code's Explorer: a file opens and the tree keeps the keys. */
  clickRow(path: string): void {
    if (this.editor.waitsForKey()) return;
    this.state = { ...this.state, cursor: path };
    const row = rowAt(this.state, path);
    this.changed();
    this.focus();
    if (row === undefined) return;
    if (row.parent) this.listKey("<CR>");
    else this.openFile(path, "edit", false);
  }

  listAgain(directory: string): void {
    this.show(listAnew(this.state, directory));
    this.focus();
  }

  /** The click before opened the file already; its window has the keys now. */
  openRow(path: string): void {
    if (this.editor.waitsForKey()) return;
    const row = rowAt(this.state, path);
    if (row === undefined || row.parent) return;
    this.openFile(path, "edit");
    this.editor.focus();
  }

  /** Undefined with none: the root. */
  private cursorPath(): string | undefined {
    const rows = treeRows(this.state);
    return rows[cursorIndex(this.state, rows)]?.path;
  }

  /**
   * From a command line opened over the tree: why it does not run now, or
   * nothing.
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

  /** On the cursor's row by default; `path` undefined is the root. */
  command(
    id: FileTreeCommandId,
    path: string | undefined = this.cursorPath(),
  ): Promise<void> {
    return this.files.run(id, path);
  }

  /**
   * At the window's point `at`, on the row at `path` (undefined: below the
   * rows, the root).
   */
  async openMenu(path: string | undefined, at: Point): Promise<void> {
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
        summary: `拡張の${FILES_NAME}の項目を読めませんでした。`,
        technical: failureText(error),
      });
    }
    const items = treeMenuItems(offered, folder, (id) =>
      this.files.applies(id, path),
    );
    const chosen = await this.ports.showMenu({
      items: items.map(({ item }) => item),
      at,
    });
    const act = items.find(({ item }) => item.id === chosen)?.act;
    if (act?.kind === "command") await this.command(act.id, path);
    if (act?.kind === "entry")
      try {
        await this.ports.runEntry(act.repository, act.entry, this.state.root, [
          path ?? this.state.root,
        ]);
      } catch (error: unknown) {
        this.editor.report({
          summary: "拡張の項目を実行できませんでした。",
          technical: failureText(error),
        });
      }
  }

  /** Undefined when the row dragged (`dragged`) cannot go there. */
  dropFolder(path: string | undefined, dragged?: string): string | undefined {
    const folder = dropFolder(this.state, path);
    if (
      dragged !== undefined &&
      transferPlan(dragged, folder, "copy").kind === "refused"
    )
      return undefined;
    return folder;
  }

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
   * `row` undefined is below the rows. Undefined where nothing takes the drag
   * (a row over itself).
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
    return { kind: "lands", effect: source === "os" || copy ? "copy" : "move" };
  }

  dragLeft(): void {
    if (this.landingNow === undefined) return;
    this.landingNow = undefined;
    this.changed();
  }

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

  listingChanged(change: EditorDirectoryChangeWire): void {
    if (!this.state.listings.has(change.directory)) return;
    this.take(change.directory, change.listing);
  }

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
        const row = element?.querySelector<HTMLElement>(INDEXED_ROW);
        if (element && row) element.scrollTop += effect.rows * row.offsetHeight;
        break;
      }
      case "close":
        this.close();
        break;
    }
  }

  private show(step: TreeStep): void {
    this.state = step.state;
    for (const effect of step.effects) this.carry(effect);
    this.followDirectories();
    this.changed();
  }

  private revealOpenFile(): void {
    const s = this.editor.session;
    const windowId = editorWindowOf(s, this.editor.textWindow());
    if (windowId === undefined) return;
    const entry = bufferIn(s, windowId);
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
   * One that comes to be shown (its folder opened, the tree back) is listed,
   * again if it was before, since nothing followed it meanwhile. Only once it
   * has answered is main told to follow it: on this machine that asks the disk
   * on main's own thread.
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

  private openFile(path: string, way: OpenWay, focus = true): void {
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
      // Only the cursor's own row: an opened folder above it still being listed
      // is not where it goes.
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
