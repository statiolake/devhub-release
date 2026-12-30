/**
 * What a `codeView`'s and a `diffView`'s gutter and keys need, pure
 * (`docs/extensions.md` "Code and diff views"). The view's line `n` is `lines[n
 * - 1]`.
 */

import { clamp } from "../../../model/clamp";
import type {
  CodeViewNode,
  DiffViewNode,
  Thread,
} from "../../../../../../packages/extension-api/devhub";
import { type MergedLine, splitLines } from "../../../model/lineDiff";

export type DiffSide = Thread["side"];

/** A mark that names no side is the new text's. */
export const sideOf = (mark: { readonly side?: DiffSide }): DiffSide =>
  mark.side ?? "new";

/**
 * Counted from 1. An unchanged line is on both sides; undefined for a line on
 * neither.
 */
export function viewLineOf(
  lines: readonly MergedLine[],
  line: number,
  side: DiffSide,
): number | undefined {
  const at = lines.findIndex((one) => one[side] === line);
  return at < 0 ? undefined : at + 1;
}

export const sideBySide = (node: DiffViewNode): boolean =>
  node.layout !== "inline";

/** Each right-aligned in `width`. */
export function bothNumbers(
  line: MergedLine | undefined,
  width: number,
): string {
  const one = (n: number | undefined) =>
    (n === undefined ? "" : String(n)).padStart(width, " ");
  return `${one(line?.old)} ${one(line?.new)}`;
}

/** As wide as the widest on either side. */
export function numberWidth(lines: readonly MergedLine[]): number {
  let most = 1;
  for (const line of lines) {
    most = Math.max(most, line.old ?? 0, line.new ?? 0);
  }
  return String(most).length;
}

/** `first` is the file's number of the text's first line. */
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
