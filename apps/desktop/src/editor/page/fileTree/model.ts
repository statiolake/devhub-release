/**
 * The file tree's state and keys: pure, so the
 * page's tree (`tree.ts`) only carries out what a key asks for.
 *
 * - **What is shown**: the root's entries, and under every expanded
 *   directory its own, listed lazily (a directory is listed when it is
 *   first expanded; until then it shows nothing under it). Directories
 *   first, then files, each by name as a person reads it (numbers by
 *   value, case aside), every dot file shown (nvim-tree's `git.ignore =
 *   false`, no filters).
 * - **The cursor** is a path, not an index: a listing that changes under it
 *   keeps it on the same entry. When that entry is no longer shown, the
 *   cursor is on the row where it was.
 * - **The search** (`/` `?`) is the Editor's: the one command line, the
 *   pattern a regular expression matched against each row's name with the
 *   Editor's case options, the cursor going to the row it finds as it is
 *   typed; `<CR>` stays there, `<Esc>` goes back (`tree.ts`). `n` `N` go to
 *   the next and previous row it finds, round the ends; `<Esc>` puts the
 *   search away. Nothing is hidden: every row stays where it is.
 * - **Keys** are nvim-tree's as a common Neovim setup has them: `j k` move,
 *   `l` (a closed folder opens, an open one is gone into, a file opens),
 *   `h` (an open folder closes, else the parent is gone to and closed),
 *   `<CR>` / `o` open (in the Editor window last used: it shows that file
 *   then), `<C-v>` in a new window right of it, `<C-x>` below it (a
 *   folder: as `<CR>`), `-` the root up, `q` closes, `R` refresh, `/` `?`
 *   search, `n` `N` again. Making the node the root (`;` `+`, ⌘↩ on the
 *   Mac, Ctrl+Enter elsewhere: `rootAt`) and the file operations (`a` `r`
 *   `d`, ⌘C ⌘V …) are not these list keys: they are the binding table's
 *   `files` place (`model/fileTreeCommands.ts`), looked up first
 *   (`tree.ts`). The keys that move, with their counts, are every list's
 *   (`rowKeys.ts`); on a half page the view scrolls with the cursor. `:` is the window's, as
 *   in any window, and the pane's keys are DevHub's (`<D-q>l` to the pane
 *   right, `<D-q><Left>` narrower): the tree is a window's
 *   (`session/ownBuffers.ts`).
 */

import { beginsRowKey, countOf, countTyped, rowStep } from "../rowKeys";
import type { Key } from "../../core/types";
import { findMatch, regexError } from "../../core/search";

import type { OpenWay } from "../../session/open";
import { isWithin } from "../../../model/pathWithin";
import { joinPath, parentPath } from "../../../model/pathNames";

export interface FileTreeEntry {
  readonly name: string;
  readonly directory: boolean;
}

/** What was typed toward a longer key: a count, and the keys after it. */
interface TypedKeys {
  readonly count: string;
  readonly pending: readonly Key[];
}

const NOTHING_TYPED: TypedKeys = { count: "", pending: [] };

/** A directory as the tree has it: being listed, its entries in order, or why not. */
export type TreeListing =
  | { readonly kind: "loading" }
  | { readonly kind: "entries"; readonly entries: readonly FileTreeEntry[] }
  | { readonly kind: "failed"; readonly reason: string };

export interface TreeState {
  /** The directory whose entries are the top rows. */
  readonly root: string;
  readonly expanded: ReadonlySet<string>;
  readonly listings: ReadonlyMap<string, TreeListing>;
  /** The selected row's path. */
  readonly cursor: string | undefined;
  /** The last search, what `n` `N` look for again; none before one or after `<Esc>`. */
  readonly search: TreeSearch | undefined;
  /** A key waiting for the next (`g`). */
  readonly typed: TypedKeys;
}

/** A search of the rows' names (`/` `?`), as it was typed and read. */
export interface TreeSearch {
  /** A regular expression, as the Editor's search takes it. */
  readonly pattern: string;
  /** `?`: `n` goes up. */
  readonly backwards: boolean;
  /** The Editor's `editor.ignore_case` and `editor.smart_case` read for this pattern. */
  readonly matchCase: boolean;
  /** `editor.wrap_scan`: round the ends. */
  readonly wrap: boolean;
}

export interface FileTreeRow {
  readonly path: string;
  readonly name: string;
  /** 0 for the root's entries. */
  readonly depth: number;
  readonly directory: boolean;
  readonly expanded: boolean;
  /** An expanded directory still being listed, or one that could not be. */
  readonly status?: "loading" | "failed";
  /** Why it could not be listed. */
  readonly reason?: string;
}

