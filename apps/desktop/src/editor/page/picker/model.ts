/**
 * The picker's state (`docs/editor-tasks.md` P1, P2), pure: what is
 * listed, the query, the ranking and the selection. `pickers.ts` feeds it
 * the search's batches and the keys; `Picker.tsx` draws it.
 *
 * - **files** and **buffers** are ranked in the page by the fuzzy matcher
 *   (`core/fuzzy.ts`, a path's basename first). A query that extends the
 *   last one ranks only what the last one kept (every match of `abc` is a
 *   match of `ab`), so typing into 100,000 files stays quick; a batch that
 *   comes in is ranked by itself and merged.
 * - **grep**'s items are the search's own results for the query, in its
 *   order: nothing is filtered here.
 * - **The selection** is the first row until the person moves it; then it
 *   stays on the item they moved to while batches come in (or on the first
 *   row, when that item went), and a new query puts it back on the first.
 */

import { fuzzyFilter, type Ranked } from "../../core/fuzzy";
import type { BufferNumber } from "../../session/model";

export type PickerSource = "files" | "buffers" | "grep" | "symbols";

export type PickerItem =
  /** A file of the Workspace's folder, `path` relative to it. */
  | { readonly kind: "file"; readonly path: string }
  /** A buffer: `name` as `:ls` gives it, `path` its file's absolute path when it has one. */
  | {
      readonly kind: "buffer";
      readonly number: BufferNumber;
      readonly name: string;
      readonly path?: string;
      readonly modified: boolean;
    }
  /**
   * A grep match: `path` relative to the folder, the 1-based line, and the
   * match as UTF-16 columns of `text` (1-based; `length` 0 when its end is
   * not known).
   */
  /**
   * A symbol of the buffer (`gO`, `symbols.ts`): LSP's kind by name, the
   * containers' names, the position of its name (UTF-16 column, 1-based) and
   * the buffer's absolute path.
   */
  | {
      readonly kind: "symbol";
      readonly name: string;
      readonly symbolKind: string;
      readonly detail?: string;
      readonly container?: string;
      readonly line: number;
      readonly column: number;
      readonly path: string;
    }
  | {
      readonly kind: "match";
      readonly path: string;
      readonly line: number;
      readonly column: number;
      readonly length: number;
      readonly text: string;
    };

/** How the search behind the list stands. */
export interface PickerStatus {
  /** Still listing or searching. */
  readonly loading: boolean;
  /** The search stopped at its cap: there are more. */
  readonly capped: boolean;
  readonly error?: string;
  readonly warning?: string;
}

export interface PickerState {
  readonly source: PickerSource;
  readonly query: string;
  /** Everything listed, in the order it came. */
  readonly items: readonly PickerItem[];
  /** What the query keeps, best first. */
  readonly ranked: readonly Ranked<PickerItem>[];
  /** The query `ranked` is for: a query that extends it refines `ranked`. */
  readonly rankedFor: string;
  readonly selected: number;
  /** The item the person moved to, kept selected while batches come. */
  readonly chosen?: string;
  readonly status: PickerStatus;
}

/** What identifies an item across batches and rankings. */
export function itemKey(item: PickerItem): string {
  switch (item.kind) {
    case "file":
      return `f:${item.path}`;
    case "buffer":
      return `b:${String(item.number)}`;
    case "match":
      return `m:${item.path}:${String(item.line)}:${String(item.column)}`;
    case "symbol":
      return `s:${String(item.line)}:${String(item.column)}:${item.name}`;
  }
}

/** The text the fuzzy matcher reads. */
export function itemText(item: PickerItem): string {
  switch (item.kind) {
    case "file":
      return item.path;
    case "buffer":
      return item.name;
    case "match":
      return item.text;
    case "symbol":
      return item.name;
  }
}

const filtered = (source: PickerSource) => source !== "grep";

function rank(
  source: PickerSource,
  query: string,
  items: readonly PickerItem[],
): Ranked<PickerItem>[] {
  if (!filtered(source)) {
    return items.map((item) => ({ item, score: 0, positions: [] }));
  }
  return fuzzyFilter(query, items, itemText, { path: true });
}

