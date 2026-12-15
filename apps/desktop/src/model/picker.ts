/**
 * The one picker's candidates, pure (`docs/native-picker.md`, "One list"):
 * what is listed, the query, the ranking, the order rows are drawn in and
 * which one is selected. `shell/components/shell/Picker.tsx` draws it and
 * feeds it the keys; every list DevHub narrows by typing and chooses from
 * is that component over this state, whatever its candidates are — the
 * Editor's files, buffers, grep matches and symbols, the window's
 * Workspaces and Agents, a page's quick pick.
 *
 * - **Ranking** is the one scorer's (`fuzzy.ts`), path-aware, over each
 *   candidate's search text (`searchText`, its names one per line). Rows
 *   the query scores the same are ordered by: a folder that is not a
 *   worktree before one that is (`Candidate.worktree`), the shorter text
 *   (the tighter match of what was typed), then the order given. With
 *   nothing typed the order given stands — the order the caller arranged,
 *   which is what the person last saw — a worktree after the checkouts.
 * - **A source that ranks** (`ordered`: live grep, whose rows are the
 *   search's answer for the query) is drawn in the order given, nothing
 *   filtered here.
 * - **Long lists stay quick**: a query that extends the last one ranks only
 *   what the last one kept (every match of `ab` is a match of `a`), and
 *   candidates that are added (a search's batches) are ranked by
 *   themselves and merged.
 * - **The order drawn**: the pinned rows (they *do* something rather than
 *   name something) lead while nothing is typed and trail once something
 *   is, a pinned row that means "what was typed" (`needsQuery`) only once
 *   something is; then a row naming something already open (`open`) leads
 *   them all and a row that makes a branch (`creates`) trails them all.
 * - **The selection** is the first row until the person moves it; then it
 *   stays on the row they moved to while candidates come and go (or on the
 *   first row, when that one went), and a new query puts it back on the
 *   first. The arrows wrap; a page stops at either end.
 */

import { fuzzyMatch, type Ranked } from "./fuzzy.js";

export type { Ranked } from "./fuzzy.js";

/** What the pipeline reads of a row. */
export interface Candidate {
  readonly id: string;
  readonly label: string;
  /** What the query matches: names, one per line (`searchText`). The label, when a row is only its name. */
  readonly searchText?: string;
  /**
   * The label in English, for a row whose label is DevHub's own words (a
   * command, an action; never data such as a file or a branch): the row's
   * second line, and matched as the label is.
   */
  readonly english?: string;
  /** A git worktree: after the checkout it was cut from, among rows the query scores the same. */
  readonly worktree?: boolean;
  /** Names something already open: leads every other row. */
  readonly open?: boolean;
  /** Makes a branch: trails every other row. */
  readonly creates?: boolean;
  /** A pinned row meaning what was typed: offered once something is. */
  readonly needsQuery?: boolean;
}

export interface PickerState<T extends Candidate> {
  readonly query: string;
  /** Every candidate, in the order given. */
  readonly items: readonly T[];
  /** Rows that do something; never filtered (see above). */
  readonly pinned: readonly T[];
  /** The source ranks: the items in the order given, nothing filtered. */
  readonly ordered: boolean;
  /** What the query keeps, best first. */
  readonly ranked: readonly Ranked<T>[];
  /** The query `ranked` is for: a query that extends it refines `ranked`. */
  readonly rankedFor: string;
  /** Every row, in the order drawn. */
  readonly rows: readonly Ranked<T>[];
  readonly active: number;
  /** The row the person moved to, kept selected while candidates change. */
  readonly chosen?: string;
}

export const textOf = (candidate: Candidate): string => {
  const names = candidate.searchText ?? candidate.label;
  // The English name leads, so the label is still the last of the names.
  // A row matched by nothing (`searchText: ""`) stays so.
  return candidate.english === undefined || candidate.searchText === ""
    ? names
    : `${candidate.english}\n${names}`;
};

const unranked = <T>(item: T): Ranked<T> => ({
  item,
  score: 0,
  positions: [],
});

interface Scored<T extends Candidate> {
  readonly r: Ranked<T>;
  readonly length: number;
  readonly index: number;
}

/** Whether `a` comes before `b` among ranked rows (the index breaks the last tie). */
function better<T extends Candidate>(a: Scored<T>, b: Scored<T>): number {
  return (
    b.r.score - a.r.score ||
    (a.r.item.worktree === true ? 1 : 0) -
      (b.r.item.worktree === true ? 1 : 0) ||
    a.length - b.length ||
    a.index - b.index
  );
}

function scored<T extends Candidate>(
  query: string,
  items: readonly T[],
): Scored<T>[] {
  const out: Scored<T>[] = [];
  items.forEach((item, index) => {
    const text = textOf(item);
    const m = fuzzyMatch(query, text, { path: true });
    if (m) {
      out.push({
        r: { item, score: m.score, positions: m.positions },
        length: text.length,
        index,
      });
    }
  });
  return out.sort(better);
}

/** Nothing typed: the order given, a worktree after the checkouts. */
function given<T extends Candidate>(items: readonly T[]): Ranked<T>[] {
  if (!items.some((item) => item.worktree === true)) return items.map(unranked);
  return [
    ...items.filter((item) => item.worktree !== true),
    ...items.filter((item) => item.worktree === true),
  ].map(unranked);
}

function rank<T extends Candidate>(
  query: string,
  items: readonly T[],
  ordered: boolean,
): Ranked<T>[] {
  if (ordered) return items.map(unranked);
  if (query.trim() === "") return given(items);
  return scored(query, items).map((s) => s.r);
}