/**
 * Where a file chosen in the tree opens, as nvim-tree's `api.node.open`
 * has it: `edit` (`<CR>` `o` `l`, a click) in the Editor window last
 * used, which switches the buffer it shows, as `:e` does; `vsplit`
 * (`<C-v>`) in a new window right of it, `split` (`<C-x>`) below it (Neovim's
 * `splitright` and `splitbelow` set).
 */
export type TreeOpenWay = OpenWay;

/** What a key asks the page to do. */
export type TreeEffect =
  /** List these directories (again). */
  | { readonly type: "list"; readonly directories: readonly string[] }
  /** Open the file `path` the way the key asks (`TreeOpenWay`). */
  | { readonly type: "open"; readonly path: string; readonly way: TreeOpenWay }
  /** Open the search line (`/`, or `?` upwards). */
  | { readonly type: "search"; readonly backwards: boolean }
  /** Scroll the view by this many rows (down when positive), with the cursor. */
  | { readonly type: "scroll"; readonly rows: number }
  | { readonly type: "close" };

export interface TreeStep {
  readonly state: TreeState;
  readonly effects: readonly TreeEffect[];
  /** Nothing to do there (Vim's beep): the key changed nothing. */
  readonly beep?: boolean;
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Directories first, then files, each by name (numbers by value, case aside). */
export function sortEntries(
  entries: readonly FileTreeEntry[],
): FileTreeEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.directory) - Number(a.directory) ||
      collator.compare(a.name, b.name) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

export function initialTree(root: string): TreeState {
  return {
    root,
    expanded: new Set(),
    listings: new Map(),
    cursor: undefined,
    search: undefined,
    typed: NOTHING_TYPED,
  };
}

/**
 * The tree's state with `directory`'s listing (sorted), or being listed.
 * A cursor whose entry the listing no longer has goes to the row that took
 * its place (the next one; the last when it was last).
 */
export function withListing(
  state: TreeState,
  directory: string,
  listing: TreeListing,
): TreeState {
  const listings = new Map(state.listings);
  listings.set(
    directory,
    listing.kind === "entries"
      ? { kind: "entries", entries: sortEntries(listing.entries) }
      : listing,
  );
  const next = { ...state, listings };
  const cursor = state.cursor;
  if (cursor === undefined || listing.kind !== "entries") return next;
  const before = treeRows(state);
  const was = before.findIndex((row) => row.path === cursor);
  if (was < 0) return next;
  const after = treeRows(next);
  if (after.some((row) => row.path === cursor)) return next;
  // The rows before it that are still there, and so where it was.
  const kept = new Set(after.map((row) => row.path));
  const place = before.slice(0, was).filter((row) => kept.has(row.path)).length;
  const taken = after[Math.min(place, after.length - 1)];
  return { ...next, cursor: taken?.path };
}

/** The rows on screen, top to bottom. */
export function treeRows(state: TreeState): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const walk = (directory: string, depth: number) => {
    const listing = state.listings.get(directory);
    if (listing?.kind !== "entries") return;
    for (const entry of listing.entries) {
      const path = joinPath(directory, entry.name);
      const expanded = entry.directory && state.expanded.has(path);
      const own = expanded ? state.listings.get(path) : undefined;
      rows.push({
        path,
        name: entry.name,
        depth,
        directory: entry.directory,
        expanded,
        ...(own === undefined || own.kind === "loading"
          ? expanded
            ? { status: "loading" as const }
            : {}
          : own.kind === "failed"
            ? { status: "failed" as const, reason: own.reason }
            : {}),
      });
      if (expanded) walk(path, depth + 1);
    }
  };
  walk(state.root, 0);
  return rows;
}

/** Where the cursor is among `rows`: its row, else the row where it was, else the first. */
export function cursorIndex(
  state: TreeState,
  rows: readonly FileTreeRow[],
): number {
  if (rows.length === 0) return -1;
  const cursor = state.cursor;
  if (cursor === undefined) return 0;
  const here = rows.findIndex((row) => row.path === cursor);
  if (here >= 0) return here;
  // Gone (collapsed away, deleted): the nearest shown directory it was in…
  for (let up = parentPath(cursor); up !== state.root && up !== "/"; ) {
    const at = rows.findIndex((row) => row.path === up);
    if (at >= 0) return at;
    up = parentPath(up);
  }
  // …else the first row that sorts after it.
  const after = rows.findIndex((row) => row.path > cursor);
  return after >= 0 ? after : rows.length - 1;
}

/** The directories whose entries are shown: what is followed for changes. */
export function shownDirectories(state: TreeState): string[] {
  return [
    state.root,
    ...treeRows(state)
      .filter((row) => row.expanded)
      .map((row) => row.path),
  ];
}

/** The rows' names as the Editor's search reads a buffer: one line each. */
function namesOf(rows: readonly FileTreeRow[]) {
  return {
    getLineCount: () => rows.length,
    getLineContent: (line: number) => rows[line - 1]?.name ?? "",
  };
}

