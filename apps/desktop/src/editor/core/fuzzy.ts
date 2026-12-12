/**
 * The pickers' fuzzy matcher (`docs/editor-tasks.md` P1): does a query
 * match a candidate, how well, and at which characters. Pure; the page's
 * picker (`page/picker/`) ranks and draws with it.
 *
 * - **Terms**: the query is split at blanks, and every term must match
 *   (`fo ba` finds `foo/bar.ts`); the score is the terms' sum and the
 *   positions their union.
 * - **Smart case**: a term with an upper-case letter matches case
 *   sensitively, any other ignores case (as `editor.smart_case` and fzf do).
 * - **A term** matches as a subsequence of the candidate. Of every way it
 *   does, the best scoring is taken (fzf's v2: a match scores, a gap costs,
 *   a character at the start of a word, after `/` or a separator, or at a
 *   camelCase hump earns a bonus, as do consecutive characters).
 * - **Path-aware** (`path: true`): a term that matches within the basename
 *   alone is matched there, and scores above any match that needs the
 *   folders (VS Code's Quick Open puts a basename match first). The
 *   positions are still indices into the whole candidate.
 *
 * Positions are UTF-16 indices into the candidate, ascending.
 */

export interface FuzzyMatch {
  readonly score: number;
  /** The candidate's matched characters, ascending UTF-16 indices. */
  readonly positions: readonly number[];
}

export interface FuzzyOptions {
  /** The candidate is a path: basename matches first. */
  readonly path?: boolean;
}

const SCORE_MATCH = 16;
const GAP_START = 3;
const GAP_EXTENSION = 1;
const BONUS_BOUNDARY = 8;
/** After a `/`: a path segment starts. */
const BONUS_SEGMENT = 9;
/** The candidate's (or the basename's) first character. */
const BONUS_START = 10;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = GAP_START + GAP_EXTENSION;
const FIRST_CHAR_MULTIPLIER = 2;
/** A term matched in the basename alone outranks every match that is not. */
const BONUS_BASENAME = 1000;

const NONE = -1e9;

/** Whether `query` matches `candidate`: its score and positions, or `undefined`. */
export function fuzzyMatch(
  query: string,
  candidate: string,
  options: FuzzyOptions = {},
): FuzzyMatch | undefined {
  const terms = query.split(/\s+/u).filter((t) => t !== "");
  if (terms.length === 0) return { score: 0, positions: [] };
  const base = options.path === true ? candidate.lastIndexOf("/") + 1 : 0;
  let score = 0;
  const positions = new Set<number>();
  for (const term of terms) {
    const exact = term !== term.toLowerCase();
    let found =
      options.path === true
        ? matchTerm(term, candidate, base, exact)
        : undefined;
    if (found) {
      found = {
        score: found.score + BONUS_BASENAME,
        positions: found.positions,
      };
    } else {
      found = matchTerm(term, candidate, 0, exact);
    }
    if (!found) return undefined;
    score += found.score;
    for (const p of found.positions) positions.add(p);
  }
  return { score, positions: [...positions].sort((a, b) => a - b) };
}

/** One candidate the picker ranks: its text and what it stands for. */
export interface Ranked<T> {
  readonly item: T;
  readonly score: number;
  readonly positions: readonly number[];
}

/**
 * The items `query` matches, best first: by score, then the shorter text,
 * then the order given (an empty query keeps the order given).
 */
export function fuzzyFilter<T>(
  query: string,
  items: readonly T[],
  text: (item: T) => string,
  options: FuzzyOptions = {},
): Ranked<T>[] {
  if (query.trim() === "") {
    return items.map((item) => ({ item, score: 0, positions: [] }));
  }
  const ranked: { r: Ranked<T>; length: number; index: number }[] = [];
  items.forEach((item, index) => {
    const t = text(item);
    const m = fuzzyMatch(query, t, options);
    if (m) {
      ranked.push({
        r: { item, score: m.score, positions: m.positions },
        length: t.length,
        index,
      });
    }
  });
  ranked.sort(
    (a, b) => b.r.score - a.r.score || a.length - b.length || a.index - b.index,
  );
  return ranked.map((x) => x.r);
}

// ---- one term ---------------------------------------------------------------------

function isUpper(c: string): boolean {
  return c !== c.toLowerCase() && c === c.toUpperCase();
}

function isLower(c: string): boolean {
  return c !== c.toUpperCase() && c === c.toLowerCase();
}

const WORD = /[\p{L}\p{N}]/u;

