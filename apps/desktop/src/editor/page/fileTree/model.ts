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
 * - **The filter** (`/`) hides the files whose name does not hold it (case
 *   aside); directories stay, as nvim-tree's live filter shows them.
 * - **Keys** are nvim-tree's as the master's Neovim has them: `j k` move,
 *   `l` (a closed folder opens, an open one is gone into, a file opens),
 *   `h` (an open folder closes, else the parent is gone to and closed),
 *   `<CR>` / `o` open, `;` `+` `<C-CR>` make the node the root, `-` the
 *   root up, `q` closes, `a r d` create, rename, delete, `R` refresh, `/`
 *   filter. `gg G` go to the first and last row. `<C-w>l` (and `w` `p`)
 *   goes back to the editor; `<C-w><` `<C-w>>` narrow and widen the tree.
 */

import type { Key } from "../../core/types";
import { withBuffer, type Session } from "../../session/model";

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
  /** Files whose name holds this (case aside) are shown; empty: every one. */
  readonly filter: string;
  /** A key waiting for the next (`g`, `<C-w>`). */
  readonly pending: Key | undefined;
}

export interface TreeRow {
  readonly path: string;
  readonly name: string;
  /** 0 for the root's entries. */
  readonly depth: number;
  readonly directory: boolean;
  readonly expanded: boolean;
  /** The directories it is in, from the root's entry down (one per indent guide). */
  readonly ancestors: readonly string[];
  /** An expanded directory still being listed, or one that could not be. */
  readonly status?: "loading" | "failed";
}

/** What a key asks the page to do. */
export type TreeEffect =
  /** List these directories (again). */
  | { readonly type: "list"; readonly directories: readonly string[] }
  | { readonly type: "open"; readonly path: string }
  | { readonly type: "create"; readonly directory: string }
  | { readonly type: "rename"; readonly path: string }
  | { readonly type: "delete"; readonly path: string }
  | { readonly type: "filter" }
  | { readonly type: "close" }
  | { readonly type: "focusEditor" }
  | { readonly type: "resize"; readonly by: number };

export interface TreeStep {
  readonly state: TreeState;
  readonly effects: readonly TreeEffect[];
  /** Nothing to do there (Vim's beep): the key changed nothing. */
  readonly beep?: boolean;
}

/** How much `<C-w><` and `<C-w>>` narrow and widen the tree, in pixels. */
export const RESIZE_STEP = 16;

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
    filter: "",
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
  const needle = state.filter.toLowerCase();
  const walk = (
    directory: string,
    depth: number,
    ancestors: readonly string[],
  ) => {
    const listing = state.listings.get(directory);
    if (listing?.kind !== "entries") return;
    for (const entry of listing.entries) {
      if (
        !entry.directory &&
        needle !== "" &&
        !entry.name.toLowerCase().includes(needle)
      )
        continue;
      const path = joinPath(directory, entry.name);
      const expanded = entry.directory && state.expanded.has(path);
      const own = expanded ? state.listings.get(path) : undefined;
      rows.push({
        path,
        name: entry.name,
        depth,
        directory: entry.directory,
        expanded,
        ancestors,
        ...(own === undefined || own.kind === "loading"
          ? expanded
            ? { status: "loading" as const }
            : {}
          : own.kind === "failed"
            ? { status: "failed" as const }
            : {}),
      });
      if (expanded) walk(path, depth + 1, [...ancestors, path]);
    }
  };
  walk(state.root, 0, []);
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
  // Gone (collapsed away, deleted, filtered): the nearest shown directory it was in…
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
    ...treeRows({ ...state, filter: "" })
      .filter((row) => row.expanded)
      .map((row) => row.path),
  ];
}

/** The directory a create of the cursor's row goes in: a directory itself, a file's own. */
export function createTarget(state: TreeState): string {
  const rows = treeRows(state);
  const row = rows[cursorIndex(state, rows)];
  if (row === undefined) return state.root;
  return row.directory ? row.path : parentOf(row.path);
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

/** One key, with the tree having the keys. */
export function treeKey(state: TreeState, key: Key): TreeStep {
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
  if (pending === "<C-w>") {
    switch (key) {
      case "l":
      case "<C-l>":
      case "<Right>":
      case "w":
      case "<C-w>":
      case "p":
      case "<C-p>":
        return step(s, [{ type: "focusEditor" }]);
      case "<lt>":
        return step(s, [{ type: "resize", by: -RESIZE_STEP }]);
      case ">":
        return step(s, [{ type: "resize", by: RESIZE_STEP }]);
      case "q":
      case "c":
      case "<C-q>":
        return step(s, [{ type: "close" }]);
      default:
        return beep(s);
    }
  }
  switch (key) {
    case "g":
    case "<C-w>":
      return step({ ...s, pending: key });
    case "j":
    case "<Down>":
      return index + 1 < rows.length ? at(index + 1) : beep(s);
    case "k":
    case "<Up>":
      return index > 0 ? at(index - 1) : beep(s);
    case "G":
      return at(rows.length - 1);
    case "l":
    case "<Right>":
      if (row === undefined) return beep(s);
      if (!row.directory) return step(s, [{ type: "open", path: row.path }]);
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
      if (row === undefined) return beep(s);
      if (!row.directory) return step(s, [{ type: "open", path: row.path }]);
      return row.expanded
        ? step(collapse({ ...s, cursor: row.path }, row.path))
        : expand({ ...s, cursor: row.path }, row.path);
    case ";":
    case "+":
    case "<C-CR>":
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
    case "<C-b>":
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
      return step(s, [{ type: "filter" }]);
    case "<Esc>":
      return s.filter === "" ? step(s) : step({ ...s, filter: "" });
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