/** Whether a row's name has what `search` looks for. */
const nameMatcher = (search: TreeSearch) =>
  new RegExp(search.pattern, search.matchCase ? "u" : "iu");

/**
 * The row `search` finds from row `from` (`core/search.ts` `findMatch`, the
 * Editor's search, over the names): the next one down, or up when
 * `backwards`. `here`: row `from` itself is found first when it matches (a
 * line typed searches from the row it was opened on, that row included);
 * otherwise the search starts past it (`n`, `N`). `undefined` when no row
 * matches, or the pattern does not compile.
 */
export function findRow(
  rows: readonly FileTreeRow[],
  search: TreeSearch,
  from: number,
  backwards: boolean,
  here: boolean,
): number | undefined {
  if (search.pattern === "" || regexError(search.pattern) !== undefined)
    return undefined;
  if (rows.length === 0) return undefined;
  const start = Math.max(0, Math.min(rows.length - 1, from));
  const name = rows[start]!.name;
  if (here && nameMatcher(search).test(name)) return start;
  const found = findMatch(
    namesOf(rows),
    search.pattern,
    search.matchCase,
    backwards
      ? { lineNumber: start + 1, column: 1 }
      : { lineNumber: start + 1, column: name.length + 1 },
    backwards,
    search.wrap,
  );
  return found === undefined ? undefined : found.match.start.lineNumber - 1;
}

/**
 * How many rows `search` finds and which of them row `at` is, as the
 * Editor's search counts its matches (`3/17`): the last match at or above
 * it, 0 above the first. `invalid`: the pattern does not compile.
 */
export function rowSearchCount(
  rows: readonly FileTreeRow[],
  search: TreeSearch,
  at: number,
):
  | { readonly kind: "count"; readonly index: number; readonly total: number }
  | { readonly kind: "invalid" }
  | undefined {
  if (search.pattern === "") return undefined;
  if (regexError(search.pattern) !== undefined) return { kind: "invalid" };
  const regex = nameMatcher(search);
  let total = 0;
  let index = 0;
  rows.forEach((row, i) => {
    if (!regex.test(row.name)) return;
    total += 1;
    if (i <= at) index = total;
  });
  return { kind: "count", index, total };
}

/**
 * The folder something lands in over the row at `path` (a drop, a paste, a
 * new file), as in Finder and VS Code's Explorer: a folder row itself, a
 * file row's folder, and the root below the rows (`path` undefined).
 */
export function dropFolder(state: TreeState, path: string | undefined): string {
  if (path === undefined) return state.root;
  const row = treeRows(state).find((one) => one.path === path);
  if (row === undefined) return state.root;
  return row.directory ? row.path : parentPath(row.path);
}

const step = (
  state: TreeState,
  effects: readonly TreeEffect[] = [],
): TreeStep => ({ state, effects });
const beep = (state: TreeState): TreeStep => ({
  state,
  effects: [],
  beep: true,
});

/** The keys that open in a new window, and the way each does. */
const OPEN_WAYS: Readonly<Partial<Record<Key, TreeOpenWay>>> = {
  "<C-v>": "right",
  "<C-x>": "below",
};

function open(s: TreeState, path: string, way: TreeOpenWay): TreeStep {
  return step(s, [{ type: "open", path, way }]);
}

/** List `directory` as at first: it waits for its entries. */
export function listAnew(state: TreeState, directory: string): TreeStep {
  return step(withListing(state, directory, { kind: "loading" }), [
    { type: "list", directories: [directory] },
  ]);
}

/** `directory` is shown now: it is listed when it never was, or could not be. */
function shows(state: TreeState, directory: string): TreeStep {
  const listing = state.listings.get(directory);
  return listing === undefined || listing.kind === "failed"
    ? listAnew(state, directory)
    : step(state);
}

function expand(state: TreeState, directory: string): TreeStep {
  const expanded = new Set(state.expanded);
  expanded.add(directory);
  return shows({ ...state, expanded }, directory);
}

function collapse(state: TreeState, directory: string): TreeState {
  const expanded = new Set(state.expanded);
  expanded.delete(directory);
  return { ...state, expanded };
}

/** Make `directory` the root; the cursor stays on its row when it is still shown. */
export function setRoot(
  state: TreeState,
  directory: string,
  cursor = state.cursor,
): TreeStep {
  return shows({ ...state, root: directory, cursor }, directory);
}

/**
 * The node at `path` made the root (`files:setRoot`): a folder itself, a
 * file its folder; a path no row shows beeps.
 */
export function rootAt(state: TreeState, path: string): TreeStep {
  const s: TreeState = { ...state, typed: NOTHING_TYPED };
  const row = treeRows(s).find((one) => one.path === path);
  if (row === undefined) return beep(s);
  return setRoot(s, row.directory ? row.path : parentPath(row.path));
}