/** The bonus for a match at `i` of `text`, whose region starts at `start`. */
function bonusAt(text: string, i: number, start: number): number {
  if (i === start) return BONUS_START;
  const prev = text[i - 1];
  const here = text[i];
  if (prev === "/" || prev === "\\") return BONUS_SEGMENT;
  if (!WORD.test(prev)) return WORD.test(here) ? BONUS_BOUNDARY : 0;
  if (isLower(prev) && isUpper(here)) return BONUS_CAMEL;
  if (!/\p{N}/u.test(prev) && /\p{N}/u.test(here)) return BONUS_CAMEL;
  return 0;
}

const fold = (c: string): string => {
  const lower = c.toLowerCase();
  return lower.length === 1 ? lower : c;
};

/**
 * The best match of `term` in `text` from `start` on: a dynamic programme
 * over (term character, text position), each cell the best score with that
 * term character at that position, a gap costing `GAP_START` and then
 * `GAP_EXTENSION` a character.
 */
function matchTerm(
  term: string,
  text: string,
  start: number,
  exact: boolean,
): FuzzyMatch | undefined {
  const m = term.length;
  const n = text.length - start;
  if (m > n) return undefined;
  const t: string[] = [];
  for (let i = start; i < text.length; i++) {
    t.push(exact ? text[i] : fold(text[i]));
  }
  const p = exact ? [...term] : [...term].map(fold);
  if (p.length !== m) return undefined;
  // A quick subsequence check first: most candidates fail here.
  {
    let j = 0;
    for (let i = 0; i < n && j < m; i++) if (t[i] === p[j]) j++;
    if (j < m) return undefined;
  }
  const bonus = new Array<number>(n);
  for (let i = 0; i < n; i++) bonus[i] = bonusAt(text, start + i, start);
  // score[j][i]: p[j] matched at t[i]; from[j][i]: where p[j-1] was.
  const score: Float64Array[] = [];
  const from: Int32Array[] = [];
  /** The bonus a run of consecutive matches carries (its first character's). */
  const run: Float64Array[] = [];
  for (let j = 0; j < m; j++) {
    const row = new Float64Array(n).fill(NONE);
    const back = new Int32Array(n).fill(-1);
    const runRow = new Float64Array(n);
    const prev = j > 0 ? score[j - 1] : undefined;
    const prevRun = j > 0 ? run[j - 1] : undefined;
    // The best of prev[k] - gap(i - k - 1) for k < i - 1, carried along i.
    let gapBest = NONE;
    let gapFrom = -1;
    for (let i = 0; i < n; i++) {
      if (prev && i >= 2) {
        // k = i - 2 joins with a gap of one; the others' gaps grow by one.
        gapBest -= GAP_EXTENSION;
        const k = i - 2;
        const opened = prev[k] - GAP_START;
        if (opened > gapBest) {
          gapBest = opened;
          gapFrom = k;
        }
      }
      if (t[i] !== p[j]) continue;
      if (!prev) {
        row[i] = SCORE_MATCH + bonus[i] * FIRST_CHAR_MULTIPLIER;
        runRow[i] = bonus[i];
        continue;
      }
      let best = NONE;
      let bestFrom = -1;
      let bestRun = bonus[i];
      if (i >= 1 && prev[i - 1] > NONE / 2 && prevRun) {
        const carried = Math.max(prevRun[i - 1], BONUS_CONSECUTIVE, bonus[i]);
        best = prev[i - 1] + SCORE_MATCH + carried;
        bestFrom = i - 1;
        bestRun = carried;
      }
      if (gapBest > NONE / 2) {
        const gapped = gapBest + SCORE_MATCH + bonus[i];
        if (gapped > best) {
          best = gapped;
          bestFrom = gapFrom;
          bestRun = bonus[i];
        }
      }
      if (bestFrom < 0) continue;
      row[i] = best;
      back[i] = bestFrom;
      runRow[i] = bestRun;
    }
    score.push(row);
    from.push(back);
    run.push(runRow);
  }
  const last = score[m - 1];
  let end = -1;
  for (let i = 0; i < n; i++) {
    if (last[i] > NONE / 2 && (end < 0 || last[i] > last[end])) end = i;
  }
  if (end < 0) return undefined;
  const positions = new Array<number>(m);
  let i = end;
  for (let j = m - 1; j >= 0; j--) {
    positions[j] = start + i;
    i = from[j][i];
  }
  return { score: last[end], positions };
}
