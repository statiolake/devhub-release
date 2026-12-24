/**
 * The file tree's search line: the one command line (`CommandLine.tsx`)
 * opened with `/` or `?` over the tree, where the cursor goes as it is
 * typed, and what it found.
 */

import { matchCaseFor } from "../../core/search";
import type { OptionRef, OptionValue } from "../../core/context";
import { wrapscan } from "../../core/options/search";
import type { SearchCount } from "../../core/search";
import type { LineContext, LineNote } from "../CommandLine";
import { matchNote } from "../lineSearch";
import {
  cursorIndex,
  findRow,
  rowSearchCount,
  treeRows,
  type TreeSearch,
  type TreeState,
} from "./model";
import type { TreeEditor } from "./tree";

/** What the search line needs of the tree (`FileTree`). */
interface LineOfTree {
  state: TreeState;
  readonly editor: TreeEditor;
  /** The tree has the keys. */
  focus(): void;
  changed(): void;
}

export class TreeSearchLine {
  /** The search line open: its kind, and the row the cursor was on (`<Esc>` goes back to it). */
  private lineNow:
    | { readonly kind: "/" | "?"; readonly from: string | undefined }
    | undefined;
  private lineNoteNow: LineNote | undefined;

  constructor(private readonly tree: LineOfTree) {}

  /** The line open now, if one is. */
  get kind(): "/" | "?" | undefined {
    return this.lineNow?.kind;
  }

  /** What the line typed so far finds. */
  get note(): LineNote | undefined {
    return this.lineNoteNow;
  }

  /** The tree's window went: no line is open in it. */
  dropped(): void {
    this.lineNow = undefined;
  }

  /** `/` or `?` was pressed: the line opens from the cursor's row. */
  open(backwards: boolean): void {
    this.lineNow = {
      kind: backwards ? "?" : "/",
      from: this.tree.state.cursor,
    };
    this.lineNoteNow = undefined;
    this.tree.changed();
  }

  /** `pattern` read as the Editor reads a search: its case and wrap options. */
  private searchOf(pattern: string, backwards: boolean): TreeSearch {
    const { options } = this.tree.editor.lineServices();
    const option = <V extends OptionValue>(ref: OptionRef<V>) =>
      options.getGlobal(ref.key) as V;
    return {
      pattern,
      backwards,
      matchCase: matchCaseFor({ option }, { pattern }),
      wrap: option(wrapscan),
    };
  }

  /** The cursor on the row `text` finds from where the line was opened, or back there. */
  private seek(text: string): TreeSearch | undefined {
    const line = this.lineNow;
    if (line === undefined) return undefined;
    // `//` (or `??`): the last search's pattern again, as the Editor's.
    const pattern =
      text === "" ? (this.tree.state.search?.pattern ?? "") : text;
    const search = this.searchOf(pattern, line.kind === "?");
    const at = { ...this.tree.state, cursor: line.from };
    const rows = treeRows(at);
    const from = cursorIndex(at, rows);
    const found = findRow(rows, search, from, search.backwards, true);
    this.tree.state = {
      ...this.tree.state,
      cursor: found === undefined ? line.from : rows[found]?.path,
    };
    this.lineNoteNow =
      text === ""
        ? undefined
        : matchNote(rowSearchCount(rows, search, found ?? -1));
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
            this.tree.state = { ...this.tree.state, search };
          this.tree.changed();
        },
        cancelLine: () => {
          const from = this.lineNow?.from;
          closed();
          this.tree.state = { ...this.tree.state, cursor: from };
          this.tree.changed();
        },
        lineOpen: () => this.lineNow !== undefined,
        // The tree gives no line its keys back: the keys going anywhere close it.
        keepsLineAt: () => false,
        // The tree's keys are the line's while it is open: none comes here.
        lineOpened: () => () => undefined,
        lineEdited: () => undefined,
        previewSearch: (_kind, text) => {
          this.seek(text);
          this.tree.changed();
        },
        focus: () => {
          this.tree.focus();
        },
      },
      entries: () => Promise.resolve([]),
      editorCommands: [],
      history: this.tree.editor.cmdlineEnv().history(kind),
      cancel: () => undefined,
      commands: this.tree.editor.lineCommands,
      shared: this.tree.editor.lineServices(),
    };
  }

  /** What the status bar says of the search: none while its line is open (the line says it). */
  searchCount(): SearchCount | undefined {
    const search = this.tree.state.search;
    if (this.lineNow !== undefined || search === undefined) return undefined;
    const rows = treeRows(this.tree.state);
    const count = rowSearchCount(
      rows,
      search,
      cursorIndex(this.tree.state, rows),
    );
    return count?.kind === "count"
      ? { pattern: search.pattern, index: count.index, total: count.total }
      : undefined;
  }
}