/** What was typed toward a longer key is given up: another's key was typed. */
export function untyped(state: TreeState): TreeState {
  return { ...state, typed: NOTHING_TYPED };
}

/**
 * One key, with the tree having the keys: those of every list
 * (`rowKeys.ts`), then the tree's own. `halfPage`: half the rows the view
 * shows, what `<C-d>` and `<C-u>` move by.
 */
export function treeKey(state: TreeState, key: Key, halfPage = 1): TreeStep {
  const { typed } = state;
  const s = untyped(state);
  const digits =
    typed.pending.length === 0 ? countTyped(typed.count, key) : undefined;
  if (digits !== undefined)
    return step({ ...s, typed: { count: digits, pending: [] } });
  const pending = [...typed.pending, key];
  if (pending.length === 1 && beginsRowKey(key))
    return step({ ...s, typed: { count: typed.count, pending } });
  const count = countOf(typed.count);
  const rows = treeRows(s);
  const index = cursorIndex(s, rows);
  const row = index >= 0 ? rows[index] : undefined;
  const moved = rowStep(
    pending,
    count,
    rows.map(({ depth, directory, expanded }) => ({
      depth,
      parent: directory,
      open: expanded,
    })),
    index,
    halfPage,
  );
  if (moved?.kind === "to") {
    const { to, by } = moved;
    return step(
      { ...s, cursor: rows[to]!.path },
      by === undefined ? [] : [{ type: "scroll", rows: by }],
    );
  }
  if (moved?.kind === "beep") return beep(s);
  if (moved !== undefined && row !== undefined) {
    const there: TreeState = { ...s, cursor: row.path };
    switch (moved.kind) {
      case "open":
        return expand(there, row.path);
      case "close":
        return step(collapse(there, row.path));
      case "up": {
        // The folder it is in is closed with it.
        const parent = parentPath(row.path);
        return step({ ...collapse(s, parent), cursor: parent });
      }
      case "into":
      case "activate":
        return open(s, row.path, "edit");
    }
  }
  if (pending.length > 1) return beep(s);
  switch (key) {
    case "<C-v>":
    case "<C-x>":
      if (row === undefined) return beep(s);
      return row.directory
        ? row.expanded
          ? step(collapse({ ...s, cursor: row.path }, row.path))
          : expand({ ...s, cursor: row.path }, row.path)
        : open(s, row.path, OPEN_WAYS[key] ?? "edit");
    case "-": {
      if (s.root === "/") return beep(s);
      const old = s.root;
      const expanded = new Set(s.expanded);
      expanded.add(old);
      return setRoot({ ...s, expanded }, parentPath(old), s.cursor ?? old);
    }
    case "q":
      return step(s, [{ type: "close" }]);
    case "R":
      return step(s, [{ type: "list", directories: shownDirectories(s) }]);
    case "/":
    case "?":
      return step(s, [{ type: "search", backwards: key === "?" }]);
    case "n":
    case "N": {
      const search = s.search;
      if (search === undefined) return beep(s);
      let found: number | undefined = index;
      for (let i = 0; i < (count ?? 1) && found !== undefined; i += 1)
        found = findRow(
          rows,
          search,
          found,
          search.backwards !== (key === "N"),
          false,
        );
      return found === undefined
        ? beep(s)
        : step({ ...s, cursor: rows[found]!.path });
    }
    case "<Esc>":
      return s.search === undefined
        ? step(s)
        : step({ ...s, search: undefined });
    default:
      return beep(s);
  }
}

/** Every path at or under `from` now at or under `to` (a rename): the expanded set and the cursor. */
export function renamed(state: TreeState, from: string, to: string): TreeState {
  const move = (path: string) =>
    isWithin(path, from) ? to + path.slice(from.length) : path;
  return {
    ...state,
    root: move(state.root),
    expanded: new Set([...state.expanded].map(move)),
    cursor: state.cursor === undefined ? undefined : move(state.cursor),
  };
}

/** Show `path`: every directory between the root and it expanded (and listed when it never was). */
export function reveal(state: TreeState, path: string): TreeStep {
  if (!isWithin(path, state.root) || path === state.root) return step(state);
  const expanded = new Set(state.expanded);
  const list: string[] = [];
  let next: TreeState = state;
  for (let up = parentPath(path); up !== state.root; up = parentPath(up)) {
    expanded.add(up);
    if (!next.listings.has(up)) {
      next = withListing(next, up, { kind: "loading" });
      list.push(up);
    }
    if (up === "/") break;
  }
  return step(
    { ...next, expanded, cursor: path },
    list.length === 0 ? [] : [{ type: "list", directories: list }],
  );
}
