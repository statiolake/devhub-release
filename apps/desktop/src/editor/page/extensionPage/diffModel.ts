/**
 * What a `codeView`'s and an inline `diffView`'s gutter and keys need (
 * `docs/extensions.md` "Code in a page"), pure, over the merged
 * lines of `model/lineDiff.ts`. The view's line `n` is `lines[n - 1]`; a
 * part's line on a side (a mark, a thread, the composer) is found by
 * `viewLineOf`. the read-only Vim moves over these lines, and hands an
 * action the cursor in them with both numbers.
 */

import { clamp } from "../../../model/clamp";
import type {
  CodeViewNode,
  DiffViewNode,
  Thread,
} from "../../../../../../packages/extension-api/devhub";
import { type MergedLine, splitLines } from "../../../model/lineDiff";

/** Which of the two texts, as `DiffViewNode` names them. */
export type DiffSide = Thread["side"];

/** The side a mark is on; one that names none is the new text's. */
export const sideOf = (mark: { readonly side?: DiffSide }): DiffSide =>
  mark.side ?? "new";

/**
 * The view's line (one-based) of a part's line on a side: an unchanged
 * line is on both. A line on neither: none.
 */
export function viewLineOf(
  lines: readonly MergedLine[],
  line: number,
  side: DiffSide,
): number | undefined {
  const at = lines.findIndex((one) => one[side] === line);
  return at < 0 ? undefined : at + 1;
}

/** Whether a diff is drawn as two sides, `<Tab>` going between them. */
export const sideBySide = (node: DiffViewNode): boolean =>
  node.layout !== "inline";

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
  lines: CodeViewNode["lines"],
): { readonly text: string; readonly first: number } {
  if (lines === undefined) return { text, first: 1 };
  const all = splitLines(text);
  // An empty text is shown from line 1 too.
  const from = Math.max(1, clamp(lines.from, 1, all.length));
  const to = clamp(lines.to, from, all.length);
  return { text: all.slice(from - 1, to).join("\n"), first: from };
}
