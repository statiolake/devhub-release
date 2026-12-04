/**
 * What a `codeView`'s and an inline `diffView`'s gutter and keys need (XT9,
 * `docs/editor-extensions.md` "Code in a page"), pure, over the merged
 * lines of `model/lineDiff.ts`. The view's line `n` is `lines[n - 1]`; a
 * part's line on a side (a mark, a thread, the composer) is found by
 * `viewLineOf`. XV1's read-only Vim moves over these lines, and hands an
 * action the cursor in them with both numbers.
 */

import { type MergedLine, splitLines } from "../../../model/lineDiff";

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
