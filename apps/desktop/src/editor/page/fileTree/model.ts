/**
 * The file tree's state and keys (`docs/editor-tasks.md` FT1): pure, so the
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
 * - **Keys** are nvim-tree's as the master's Neovim has them: `j k` move,
 *   `l` (a closed folder opens, an open one is gone into, a file opens),
 *   `h` (an open folder closes, else the parent is gone to and closed),
 *   `<CR>` / `o` open (in the Editor window last used: it shows that file
 *   then), `<C-v>` in a new window right of it, `<C-x>` below it (a
 *   folder: as `<CR>`), `;` `+` `<D-CR>` make the node the root, `-` the
 *   root up, `q` closes, `a r d` create, rename, delete, `R` refresh, `/` `?`
 *   search, `n` `N` again. `gg G` go to the first and last row, `<C-d>` `<C-u>` half a
 *   page down and up (the view scrolls with the cursor, as Vim's). `:` is the window's, as
 *   in any window, and the pane's keys are DevHub's (`<D-q>l` to the pane
 *   right, `<D-q><Left>` narrower): the tree is a window's
 *   (`session/fileTree.ts`).
 */

import type { Key } from "../../core/types";
import { findMatch, regexError } from "../../core/search";
import { withBuffer, type Session } from "../../session/model";
import type { OpenWay } from "../../session/open";

export interface TreeEntry {
  readonly name: string;
  readonly directory: boolean;
}

/** A directory as the tree has it: being listed, its entries in order, or why not. */
export type TreeListing =
  | { readonly kind: "loading" }
  | { readonly kind: "entries"; readonly entries: readonly TreeEntry[] }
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
  readonly pending: Key | undefined;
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

export interface TreeRow {
  readonly path: string;
  readonly name: string;
  /** 0 for the root's entries. */
  readonly depth: number;
  readonly directory: boolean;
  readonly expanded: boolean;
  /** An expanded directory still being listed, or one that could not be. */
  readonly status?: "loading" | "failed";
}

/**
 * Where a file chosen in the tree opens, as nvim-tree's `api.node.open`
 * has it: `edit` (`<CR>` `o` `l`, a click) in the Editor window last
 * used, which switches the buffer it shows, as `:e` does; `vsplit`
 * (`<C-v>`) in a new window right of it, `split` (`<C-x>`) below it (the
 * master's `splitright` and `splitbelow`).
 */
export type TreeOpenWay = OpenWay;

/** What a key asks the page to do. */
export type TreeEffect =
  /** List these directories (again). */
  | { readonly type: "list"; readonly directories: readonly string[] }
  /** Open the file `path` the way the key asks (`TreeOpenWay`). */
  | { readonly type: "open"; readonly path: string; readonly way: TreeOpenWay }
  | { readonly type: "create"; readonly directory: string }
  | { readonly type: "rename"; readonly path: string }
  | { readonly type: "delete"; readonly path: string }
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

export function joinPath(directory: string, name: string): string {
  return directory === "/" ? `/${name}` : `${directory}/${name}`;
}

export function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

export function baseName(path: string): string {
  return path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1);
}

/** Whether `path` is `directory` or under it. */
export function isWithin(path: string, directory: string): boolean {
  return (
    path === directory ||
    path.startsWith(directory === "/" ? "/" : `${directory}/`)
  );
}

