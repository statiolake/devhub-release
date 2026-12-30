/**
 * How well a candidate matches what was typed, and at which characters: the
 * one scorer, whose rules are `docs/native-picker.md`, "One list". Of every
 * way a term matches, the best scoring is taken (fzf's v2). A term with an
 * upper-case letter matches case sensitively, any other ignores case.
 *
 * Positions are UTF-16 indices into the whole name, ascending, also of a term
 * matched within its basename.
 */

import { hasLetter } from "./letters.js";
import { foldCase } from "./find.js";
import { baseName } from "./pathNames.js";

export interface FuzzyMatch {
  readonly score: number;
  readonly positions: readonly number[];
}

export interface FuzzyOptions {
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
/** A term that is the whole of what it is matched in outranks every one that is a part. */
const BONUS_WHOLE = 1000;

const NONE = -1e9;

export type MatchedNames = ReadonlyMap<string, readonly number[]>;

/** How well a thing of several names matches, and where in which of them. */
export interface NamesMatch {
  readonly score: number;
  readonly positions: MatchedNames;
}

export function matchNames(
  query: string,
  names: readonly string[],
  options: FuzzyOptions = {},
): NamesMatch | undefined {
  const positions = new Map<string, readonly number[]>();
  let score = 0;
  for (const term of query.split(/\s+/u)) {
    if (term === "") continue;
    let best: FuzzyMatch | undefined;
    let of = "";
    for (const name of names) {
      const found = matchName(term, name, options);
      if (found && (best === undefined || found.score > best.score)) {
        best = found;
        of = name;
      }
    }
    if (!best) return undefined;
    score += best.score;
    positions.set(
      of,
      [...new Set([...(positions.get(of) ?? []), ...best.positions])].sort(
        (a, b) => a - b,
      ),
    );
  }
  return { score, positions };
}

/** `matchNames` of a thing of one name. */
export function fuzzyMatch(
  query: string,
  candidate: string,
  options: FuzzyOptions = {},
): FuzzyMatch | undefined {
  const found = matchNames(query, [candidate], options);
  return (
    found && {
      score: found.score,
      positions: found.positions.get(candidate) ?? [],
    }
  );
}

/** In its basename first when it is a path. */
function matchName(
  term: string,
  name: string,
  options: FuzzyOptions,
): FuzzyMatch | undefined {
  const exact = term !== term.toLowerCase();
  const matchFrom = (start: number, bonus: number): FuzzyMatch | undefined => {
    const found = matchTerm(term, name, start, exact);
    if (found === undefined) return undefined;
    const whole = term.length === name.length - start ? BONUS_WHOLE : 0;
    return {
      score: found.score + bonus + whole,
      positions: found.positions,
    };
  };
  const inBase =
    options.path === true
      ? matchFrom(name.lastIndexOf("/") + 1, BONUS_BASENAME)
      : undefined;
  return inBase ?? matchFrom(0, 0);
}

/**
 * What a candidate is matched by (`docs/native-picker.md`, "One list"). A name
 * that is already another's last path component, or said twice, is left out.
 */
export function searchNames(names: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (const name of names) {
    if (name === "" || kept.includes(name)) continue;
    if (kept.some((one) => baseName(one) === name)) continue;
    kept.push(name);
  }
  return kept;
}

export interface Ranked<T> extends NamesMatch {
  readonly item: T;
}

// ---- one term ---------------------------------------------------------------------

function isUpper(c: string): boolean {
  return c !== c.toLowerCase() && c === c.toUpperCase();
}

function isLower(c: string): boolean {
  return c !== c.toUpperCase() && c === c.toLowerCase();
}

/** `start`: where the region matched in begins. */
function bonusAt(text: string, i: number, start: number): number {
  if (i === start) return BONUS_START;
  const prev = text[i - 1];
  const here = text[i];
  if (prev === "/" || prev === "\\") return BONUS_SEGMENT;
  if (!hasLetter(prev)) return hasLetter(here) ? BONUS_BOUNDARY : 0;
  if (isLower(prev) && isUpper(here)) return BONUS_CAMEL;
  if (!/\p{N}/u.test(prev) && /\p{N}/u.test(here)) return BONUS_CAMEL;
  return 0;
}

/**
 * A dynamic programme over (term character, text position), each cell the best
 * score with that term character at that position.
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
    t.push(exact ? text[i] : foldCase(text[i]));
  }
  const p = exact ? [...term] : [...term].map(foldCase);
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
