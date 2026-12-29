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
 *   candidate's names (`searchNames`). Rows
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
 *   is; then a row naming something already open (`open`) leads them all,
 *   the rows of a source the list only adds (`below`: a Workspace's files,
 *   under what else there is to open) come after the others, and a row that
 *   makes a branch (`creates`) trails them all. A row that `needsQuery` is
 *   there only once something is typed. Finds with a `within` are then
 *   gathered under it, the gathering of the best row first. The `place`
 *   itself, found by its own name, leads its gathering.
 * - **The selection** is the first row until the person moves it; then it
 *   stays on the row they moved to while candidates come and go (or on the
 *   first row, when that one went), and a new query puts it back on the
 *   first. The arrows wrap; a page stops at either end.
 */

import { clamp } from "./clamp.js";
import { matchNames, type MatchedNames, type Ranked } from "./fuzzy.js";

/** Said while the files a picker finds in are being listed. */
export const LISTING_FILES = "ファイルの一覧を読み込み中…";

export type { Ranked } from "./fuzzy.js";

/** What the pipeline reads of a row. */
export interface Candidate {
  readonly id: string;
  readonly label: string;
  /** What the query matches: its names (`searchNames`). The label, when a row is only its name. */
  readonly names?: readonly string[];
  /**
   * The label in English, for a row whose label is DevHub's own words (a
   * command, an action; never data such as a file or a branch): the row's
   * second line, and matched as the label is.
   */
  readonly english?: string;
  /**
   * A git worktree: after the checkout it was cut from, among rows the query
   * scores the same. The checkout a person keeps is the one they usually mean;
   * a worktree the query matches better still leads.
   */
  readonly worktree?: boolean;
  /**
   * Names something already open (a Workspace on the Sidebar): leads every
   * other row. Going to what is there comes before opening something new, so
   * a folder open on another machine is never outranked by a local one of the
   * same name that choosing would open beside it.
   */
  readonly open?: boolean;
  /** Of a source the list only adds (a Workspace's files): beneath every other row but one that `creates`. */
  readonly below?: boolean;
  /**
   * Makes a branch: trails every other row. Its name is the very one typed,
   * so ranked it would lead, and be what Return takes: "type a little, press
   * Return" would cut a branch nobody asked for.
   */
  readonly creates?: boolean;
  /**
   * The heading it stands under while nothing is typed, in a list whose
   * rows come in groups (the caller gives a group's rows together). A query
   * ranks the rows across the groups, so then there are no headings.
   */
  readonly group?: string;
  /**
   * The heading it stands under once something is typed, in a list whose
   * finds are gathered by where they are (a Workspace's tabs and Agents): in
   * the one ranking, each gathering where its best row is.
   */
  readonly within?: string;
  /**
   * It is what its `within` names: it leads its gathering while its own name
   * begins with what is typed, whatever in it matches as well.
   */
  readonly place?: boolean;
  /**
   * Offered once something is typed: a pinned row that means what was typed
   * (with an empty field it could only fail, and it would be the row Return
   * takes), or a row of more than a list says unasked.
   */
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

/** How a list's things are read by the one order. */
export interface ListReader<T> {
  /** What is matched. */
  readonly names: (item: T) => readonly string[];
  /** What is measured, where what is matched is not one name. */
  readonly name?: (item: T) => string;
  /** `plain` when not given. */
  readonly standing?: (item: T) => keyof typeof STANDING;
}

/** A thing the query matched, and what places it among those it matched. */
export interface Matched<T> {
  readonly r: Ranked<T>;
  readonly standing: number;
  readonly length: number;
}

/** Whether `a` comes before `b`; 0: as given (every sort here is stable). */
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

/** Whether a list's field asks for nothing: empty, or blanks only. */
export const nothingTyped = (query: string): boolean => query.trim() === "";

/** The `items` that `query` matches, as given; every one while nothing is typed. */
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
 * Best first: the one order of every list under a typed field (a picker's
 * rows, a composer's commands, the command line's completion and its rows).
 * Of two that match as well, by `STANDING`, then the shorter, then as given;
 * with nothing typed, as given.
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

/** Nothing typed: the order given, a worktree after the checkouts. */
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

/** Which of the list's four parts a row is drawn in, from the top. */
function tierOf(item: Candidate): number {
  if (item.open === true) return 0;
  if (item.creates === true) return 3;
  return item.below === true ? 2 : 1;
}

/** Whether `item` is a place whose own name begins with what is typed. */
function isNamed(item: Candidate, query: string): boolean {
  return (
    item.place === true &&
    item.label.toLowerCase().startsWith(query.trim().toLowerCase())
  );
}

/** The rows in the order drawn (see the module's comment). */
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

/** The query changed: ranked again (only what the last query kept, when it extends it). */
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

/** Move the selection by `by` rows (`movedTo`). */
export function moveSelection<T extends Candidate>(
  state: PickerState<T>,
  by: number,
): PickerState<T> {
  return selectRow(state, movedTo(state.active, state.rows.length, by));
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

/** The heading over row `index`, on the first row under it: its group's while nothing is typed, else where it was found. */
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

/** Whether `items` is `old` with more after it: its ends are where they were. */
export function isGrown<T>(old: readonly T[], items: readonly T[]): boolean {
  return (
    old.length > 0 &&
    items.length >= old.length &&
    items[0] === old[0] &&
    items[old.length - 1] === old[old.length - 1]
  );
}
