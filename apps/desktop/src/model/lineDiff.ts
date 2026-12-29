/**
 * A line diff, pure: the merged model of two texts — unchanged, removed and
 * added lines in order, each with its number on the old side and on the
 * new — and the unified diff a conversation draws from it. The one line
 * diff DevHub has: an extension page's `diffView`
 * (`editor/page/extensionPage/diffModel.ts`) and an Agent's file change made
 * from a tool call's input (`main/agent/conversation`) both read it.
 *
 * The line diff is Myers' (the shortest edit script), the common head and
 * tail taken first; within a change the removed lines come before the added
 * ones, as `git diff` shows them.
 */

export type MergedKind = "same" | "removed" | "added";

export interface MergedLine {
  readonly text: string;
  readonly kind: MergedKind;
  /** The line's number on the old side (none for an added line). */
  readonly old?: number;
  /** On the new side (none for a removed line). */
  readonly new?: number;
}

/** A text's lines: `\n` or `\r\n` ends one, and a last line ending is not a line of its own. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The merged lines of a diff from `oldText` to `newText`. */
export function mergeDiff(oldText: string, newText: string): MergedLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const out: MergedLine[] = [];
  const { head, tail } = sharedEnds(a, b);
  for (let i = 0; i < head; i += 1) {
    out.push({ text: a[i] ?? "", kind: "same", old: i + 1, new: i + 1 });
  }
  const middle = editScript(
    a.slice(head, a.length - tail),
    b.slice(head, b.length - tail),
    MOST_EDITS_DRAWN,
  );
  let removed: MergedLine[] = [];
  let added: MergedLine[] = [];
  const flush = () => {
    out.push(...removed, ...added);
    removed = [];
    added = [];
  };
  for (const op of middle) {
    if (op.kind === "same") {
      flush();
      out.push({
        text: a[head + op.a] ?? "",
        kind: "same",
        old: head + op.a + 1,
        new: head + op.b + 1,
      });
    } else if (op.kind === "removed") {
      removed.push({
        text: a[head + op.a] ?? "",
        kind: "removed",
        old: head + op.a + 1,
      });
    } else {
      added.push({
        text: b[head + op.b] ?? "",
        kind: "added",
        new: head + op.b + 1,
      });
    }
  }
  flush();
  for (let i = 0; i < tail; i += 1) {
    const ai = a.length - tail + i;
    const bi = b.length - tail + i;
    out.push({ text: a[ai] ?? "", kind: "same", old: ai + 1, new: bi + 1 });
  }
  return out;
}

/** How many lines (or other items; of a text, characters) two lists share at their head, and at their tail. */
export function sharedEnds<T>(
  a: ArrayLike<T>,
  b: ArrayLike<T>,
): { readonly head: number; readonly tail: number } {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  return { head, tail };
}

/** One stretch of lines that differs. */
export interface LineChange {
  /** Its first line on the new side; with no line there, the line it is under (0: above the first). */
  readonly start: number;
  /** How many lines it is on the new side; none: lines were only removed. */
  readonly count: number;
  /** The old side's lines. */
  readonly was: readonly string[];
}

/** The most lines added and removed that are looked for one by one (`editScript`) as the person types. */
const MOST_EDITS = 1_000;

/** The same for a diff drawn once: the search takes memory by the square of it, 36 MB here. */
const MOST_EDITS_DRAWN = 3_000;

/**
 * Where the lines `b` differ from the lines `a`, in order. Past `most` lines
 * added and removed, what is between their shared ends is one change.
 */
export function lineChanges(
  a: readonly string[],
  b: readonly string[],
  most = MOST_EDITS,
): LineChange[] {
  const { head, tail } = sharedEnds(a, b);
  const was = a.slice(head, a.length - tail);
  const now = b.slice(head, b.length - tail);
  if (was.length === 0 && now.length === 0) return [];
  const change = (
    from: number,
    count: number,
    old: readonly string[],
  ): LineChange => ({
    start: count === 0 ? from : from + 1,
    count,
    was: old,
  });
  const out: LineChange[] = [];
  let at = head;
  let count = 0;
  let old: string[] = [];
  const flush = () => {
    if (count > 0 || old.length > 0) out.push(change(at, count, old));
    at += count;
    count = 0;
    old = [];
  };
  for (const op of editScript(was, now, most)) {
    if (op.kind === "same") {
      flush();
      at += 1;
    } else if (op.kind === "added") count += 1;
    else old.push(was[op.a]!);
  }
  flush();
  return out;
}

