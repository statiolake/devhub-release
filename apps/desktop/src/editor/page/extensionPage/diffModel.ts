/**
 * What a `codeView` and an inline `diffView` show (XT9,
 * `docs/editor-extensions.md` "Code in a page"), pure: the lines and, for a
 * diff, the merged model — unchanged, removed and added lines in order, each
 * with its number on the old side and on the new. The view's line `n` is
 * `lines[n - 1]`; a part's line on a side (a mark, a thread, the composer)
 * is found by `viewLineOf`. XV1's read-only Vim moves over these lines, and
 * hands an action the cursor in them with both numbers.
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
  for (let i = 0; i < head; i += 1) {
    out.push({ text: a[i] ?? "", kind: "same", old: i + 1, new: i + 1 });
  }
  const middle = editScript(
    a.slice(head, a.length - tail),
    b.slice(head, b.length - tail),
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

type Op =
  | { readonly kind: "same"; readonly a: number; readonly b: number }
  | { readonly kind: "removed"; readonly a: number }
  | { readonly kind: "added"; readonly b: number };

/** Myers' O((N+M)D) shortest edit script from `a` to `b`, in order. */
function editScript(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = n === 0 && m === 0;
  for (let d = 0; d <= max && !found; d += 1) {
    trace.push(v.slice());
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
    const down =
      k === -d ||
      (k !== d && before[offset + k - 1]! < before[offset + k + 1]!);
    const prevK = down ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : before[offset + prevK]!;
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

/**
 * The view's line (one-based) of a part's line on a side: an unchanged
 * line is on both. A line on neither: none.
 */
export function viewLineOf(
  lines: readonly MergedLine[],
  line: number,
  side: "old" | "new",
): number | undefined {
  const at = lines.findIndex((one) => one[side] === line);
  return at < 0 ? undefined : at + 1;
}

/** The gutter's label of a merged line: both numbers, each right-aligned in `width`. */
export function bothNumbers(
  line: MergedLine | undefined,
  width: number,
): string {
  const one = (n: number | undefined) =>
    (n === undefined ? "" : String(n)).padStart(width, " ");
  return `${one(line?.old)} ${one(line?.new)}`;
}

/** How wide the gutter's numbers are: the widest on either side. */
export function numberWidth(lines: readonly MergedLine[]): number {
  let most = 1;
  for (const line of lines) {
    most = Math.max(most, line.old ?? 0, line.new ?? 0);
  }
  return String(most).length;
}

/** A `codeView`'s text: all of it, or `lines` of it, and the file's number of its first line. */
export function codeText(
  text: string,
  lines: { readonly from: number; readonly to: number } | undefined,
): { readonly text: string; readonly first: number } {
  if (lines === undefined) return { text, first: 1 };
  const all = splitLines(text);
  const from = Math.max(1, Math.min(lines.from, all.length));
  const to = Math.max(from, Math.min(lines.to, all.length));
  return { text: all.slice(from - 1, to).join("\n"), first: from };
}
