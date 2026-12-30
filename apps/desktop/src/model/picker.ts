/**
 * The one picker's candidates, pure (`docs/native-picker.md`, "One list"): what
 * is listed, the query, the ranking, the order rows are drawn in and which one
 * is selected. `shell/components/shell/Picker.tsx` draws it and feeds it the
 * keys.
 */

import { clamp } from "./clamp.js";
import { matchNames, type MatchedNames, type Ranked } from "./fuzzy.js";

export const LISTING_FILES = "ファイルの一覧を読み込み中…";

export type { Ranked } from "./fuzzy.js";

export interface Candidate {
  readonly id: string;
  readonly label: string;
  readonly names?: readonly string[];
  /**
   * The label in English, for a row whose label is DevHub's own words (a
   * command, an action; never data such as a file or a branch): matched as the
   * label is, never drawn.
   */
  readonly english?: string;
  /**
   * A git worktree: ranked after a checkout, which is the one a person usually
   * means.
   */
  readonly worktree?: boolean;
  /**
   * Names something already open (a Workspace on the Sidebar). It leads every
   * other row, so a folder open on another machine is never outranked by a
   * local one of the same name, which choosing would open beside it.
   */
  readonly open?: boolean;
  readonly below?: boolean;
  /**
   * Makes a branch: trails every other row. Its name is the very one typed, so
   * ranked it would lead and be what Return takes: a branch nobody asked for.
   */
  readonly creates?: boolean;
  /**
   * The heading it stands under while nothing is typed. The caller gives a
   * group's rows together.
   */
  readonly group?: string;
  /** The heading it stands under once something is typed. */
  readonly within?: string;
  /** It is what its `within` names. */
  readonly place?: boolean;
  /**
   * Offered once something is typed. With an empty field a pinned row that
   * means what was typed could only fail, and it would be the row Return takes.
   */
  readonly needsQuery?: boolean;
}

export interface PickerState<T extends Candidate> {
  readonly query: string;
  readonly items: readonly T[];
  readonly pinned: readonly T[];
  readonly ordered: boolean;
  readonly ranked: readonly Ranked<T>[];
  readonly rankedFor: string;
  readonly rows: readonly Ranked<T>[];
  readonly active: number;
  /** The id of the row the person moved to. */
  readonly chosen?: string;
}

export const namesOf = ({
  label,
  names = [label],
  english,
}: Candidate): readonly string[] =>
  // The English name leads, so the label is still the last of the names.
  // A row matched by nothing (`names: []`) stays so.
  english === undefined || names.length === 0 ? names : [english, ...names];

const NOWHERE: MatchedNames = new Map();

const unranked = <T>(item: T): Ranked<T> => ({
  item,
  score: 0,
  positions: NOWHERE,
});

/**
 * What stands a thing before or after another that matches as well: one done
 * before comes first, and among its like as given (the newest first),
 * however long; a git worktree comes after what is none.
 */
const STANDING = { recent: -1, plain: 0, worktree: 1 } as const;

export interface ListReader<T> {
  readonly names: (item: T) => readonly string[];
  /** What is measured, where what is matched is not one name. */
  readonly name?: (item: T) => string;
  readonly standing?: (item: T) => keyof typeof STANDING;
}

export interface Matched<T> {
  readonly r: Ranked<T>;
  readonly standing: number;
  readonly length: number;
}

/** Negative where `a` comes first; 0 is as given, every sort here being stable. */
function better<T>(a: Matched<T>, b: Matched<T>): number {
  return (
    b.r.score - a.r.score || a.standing - b.standing || a.length - b.length
  );
}

function placed<T>(
  r: Ranked<T>,
  { names, name = (item) => names(item).join(" "), standing }: ListReader<T>,
): Matched<T> {
  const own = standing?.(r.item) ?? "plain";
  return {
    r,
    standing: STANDING[own],
    length: own === "recent" ? 0 : name(r.item).length,
  };
}

export const nothingTyped = (query: string): boolean => query.trim() === "";

/** The `items` that `query` matches, in the order given. */
export function matching<T>(
  query: string,
  items: readonly T[],
  read: ListReader<T>,
): Matched<T>[] {
  if (nothingTyped(query))
    return items.map((item) => ({ r: unranked(item), standing: 0, length: 0 }));
  return items.flatMap((item) => {
    const m = matchNames(query, read.names(item), { path: true });
    return m === undefined
      ? []
      : [placed({ item, score: m.score, positions: m.positions }, read)];
  });
}

/**
 * The one order of every list under a typed field: a picker's rows, a
 * composer's commands, the command line's completion and its rows.
 */
export function bestFirst<T>(matched: readonly Matched<T>[]): Ranked<T>[] {
  return [...matched].sort(better).map((one) => one.r);
}

/**
 * Where the highlight of `count` rows goes from row `at` (-1: none has it)
 * by `by`: one row wraps round either end (the arrows), more stops at it (a
 * page). In a list whose field is a place of its own above the first row
 * (`field`: the command line's), up from the first row is that, -1.
 */
export function movedTo(
  at: number,
  count: number,
  by: number,
  { field = false }: { readonly field?: boolean } = {},
): number {
  if (count === 0) return -1;
  const above = field ? -1 : count - 1;
  if (at < 0) return by > 0 ? Math.min(by, count) - 1 : above;
  const to = at + by;
  if (Math.abs(by) !== 1) return clamp(to, 0, count - 1);
  return to < 0 ? above : to % count;
}