type Op =
  | { readonly kind: "same"; readonly a: number; readonly b: number }
  | { readonly kind: "removed"; readonly a: number }
  | { readonly kind: "added"; readonly b: number };

/**
 * Myers' O((N+M)D) shortest edit script from `a` to `b`, in order. One that
 * takes more than `most` lines added and removed is all of `a` removed and all
 * of `b` added, as it is where either has no lines.
 */
function editScript(
  a: readonly string[],
  b: readonly string[],
  most: number,
): Op[] {
  const n = a.length;
  const m = b.length;
  const whole = (): Op[] => [
    ...a.map((_, at) => ({ kind: "removed" as const, a: at })),
    ...b.map((_, at) => ({ kind: "added" as const, b: at })),
  ];
  if (n === 0 || m === 0) return whole();
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d += 1) {
    if (d > most) return whole();
    // What this round can read of the ones before: `k` from -d-1 to d+1.
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  // Back from (n, m) through each round's furthest points.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const before = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && before[d + k]! < before[d + k + 2]!);
    const prevK = down ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : before[d + 1 + prevK]!;
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ kind: "same", a: x, b: y });
    }
    if (d === 0) break;
    if (down) {
      y -= 1;
      ops.push({ kind: "added", b: y });
    } else {
      x -= 1;
      ops.push({ kind: "removed", a: x });
    }
  }
  return ops.reverse();
}

/** How many unchanged lines stand around a change in a hunk, as `git diff`'s default. */
export const HUNK_CONTEXT = 3;

/** One place two texts differ, as a unified diff says it. */
export interface DiffHunk {
  /** Where it is in both texts: `@@ -3,7 +3,8 @@`. */
  readonly header: string;
  /** Its body: ` ` unchanged, `-` removed, `+` added. */
  readonly lines: readonly string[];
}

/**
 * The hunks of a diff from `oldText` to `newText`: every change with up to
 * `context` unchanged lines either side, two changes closer than twice that
 * in one hunk. Two equal texts have none.
 */
export function diffHunks(
  oldText: string,
  newText: string,
  context: number = HUNK_CONTEXT,
): DiffHunk[] {
  const lines = mergeDiff(oldText, newText);
  const changed = lines.flatMap((line, at) =>
    line.kind === "same" ? [] : [at],
  );
  const hunks: DiffHunk[] = [];
  let at = 0;
  while (at < changed.length) {
    const from = Math.max(0, changed[at]! - context);
    let last = changed[at]!;
    while (at + 1 < changed.length && changed[at + 1]! - last <= 2 * context) {
      at += 1;
      last = changed[at]!;
    }
    const to = Math.min(lines.length, last + context + 1);
    const before = lines.slice(0, from);
    const hunk = lines.slice(from, to);
    hunks.push({
      header: `@@ -${span(before, hunk, "added")} +${span(before, hunk, "removed")} @@`,
      lines: hunk.map(
        (line) =>
          `${line.kind === "same" ? " " : line.kind === "removed" ? "-" : "+"}${line.text}`,
      ),
    });
    at += 1;
  }
  return hunks;
}

/** Where `hunk` is on the side that has no `absent` lines: its first line and how many, the line before it when none. */
function span(
  before: readonly MergedLine[],
  hunk: readonly MergedLine[],
  absent: MergedKind,
): string {
  const count = (lines: readonly MergedLine[]) =>
    lines.filter((line) => line.kind !== absent).length;
  const many = count(hunk);
  return `${String(count(before) + (many === 0 ? 0 : 1))},${String(many)}`;
}
