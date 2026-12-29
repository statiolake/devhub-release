/**
 * What a command leaves, text and cursor, as Neovim 0.9.5 answers (`-u NONE`,
 * 'tabstop' 8, 'shiftwidth' 2, 'expandtab'): one table for each rule that
 * several commands share. Where DevHub means to differ is said in
 * `docs/editor.md` and where the rule stands.
 */

import { describe, expect, it } from "vitest";
import { vimWithVimKeys as vim } from "./vimKeys.testKit";

const options = { "editor.tab_width": 8, "editor.indent_width": 2 };

/** The start, the keys, and Neovim's answer. */
type Row = readonly [start: string, keys: string, end: string];

function table(rule: string, rows: readonly Row[]): void {
  describe(rule, () => {
    it.each(rows)("%j %s", (start, keys, end) => {
      vim(start, { options }).keys(keys).is(end);
    });
  });
}

table(
  "an operator over whole lines: the cursor at the first line's start, or where it was",
  [
    ["  foo| bar", "guu", "  |foo bar"],
    [" | foo bar", "gUU", " | FOO BAR"],
    ["  f|oo\nbar", "VU", "|  FOO\nbar"],
    ["a b\nfoo |bar", "VkU", "A |B\nFOO BAR"],
    ["ab|c def\nghi jkl", "VUjll.", "ABC DEF\nGH|I JKL"],
    ["foo |bar\nbaz", "VUu", "|foo bar\nbaz"],
    ["foo |bar\nbaz", "Vjdu", "|foo bar\nbaz"],
    ["\tab|c\nabcdefghijkl", "<C-v>jdu", "\tab|c\nabcdefghijkl"],
    ["abcdefghi|jkl\n\tabc", "<C-v>jhdu", "abcdefgh|ijkl\n\tabc"],
    ["foo |bar\nbaz", "Vy", "|foo bar\nbaz"],
    ["foo |bar\nbaz", "yy", "foo |bar\nbaz"],
    ["foo |bar\nbaz", "VjY", "|foo bar\nbaz"],
    ["foo\nbar |baz", "Vky", "fo|o\nbar baz"],
  ],
);

table(
  "gq and gw: the indents written anew, the trailing blanks and the cursor's place kept",
  [
    ["a |b  ", "gqq", "|a b  "],
    ["\t | foo bar", "gwip", "  |        foo bar"],
    ["a|  b\n  c  d", "gwj", "a|  b c  d"],
    ["  a\n\t|b c", "gwk", "  a |b c"],
    ["a\n|", "gww", "a\n|"],
  ],
);

table("Ex commands: nothing to do moves nothing, and a beep stops nothing", [
  ["a|bc\nde", ":><CR>", "  |abc\nde"],
  ["|\nabc", ":><CR>", "|\nabc"],
  ["a |bc", ":<lt><CR>", "a |bc"],
  ["b |a", ":sort<CR>", "b |a"],
  ["|b\na c", ":$sort<CR>", "|b\na c"],
  ["b\na |c", ":.sort<CR>", "b\na |c"],
  ["|a\nb c", ":$j<CR>", "a\n|b c"],
  ["|a\nb c", ":2,2j<CR>", "a\n|b c"],
  ["a\nb |c", ":j|s/$/!/<CR>", "a\n|b c!"],
  ["|a\nb\nc\nd", ":%norm dd<CR>", "|"],
  ["a |b", ":%norm fzx|:s/a/c/<CR>", "|a b"],
]);

table(
  "replace mode goes back over what it wrote, and by indent stops in the indent",
  [
    ["    |ab", "R<BS>x<Esc>", "  |x ab"],
    ["   | ab", "R<C-h>x<Esc>", "  |x ab"],
    ["a |b", "R<BS>x<Esc>", "a|xb"],
    ["  ab|  cd", "Rx<CR>y<Esc>", "  abx\n  |yd"],
    ["  ab|cd", "R<CR><BS><Esc>", "  ab\n|cd"],
    ["ab|cdef gh", "Rxy z<C-w>k<Esc>", "abxy |k gh"],
    ["ab|cdef", "Rxyz<C-u>k<Esc>", "ab|kdef"],
    ["ab cd |ef", "R<C-w>x<Esc>", "ab |xd ef"],
    ["  ab |cd", "R<C-u>x<Esc>", "  |xb cd"],
  ],
);