const LOADING: PickerStatus = { loading: true, capped: false };
const DONE: PickerStatus = { loading: false, capped: false };

export function openPicker(
  source: PickerSource,
  items: readonly PickerItem[] = [],
  options: { readonly query?: string; readonly loading?: boolean } = {},
): PickerState {
  const query = options.query ?? "";
  return {
    source,
    query,
    items,
    ranked: rank(source, query, items),
    rankedFor: query,
    selected: 0,
    status: options.loading === true ? LOADING : DONE,
  };
}

/** The selection after the ranking changed: the chosen item where it is now, else the first row. */
function reselect(
  state: PickerState,
  ranked: readonly Ranked<PickerItem>[],
): Pick<PickerState, "selected" | "chosen"> {
  if (state.chosen !== undefined) {
    const at = ranked.findIndex((r) => itemKey(r.item) === state.chosen);
    if (at >= 0) return { selected: at, chosen: state.chosen };
  }
  return { selected: 0, chosen: undefined };
}

/** A batch came: ranked by itself and merged into the ranking. */
export function addItems(
  state: PickerState,
  batch: readonly PickerItem[],
): PickerState {
  if (batch.length === 0) return state;
  const items = [...state.items, ...batch];
  let ranked: Ranked<PickerItem>[];
  if (!filtered(state.source) || state.query.trim() === "") {
    ranked = [
      ...state.ranked,
      ...batch.map((item) => ({ item, score: 0, positions: [] })),
    ];
  } else {
    // Merge two lists, each best first; the earlier wins a tie (as given).
    const fresh = rank(state.source, state.query, batch);
    ranked = [];
    let i = 0;
    let j = 0;
    const old = state.ranked;
    const before = (a: Ranked<PickerItem>, b: Ranked<PickerItem>) =>
      a.score > b.score ||
      (a.score === b.score &&
        itemText(a.item).length <= itemText(b.item).length);
    while (i < old.length || j < fresh.length) {
      if (j >= fresh.length || (i < old.length && before(old[i], fresh[j]))) {
        ranked.push(old[i++]);
      } else {
        ranked.push(fresh[j++]);
      }
    }
  }
  return { ...state, items, ranked, ...reselect(state, ranked) };
}

/** grep: a new query's search starts; the old results go. */
export function restartItems(state: PickerState): PickerState {
  return {
    ...state,
    items: [],
    ranked: [],
    rankedFor: state.query,
    selected: 0,
    chosen: undefined,
    status: LOADING,
  };
}

export function setStatus(
  state: PickerState,
  status: PickerStatus,
): PickerState {
  return { ...state, status };
}

/** The query changed: ranked again (only what the last query kept, when it extends it). */
export function setQuery(state: PickerState, query: string): PickerState {
  if (query === state.query) return state;
  if (!filtered(state.source)) {
    return { ...state, query, selected: 0, chosen: undefined };
  }
  const refine =
    state.rankedFor.trim() !== "" &&
    query.startsWith(state.rankedFor) &&
    !/\s$/u.test(state.rankedFor);
  const from = refine ? state.ranked.map((r) => r.item) : state.items;
  const ranked = rank(state.source, query, from);
  return {
    ...state,
    query,
    ranked,
    rankedFor: query,
    selected: 0,
    chosen: undefined,
  };
}

/** Move the selection by `by` rows, stopping at either end. */
export function moveSelection(state: PickerState, by: number): PickerState {
  if (state.ranked.length === 0) return state;
  const selected = Math.max(
    0,
    Math.min(state.ranked.length - 1, state.selected + by),
  );
  return {
    ...state,
    selected,
    chosen: itemKey(state.ranked[selected].item),
  };
}

export function selectedItem(state: PickerState): PickerItem | undefined {
  return state.ranked[state.selected]?.item;
}

/** The base name and the folder of a path (`"a/b/c.ts"` → `["c.ts", "a/b"]`). */
export function splitPath(path: string): readonly [string, string] {
  const at = path.lastIndexOf("/");
  return at < 0 ? [path, ""] : [path.slice(at + 1), path.slice(0, at)];
}