/** The rows in the order drawn (see the module's comment). */
function drawn<T extends Candidate>(
  query: string,
  ranked: readonly Ranked<T>[],
  pinned: readonly T[],
): Ranked<T>[] {
  const ordered =
    query.length > 0
      ? [...ranked, ...pinned.map(unranked)]
      : [
          ...pinned.filter((item) => item.needsQuery !== true).map(unranked),
          ...ranked,
        ];
  if (!ordered.some((r) => r.item.open === true || r.item.creates === true))
    return ordered;
  return [
    ...ordered.filter((r) => r.item.open === true),
    ...ordered.filter((r) => r.item.open !== true && r.item.creates !== true),
    ...ordered.filter((r) => r.item.creates === true),
  ];
}

/** The state with `ranked` (and so the rows) changed: the chosen row kept where it now is. */
function withRanked<T extends Candidate>(
  state: PickerState<T>,
  ranked: readonly Ranked<T>[],
  fields: Partial<PickerState<T>> = {},
): PickerState<T> {
  const next = { ...state, ...fields, ranked };
  const rows = drawn(next.query, ranked, next.pinned);
  if (next.chosen !== undefined) {
    const at = rows.findIndex((r) => r.item.id === next.chosen);
    if (at >= 0) return { ...next, rows, active: at };
  }
  return { ...next, rows, active: 0, chosen: undefined };
}

export function openPicker<T extends Candidate>(
  items: readonly T[],
  options: {
    readonly query?: string;
    readonly pinned?: readonly T[];
    readonly ordered?: boolean;
    /** The row to start on (a picker resumed as it was). */
    readonly chosen?: string;
  } = {},
): PickerState<T> {
  const query = options.query ?? "";
  const ordered = options.ordered === true;
  const base: PickerState<T> = {
    query,
    items,
    pinned: options.pinned ?? [],
    ordered,
    ranked: [],
    rankedFor: query,
    rows: [],
    active: 0,
    ...(options.chosen === undefined ? {} : { chosen: options.chosen }),
  };
  return withRanked(base, rank(query, items, ordered));
}

/** Candidates came: ranked by themselves and merged into the ranking. */
export function addItems<T extends Candidate>(
  state: PickerState<T>,
  batch: readonly T[],
): PickerState<T> {
  if (batch.length === 0) return state;
  const items = [...state.items, ...batch];
  if (state.ordered) {
    return withRanked(state, [...state.ranked, ...batch.map(unranked)], {
      items,
    });
  }
  if (state.query.trim() === "")
    return withRanked(state, given(items), { items });
  // Merge two lists, each best first; the earlier wins a tie (as given).
  const fresh = scored(state.query, batch);
  const old: Scored<T>[] = state.ranked.map((r, index) => ({
    r,
    length: textOf(r.item).length,
    index,
  }));
  const ranked: Ranked<T>[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < fresh.length) {
    if (
      j >= fresh.length ||
      (i < old.length &&
        better({ ...old[i], index: 0 }, { ...fresh[j], index: 1 }) < 0)
    ) {
      ranked.push(old[i++].r);
    } else {
      ranked.push(fresh[j++].r);
    }
  }
  return withRanked(state, ranked, { items });
}

/**
 * The candidates are now `items`: those added to the end of the last ones
 * (a search's batches) are merged as `addItems` does; any other change is
 * ranked again.
 */
export function setItems<T extends Candidate>(
  state: PickerState<T>,
  items: readonly T[],
): PickerState<T> {
  if (items === state.items) return state;
  const old = state.items;
  if (
    old.length > 0 &&
    items.length >= old.length &&
    items[0] === old[0] &&
    items[old.length - 1] === old[old.length - 1]
  ) {
    return items.length === old.length
      ? { ...state, items }
      : addItems(state, items.slice(old.length));
  }
  return withRanked(state, rank(state.query, items, state.ordered), {
    items,
    rankedFor: state.query,
  });
}

export function setPinned<T extends Candidate>(
  state: PickerState<T>,
  pinned: readonly T[],
): PickerState<T> {
  if (pinned === state.pinned) return state;
  return withRanked(state, state.ranked, { pinned });
}

/** The query changed: ranked again (only what the last query kept, when it extends it). */
export function setQuery<T extends Candidate>(
  state: PickerState<T>,
  query: string,
): PickerState<T> {
  if (query === state.query) return state;
  const reset = { query, chosen: undefined };
  if (state.ordered) return withRanked(state, state.ranked, reset);
  const refine =
    state.rankedFor.trim() !== "" &&
    query.startsWith(state.rankedFor) &&
    !/\s$/u.test(state.rankedFor);
  const from = refine ? state.ranked.map((r) => r.item) : state.items;
  return withRanked(state, rank(query, from, false), {
    ...reset,
    rankedFor: query,
  });
}

/**
 * Move the selection by `by` rows: one row wraps round either end (the
 * arrows), more stops at it (a page).
 */
export function moveSelection<T extends Candidate>(
  state: PickerState<T>,
  by: number,
): PickerState<T> {
  const count = state.rows.length;
  if (count === 0) return state;
  const active =
    Math.abs(by) === 1
      ? (state.active + by + count) % count
      : Math.max(0, Math.min(count - 1, state.active + by));
  return selectRow(state, active);
}

/** Select row `index` (a pointer on it, a click). */
export function selectRow<T extends Candidate>(
  state: PickerState<T>,
  index: number,
): PickerState<T> {
  const row = state.rows[index];
  if (row === undefined) return state;
  return { ...state, active: index, chosen: row.item.id };
}

export function activeRow<T extends Candidate>(
  state: PickerState<T>,
): T | undefined {
  return state.rows[state.active]?.item;
}