const OF_CANDIDATES: ListReader<Candidate> = {
  names: namesOf,
  standing: (item) => (item.worktree === true ? "worktree" : "plain"),
};

function given<T extends Candidate>(items: readonly T[]): Ranked<T>[] {
  const unasked = items.filter((item) => item.needsQuery !== true);
  if (!unasked.some((item) => item.worktree === true))
    return unasked.map(unranked);
  return [
    ...unasked.filter((item) => item.worktree !== true),
    ...unasked.filter((item) => item.worktree === true),
  ].map(unranked);
}

function rank<T extends Candidate>(
  query: string,
  items: readonly T[],
  ordered: boolean,
): Ranked<T>[] {
  if (ordered) return items.map(unranked);
  if (nothingTyped(query)) return given(items);
  return bestFirst(matching(query, items, OF_CANDIDATES));
}

function tierOf(item: Candidate): number {
  if (item.open === true) return 0;
  if (item.creates === true) return 3;
  return item.below === true ? 2 : 1;
}

function isNamed(item: Candidate, query: string): boolean {
  return (
    item.place === true &&
    item.label.toLowerCase().startsWith(query.trim().toLowerCase())
  );
}

function drawn<T extends Candidate>(
  query: string,
  ranked: readonly Ranked<T>[],
  pinned: readonly T[],
): Ranked<T>[] {
  const ordered = nothingTyped(query)
    ? [
        ...pinned.filter((item) => item.needsQuery !== true).map(unranked),
        ...ranked,
      ]
    : [...ranked, ...pinned.map(unranked)];
  const tiers: Ranked<T>[][] = [[], [], [], []];
  for (const r of ordered) tiers[tierOf(r.item)].push(r);
  const all = tiers.flat();
  if (nothingTyped(query) || !all.some((r) => r.item.within !== undefined))
    return all;
  const gathered = new Map<string | undefined, Ranked<T>[]>();
  for (const r of all) {
    const beside = gathered.get(r.item.within);
    if (beside === undefined) gathered.set(r.item.within, [r]);
    else if (isNamed(r.item, query)) beside.unshift(r);
    else beside.push(r);
  }
  return [...gathered.values()].flat();
}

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
  options: Partial<
    Pick<PickerState<T>, "query" | "pinned" | "ordered" | "chosen">
  > = {},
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
  if (nothingTyped(state.query))
    return withRanked(state, given(items), { items });
  // Merge two lists, each best first; the earlier wins a tie (as given).
  const fresh = matching(state.query, batch, OF_CANDIDATES).sort(better);
  const old = state.ranked.map((r) => placed(r, OF_CANDIDATES));
  const ranked: Ranked<T>[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < fresh.length) {
    if (
      j >= fresh.length ||
      (i < old.length && better(old[i], fresh[j]) <= 0)
    ) {
      ranked.push(old[i++].r);
    } else {
      ranked.push(fresh[j++].r);
    }
  }
  return withRanked(state, ranked, { items });
}

export function setItems<T extends Candidate>(
  state: PickerState<T>,
  items: readonly T[],
): PickerState<T> {
  if (items === state.items) return state;
  const old = state.items;
  if (isGrown(old, items)) {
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

/**
 * A query that extends the last one ranks only what that one kept: every match
 * of `ab` is a match of `a`.
 */
export function setQuery<T extends Candidate>(
  state: PickerState<T>,
  query: string,
): PickerState<T> {
  if (query === state.query) return state;
  const reset = { query, chosen: undefined };
  if (state.ordered) return withRanked(state, state.ranked, reset);
  const refine =
    !nothingTyped(state.rankedFor) &&
    query.startsWith(state.rankedFor) &&
    !/\s$/u.test(state.rankedFor);
  const from = refine ? state.ranked.map((r) => r.item) : state.items;
  return withRanked(state, rank(query, from, false), {
    ...reset,
    rankedFor: query,
  });
}

export function moveSelection<T extends Candidate>(
  state: PickerState<T>,
  by: number,
): PickerState<T> {
  return selectRow(state, movedTo(state.active, state.rows.length, by));
}

export function selectRow<T extends Candidate>(
  state: PickerState<T>,
  index: number,
): PickerState<T> {
  const row = state.rows[index];
  if (row === undefined) return state;
  return { ...state, active: index, chosen: row.item.id };
}

export function headingAt<T extends Candidate>(
  state: PickerState<T>,
  index: number,
): string | undefined {
  const over = (row: Candidate | undefined) =>
    nothingTyped(state.query) ? row?.group : row?.within;
  const heading = over(state.rows[index]?.item);
  return heading === over(state.rows[index - 1]?.item) ? undefined : heading;
}

export function activeRow<T extends Candidate>(
  state: PickerState<T>,
): T | undefined {
  return state.rows[state.active]?.item;
}

/**
 * Whether `items` is `old` with more after it, told by where the ends of `old`
 * are.
 */
export function isGrown<T>(old: readonly T[], items: readonly T[]): boolean {
  return (
    old.length > 0 &&
    items.length >= old.length &&
    items[0] === old[0] &&
    items[old.length - 1] === old[old.length - 1]
  );
}
