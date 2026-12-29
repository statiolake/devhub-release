import type { Mutable } from "../../model/mutable";
import { charCells } from "../../model/terminalCells";

export interface PreeditCell {
  readonly ch: string;
  /** Its first cell, from the cursor's. */
  readonly col: number;
  readonly cells: number;
}

/** Composed text laid in cells. */
export interface PreeditLayout {
  readonly chars: readonly PreeditCell[];
  readonly cells: number;
}

/**
 * The preedit as the grid will hold it once committed: each character on
 * its cells — a wide one (かな, 漢字) on two — so what is composed sits
 * exactly where the committed text will. A combining mark joins the
 * character before it.
 */
export function preeditLayout(text: string): PreeditLayout {
  const chars: Mutable<PreeditCell>[] = [];
  let col = 0;
  for (const ch of text) {
    const cells = charCells(ch);
    const last = chars.at(-1);
    if (cells === 0 && last) {
      last.ch += ch;
      continue;
    }
    chars.push({ ch, col, cells: Math.max(1, cells) });
    col += Math.max(1, cells);
  }
  return { chars, cells: col };
}
