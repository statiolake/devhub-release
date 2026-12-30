/**
 * The file tree's state and keys, pure: `tree.ts` carries out what a key asks
 * for.
 * - **Its order**: directories first, then files, each by name as a person
 *   reads it (numbers by value, case aside), every dot file shown (nvim-tree's
 *   `git.ignore = false`, no filters).
 * - **The cursor** is a path, not an index: a listing that changes under it
 *   keeps it on the same entry.
 * - **Keys** are nvim-tree's as a common Neovim setup has them, those that move
 *   and fold every list's (`rowKeys.ts`). The file operations are not among
 *   them: they are the binding table's `files` place, looked up first.
 */

import type { OpenWay } from "../../session/open";
import type { EditorListingWire } from "../../../ipc/editorFiles";
import { byName, byCodeUnit } from "../../../model/nameOrder";
import {
  activated,
  beginsRowKey,
  countOf,
  countTyped,
  rowStep,
  type FoldingRow,
  type TypedKeys,
} from "../rowKeys";
import type { Key } from "../../core/types";
import {
  type LastSearch,
  matchingLines,
  typedCount,
  type TypedCount,
  isSearchable,
  type CasedPattern,
} from "../../core/search";

import { isBelow, pathMoved } from "../../../model/pathWithin";
import { joinPath, parentPath } from "../../../model/pathNames";
import type { DirectoryEntry } from "../../../model/directoryEntry";

const NOTHING_TYPED: TypedKeys = { count: "", pending: [] };

export type TreeListing = { readonly kind: "loading" } | EditorListingWire;

export interface TreeState {
  readonly root: string;
  readonly expanded: ReadonlySet<string>;
  readonly listings: ReadonlyMap<string, TreeListing>;
  readonly cursor: string | undefined;
  /** What `n` `N` look for again; none before a search or after `<Esc>`. */
  readonly search: TreeSearch | undefined;
  readonly typed: TypedKeys;
}

export interface TreeSearch
  extends CasedPattern,
    Pick<LastSearch, "backwards"> {
  /** `editor.wrap_scan`. */
  readonly wrap: boolean;
}

/** `depth` is 0 for the root's entries. */
export interface FileTreeRow extends FoldingRow {
  readonly path: string;
  readonly name: string;
  /** An expanded directory still being listed, or one that could not be. */
  readonly listing?: Exclude<TreeListing, { readonly kind: "entries" }>;
}

export type TreeEffect =
  | { readonly type: "list"; readonly directories: readonly string[] }
  | { readonly type: "open"; readonly path: string; readonly way: OpenWay }
  | { readonly type: "search"; readonly backwards: boolean }
  /** Down when positive. */
  | { readonly type: "scroll"; readonly rows: number }
  | { readonly type: "close" };

export interface TreeStep {
  readonly state: TreeState;
  readonly effects: readonly TreeEffect[];
  /** Vim's beep: the key changed nothing. */
  readonly beep?: boolean;
}

export function sortEntries(
  entries: readonly DirectoryEntry[],
): DirectoryEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.directory) - Number(a.directory) ||
      byName(a.name, b.name) ||
      byCodeUnit(a.name, b.name),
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
 * A cursor whose entry the listing no longer has goes to the row that took its
 * place (the next one; the last when it was last).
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

export const rowAt = (
  state: TreeState,
  path: string,
): FileTreeRow | undefined => treeRows(state).find((row) => row.path === path);

/** Top to bottom. */
export function treeRows(state: TreeState): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const walk = (directory: string, depth: number) => {
    const listing = state.listings.get(directory);
    if (listing?.kind !== "entries") return;
    for (const entry of listing.entries) {
      const path = joinPath(directory, entry.name);
      const open = entry.directory && state.expanded.has(path);
      const listing = open
        ? (state.listings.get(path) ?? { kind: "loading" as const })
        : undefined;
      rows.push({
        path,
        name: entry.name,
        depth,
        parent: entry.directory,
        open,
        ...(listing === undefined || listing.kind === "entries"
          ? {}
          : { listing }),
      });
      if (open) walk(path, depth + 1);
    }
  };
  walk(state.root, 0);
  return rows;
}

export function cursorIndex(
  state: TreeState,
  rows: readonly FileTreeRow[],
): number {
  const indexOf = (path: string): number =>
    rows.findIndex((row) => row.path === path);
  if (rows.length === 0) return -1;
  const cursor = state.cursor;
  if (cursor === undefined) return 0;
  const here = indexOf(cursor);
  if (here >= 0) return here;
  // Gone (collapsed away, deleted): the nearest shown directory it was in…
  for (let up = parentPath(cursor); up !== state.root && up !== "/"; ) {
    const at = indexOf(up);
    if (at >= 0) return at;
    up = parentPath(up);
  }
  // …else the first row that sorts after it.
  const after = rows.findIndex((row) => row.path > cursor);
  return after >= 0 ? after : rows.length - 1;
}