/** `session` after a rename of `from` to `to`: every buffer at or under `from` is at or under `to` (the same session when none is). */
export function movedBuffers(
  session: Session,
  from: string,
  to: string,
): Session {
  let moved = session;
  for (const entry of session.buffers.values()) {
    if (entry.path === undefined || !isWithin(entry.path, from)) continue;
    moved = withBuffer(moved, {
      ...entry,
      path: to + entry.path.slice(from.length),
    });
  }
  return moved;
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Directories first, then files, each by name (numbers by value, case aside). */
export function sortEntries(entries: readonly TreeEntry[]): TreeEntry[] {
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
    pending: undefined,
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
export function treeRows(state: TreeState): TreeRow[] {
  const rows: TreeRow[] = [];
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
            ? { status: "failed" as const }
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
  rows: readonly TreeRow[],
): number {
  if (rows.length === 0) return -1;
  const cursor = state.cursor;
  if (cursor === undefined) return 0;
  const here = rows.findIndex((row) => row.path === cursor);
  if (here >= 0) return here;
  // Gone (collapsed away, deleted): the nearest shown directory it was in…
  for (let up = parentOf(cursor); up !== state.root && up !== "/"; ) {
    const at = rows.findIndex((row) => row.path === up);
    if (at >= 0) return at;
    up = parentOf(up);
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
function namesOf(rows: readonly TreeRow[]) {
  return {
    getLineCount: () => rows.length,
    getLineContent: (line: number) => rows[line - 1]?.name ?? "",
  };
}

/**
 * The row `search` finds from row `from` (`core/search.ts` `findMatch`, the
 * Editor's search, over the names): the next one down, or up when
 * `backwards`. `here`: row `from` itself is found first when it matches (a
 * line typed searches from the row it was opened on, that row included);
 * otherwise the search starts past it (`n`, `N`). `undefined` when no row
 * matches, or the pattern does not compile.
 */
export function findRow(
  rows: readonly TreeRow[],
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
  if (
    here &&
    new RegExp(search.pattern, search.matchCase ? "u" : "iu").test(name)
  )
    return start;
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
  rows: readonly TreeRow[],
  search: TreeSearch,
  at: number,
):
  | { readonly kind: "count"; readonly index: number; readonly total: number }
  | { readonly kind: "invalid" }
  | undefined {
  if (search.pattern === "") return undefined;
  if (regexError(search.pattern) !== undefined) return { kind: "invalid" };
  const regex = new RegExp(search.pattern, search.matchCase ? "u" : "iu");
  let total = 0;
  let index = 0;
  rows.forEach((row, i) => {
    if (!regex.test(row.name)) return;
    total += 1;
    if (i <= at) index = total;
  });
  return { kind: "count", index, total };
}

/** The directory a create of the cursor's row goes in: a directory itself, a file's own. */
export function createTarget(state: TreeState): string {
  const rows = treeRows(state);
  const row = rows[cursorIndex(state, rows)];
  if (row === undefined) return state.root;
  return row.directory ? row.path : parentOf(row.path);
}

/**
 * The folder a drop over the row at `path` lands in, as in Finder and
 * VS Code's Explorer: a folder row itself, a file row's folder, and the
 * root below the rows (`path` undefined).
 */
export function dropFolder(state: TreeState, path: string | undefined): string {
  if (path === undefined) return state.root;
  const row = treeRows(state).find((one) => one.path === path);
  if (row === undefined) return state.root;
  return row.directory ? row.path : parentOf(row.path);
}

/** A drop's way: rows of the tree are moved (copied with Option); the OS's files are copied. */
export type DropWay = "move" | "copy";

/** What a drop does with one dragged path. */
export type DropMove =
  | { readonly kind: "go"; readonly from: string; readonly to: string }
  /** Already there: a move into its own folder does nothing. */
  | { readonly kind: "stay"; readonly from: string }
  /** Refused, and why (said to the person): nothing is overwritten. */
  | { readonly kind: "refused"; readonly from: string; readonly why: string };

/**
 * What a drop of `paths` on `folder` does with each (`DropMove`). A folder
 * never goes into itself; a name the folder already has (as far as its
 * listing is read: main refuses a taken name too) is refused, never
 * overwritten (statiolake/project-items#324).
 */
export function dropMoves(
  state: TreeState,
  paths: readonly string[],
  folder: string,
  way: DropWay,
): readonly DropMove[] {
  const listing = state.listings.get(folder);
  const taken = new Set(
    listing?.kind === "entries" ? listing.entries.map((one) => one.name) : [],
  );
  const verb = way === "move" ? "移動" : "コピー";
  return paths.map((from): DropMove => {
    const name = baseName(from);
    if (way === "move" && parentOf(from) === folder)
      return { kind: "stay", from };
    if (isWithin(folder, from))
      return {
        kind: "refused",
        from,
        why: `${name} をそれ自身の中に${verb}することはできません`,
      };
    if (taken.has(name))
      return {
        kind: "refused",
        from,
        why: `${baseName(folder)} に ${name} がすでにあります (上書きしません)`,
      };
    taken.add(name);
    return { kind: "go", from, to: joinPath(folder, name) };
  });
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
  "<C-v>": "vsplit",
  "<C-x>": "split",
};

function open(s: TreeState, path: string, way: TreeOpenWay): TreeStep {
  return step(s, [{ type: "open", path, way }]);
}

/** Expand `directory`, listing it when it never was. */
function expand(state: TreeState, directory: string): TreeStep {
  const expanded = new Set(state.expanded);
  expanded.add(directory);
  const next = { ...state, expanded };
  if (state.listings.has(directory)) return step(next);
  return step(withListing(next, directory, { kind: "loading" }), [
    { type: "list", directories: [directory] },
  ]);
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
  const next = { ...state, root: directory, cursor };
  if (state.listings.has(directory)) return step(next);
  return step(withListing(next, directory, { kind: "loading" }), [
    { type: "list", directories: [directory] },
  ]);
}

/**
 * One key, with the tree having the keys. `halfPage`: half the rows the
 * view shows, what `<C-d>` and `<C-u>` move by.
 */
export function treeKey(state: TreeState, key: Key, halfPage = 1): TreeStep {
  const pending = state.pending;
  const s: TreeState = { ...state, pending: undefined };
  const rows = treeRows(s);
  const index = cursorIndex(s, rows);
  const row = index >= 0 ? rows[index] : undefined;
  const at = (i: number): TreeStep => {
    const target = rows[i];
    return target === undefined ? beep(s) : step({ ...s, cursor: target.path });
  };
  if (pending === "g") return key === "g" ? at(0) : beep(s);
  switch (key) {
    case "g":
      return step({ ...s, pending: key });
    case "j":
    case "<Down>":
      return index + 1 < rows.length ? at(index + 1) : beep(s);
    case "k":
    case "<Up>":
      return index > 0 ? at(index - 1) : beep(s);
    case "G":
      return at(rows.length - 1);
    case "<C-d>":
    case "<C-u>": {
      const by = Math.max(1, halfPage) * (key === "<C-d>" ? 1 : -1);
      const to = Math.max(0, Math.min(rows.length - 1, index + by));
      if (row === undefined || to === index) return beep(s);
      return step({ ...s, cursor: rows[to]!.path }, [
        { type: "scroll", rows: by },
      ]);
    }
    case "l":
    case "<Right>":
      if (row === undefined) return beep(s);
      if (!row.directory) return open(s, row.path, "edit");
      if (!row.expanded) return expand({ ...s, cursor: row.path }, row.path);
      return rows[index + 1]?.depth === row.depth + 1 ? at(index + 1) : beep(s);
    case "h":
    case "<Left>": {
      if (row === undefined) return beep(s);
      if (row.expanded) return step(collapse(s, row.path));
      const parent = parentOf(row.path);
      if (row.depth === 0) return beep(s);
      return step({ ...collapse(s, parent), cursor: parent });
    }
    case "<CR>":
    case "o":
    case "<C-v>":
    case "<C-x>":
      if (row === undefined) return beep(s);
      if (!row.directory) return open(s, row.path, OPEN_WAYS[key] ?? "edit");
      return row.expanded
        ? step(collapse({ ...s, cursor: row.path }, row.path))
        : expand({ ...s, cursor: row.path }, row.path);
    case ";":
    case "+":
    case "<D-CR>":
      if (row === undefined) return beep(s);
      return setRoot(s, row.directory ? row.path : parentOf(row.path));
    case "-": {
      if (s.root === "/") return beep(s);
      const old = s.root;
      const expanded = new Set(s.expanded);
      expanded.add(old);
      return setRoot({ ...s, expanded }, parentOf(old), s.cursor ?? old);
    }
    case "q":
      return step(s, [{ type: "close" }]);
    case "a":
      return step(s, [{ type: "create", directory: createTarget(s) }]);
    case "r":
      return row === undefined
        ? beep(s)
        : step(s, [{ type: "rename", path: row.path }]);
    case "d":
      return row === undefined
        ? beep(s)
        : step(s, [{ type: "delete", path: row.path }]);
    case "R":
      return step(s, [{ type: "list", directories: shownDirectories(s) }]);
    case "/":
    case "?":
      return step(s, [{ type: "search", backwards: key === "?" }]);
    case "n":
    case "N": {
      const search = s.search;
      if (search === undefined) return beep(s);
      const found = findRow(
        rows,
        search,
        index,
        search.backwards !== (key === "N"),
        false,
      );
      return found === undefined ? beep(s) : at(found);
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
  for (let up = parentOf(path); up !== state.root; up = parentOf(up)) {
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
