/** `Change` throws where one edit overlaps another. */

import { describe, expect, it } from "vitest";
import { vimWithVimKeys } from "../vimKeys.testKit";

const OPERATORS = "d c y gu gU g~ g? > < = gq gw J".split(" ");
const REACHES =
  "0 $ ^ w 3w b 2b e ge j k G gg % } { f) iw aw i( a( ip vj Vl <C-v>j <C-v>w".split(
    " ",
  );
const OTHERS =
  "3ra 5~ 9x 4X 3s<Esc> Rabc<C-w><C-w>x<Esc> 3J <C-v>j$d <C-v>jcx<Esc>j. vjJ 3>> <C-a>".split(
    " ",
  );
const TEXTS = [
  "|foo b|ar (one {t|wo})\n  a 1 b",
  "  a|b |c\n|(x) y 12\n\n{ z }",
];

describe("cursors on one line and on the next", () => {
  it.each([...OPERATORS, ""])("%s changes no text twice", (operator) => {
    const all = operator === "" ? OTHERS : REACHES.map((r) => operator + r);
    for (const text of TEXTS)
      for (const keys of all)
        expect(
          () => vimWithVimKeys(text).keys(`${keys}<Esc>.`),
          `${keys} on ${text}`,
        ).not.toThrow();
  });
});