export function shownDirectories(state: TreeState): string[] {
  return [
    state.root,
    ...treeRows(state)
      .filter((row) => row.open)
      .map((row) => row.path),
  ];
}

/** `search`'s pattern must compile. */
function rowsFound(
  rows: readonly FileTreeRow[],
  search: TreeSearch,
): readonly number[] {
  return matchingLines(
    {
      getLineCount: () => rows.length,
      getLineContent: (line) => rows[line - 1]?.name ?? "",
    },
    search,
  ).map((line) => line - 1);
}

/**
 * The row found from row `from`. `here`: row `from` itself is found first when
 * it matches (a line typed searches from the row it was opened on); otherwise
 * the search starts past it (`n`, `N`), and with `wrap` comes to it last.
 *
 * Undefined when no row matches, or the pattern does not compile.
 */
export function findRow(
  rows: readonly FileTreeRow[],
  search: TreeSearch,
  from: number,
  backwards: boolean,
  here: boolean,
): number | undefined {
  if (!isSearchable(search.pattern)) return undefined;
  const found = rowsFound(rows, search);
  const next = backwards
    ? found.filter((at) => at < from || (here && at === from)).at(-1)
    : found.find((at) => at > from || (here && at === from));
  if (next !== undefined || !search.wrap) return next;
  return backwards ? found.at(-1) : found[0];
}

/**
 * As the Editor's search counts its matches (`3/17`): the index is of the last
 * match at or above row `at`, 0 above the first.
 */
export function rowSearchCount(
  rows: readonly FileTreeRow[],
  search: TreeSearch,
  at: number,
): TypedCount | undefined {
  return typedCount(search.pattern, () => {
    const found = rowsFound(rows, search);
    return {
      index: found.filter((one) => one <= at).length,
      total: found.length,
    };
  });
}

/**
 * Where a drop, a paste or a new file over the row at `path` lands; undefined
 * is below the rows.
 */
export function dropFolder(state: TreeState, path: string | undefined): string {
  return (path === undefined ? undefined : folderAt(state, path)) ?? state.root;
}

/** Undefined when no row shows `path`. */
function folderAt(state: TreeState, path: string): string | undefined {
  const row = rowAt(state, path);
  if (row === undefined) return undefined;
  return row.parent ? row.path : parentPath(row.path);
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

const OPEN_WAYS: Readonly<Partial<Record<Key, OpenWay>>> = {
  "<C-v>": "right",
  "<C-x>": "down",
};

function open(s: TreeState, path: string, way: OpenWay): TreeStep {
  return step(s, [{ type: "open", path, way }]);
}

/** As at first: it waits for its entries. */
export function listAnew(state: TreeState, directory: string): TreeStep {
  return step(withListing(state, directory, { kind: "loading" }), [
    { type: "list", directories: [directory] },
  ]);
}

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

/** The cursor stays on its row when it is still shown. */
export function setRoot(
  state: TreeState,
  directory: string,
  cursor = state.cursor,
): TreeStep {
  return shows({ ...state, root: directory, cursor }, directory);
}

/** A folder itself, a file's folder; a path no row shows beeps. */
export function rootAt(state: TreeState, path: string): TreeStep {
  const s = untyped(state);
  const folder = folderAt(s, path);
  return folder === undefined ? beep(s) : setRoot(s, folder);
}

/** Drops what was typed toward a longer key. */
export function untyped(state: TreeState): TreeState {
  return { ...state, typed: NOTHING_TYPED };
}

/** One key, with the tree having the keys. */
export function treeKey(state: TreeState, key: Key, halfPage = 1): TreeStep {
  const { typed } = state;
  const s = untyped(state);
  const digits = countTyped(typed, key);
  if (digits !== undefined)
    return step({ ...s, typed: { count: digits, pending: [] } });
  const pending = [...typed.pending, key];
  if (beginsRowKey(pending))
    return step({ ...s, typed: { count: typed.count, pending } });
  const count = countOf(typed.count);
  const rows = treeRows(s);
  const index = cursorIndex(s, rows);
  const row = index >= 0 ? rows[index] : undefined;
  const way = pending.length === 1 ? OPEN_WAYS[key] : undefined;
  if (way !== undefined && row === undefined) return beep(s);
  const moved =
    way !== undefined && row !== undefined
      ? activated(row)
      : rowStep(pending, count, rows, index, halfPage);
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
        return open(s, row.path, way ?? "edit");
    }
  }
  if (pending.length > 1) return beep(s);
  switch (key) {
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

export function renamed(state: TreeState, from: string, to: string): TreeState {
  const move = (path: string) => pathMoved(path, from, to) ?? path;
  return {
    ...state,
    root: move(state.root),
    expanded: new Set([...state.expanded].map(move)),
    cursor: state.cursor === undefined ? undefined : move(state.cursor),
  };
}

/** A directory on the way is listed when it never was. */
export function reveal(state: TreeState, path: string): TreeStep {
  if (!isBelow(path, state.root)) return step(state);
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