table(
  "a new line has the indent as the settings write it, and no blanks before its text",
  [
    ["  ab| cd", "i<CR>x<Esc>", "  ab\n  |xcd"],
    ["  \tab| cd", "r<CR>", "  \tab\n       | cd"],
    ["  \t|ab", "Ox<Esc>", "        |x\n  \tab"],
    ["  \tab\n|c", "==", "  \tab\n|        c"],
    ["  \tab\n|c", "ccx<Esc>", "  \tab\n|x"],
  ],
);

table("an operator and w, with no word to go to, has what there is", [
  ["a\n|", "cwx<Esc>", "a\n|x"],
]);

table("what goes back over nothing is not typed again by a count or .", [
  ["|abcd", "3R<BS>x<Esc>", "xx|xd"],
  ["|abcd", "3R<C-w>x<Esc>", "xx|xd"],
  ["|abcd", "3i<BS>x<Esc>", "xx|xabcd"],
  ["|abcd", "3i<C-w>x<Esc>", "xx|xabcd"],
  ["|abcd", "R<BS>x<Esc>l.", "x|xcd"],
]);

table(
  "`:` from visual mode leaves the cursor at the selection's start, run or not",
  [
    ["ab |cd\nxy z", "vj:s/q/w<CR>", "ab |cd\nxy z"],
    ["ab |cd\nxy z", "vj:<Esc>", "ab |cd\nxy z"],
    ["ab |cd\nxy z", "Vj:<Esc>", "|ab cd\nxy z"],
    ["ab cd\nxy| z", "vk:noh<CR>", "ab| cd\nxy z"],
    ["ab |cd\nxy zw", "<C-v>jh:<Esc>", "ab| cd\nxy zw"],
    ["ab cd\nx|y zw", "<C-v>kl:<Esc>", "a|b cd\nxy zw"],
    ["ab |cd\nxy z", "v$:<Esc>", "ab |cd\nxy z"],
    ["ab |cd\nxy z", "vj:<Esc>x", "ab |d\nxy z"],
    ["a|b cd\nxy z", "vj:<Esc>gvd", "a| z"],
    ["ab |cd\nxy z", "vj:<Esc>`><Esc>", "ab cd\nxy |z"],
    ["ab cd\nx|y z", "V:j<CR>", "ab cd\n|xy z"],
    ["  a|b", ":k a<CR>0`a", "  |ab"],
  ],
);

table(
  "`[ and `] are the first and the last of what changed; after typing `] is past it",
  [
    ["|ab", "axy<Esc>`]", "axy|b"],
    ["|ab", "axy<Esc>0`[", "a|xyb"],
    ["|abcd", "Rxy<Esc>`]", "xy|cd"],
    ["|ab cd", "cwx<Esc>`]", "x| cd"],
    ["  |ab", "oxy<Esc>`[", "  ab\n|  xy"],
    ["  |ab", "Oxy<Esc>`[", "|  xy\n  ab"],
    ["  ab| cd", "r<CR>`]", "  ab\n  |cd"],
    ["a\n|", "yyp`[", "a\n\n|"],
    ["a\n|", "yy:pu<CR>`]", "a\n\n|"],
    ["a\n|", ":t.<CR>gg`[", "a\n\n|"],
    ["a1\na2\n|b", ":%s/a/c/<CR>`[", "|c1\nc2\nb"],
    ["|a1\na2\nb", ":%s/a/c/<CR>`]", "c1\nc2\n|b"],
  ],
);

it("a line that beeps goes on, one refused in words stops", () => {
  vim("a\nb|").keys(":j|s/$/!/<CR>").is("a\n|b!");
  const v = vim("a\nb|").keys(":pu z|s/$/!/<CR>").is("a\n|b");
  expect(v.engine.message?.code).toBe("E353");
});

it("after a search with a line offset n goes on, where Neovim may stay", () => {
  const rows = "|x\na\nx\na\nx\na";
  vim(rows).keys("/a/+1<CR>").is("x\na\n|x\na\nx\na");
  vim(rows).keys("/a/-1<CR>nn").is("x\na\nx\na\n|x\na");
});

it("`[ and `] of lines deleted are where they were, or on the last line there is", () => {
  // Neovim's are then on a line that is not there, and going to them fails.
  for (const keys of ["dd", ":d<CR>", "Vd"])
    for (const to of ["`[", "`]"])
      vim("a\n  b\n|c").keys(`${keys}gg${to}`).is("a\n|  b");
});
