/**
 * One act, typed as an operator, as an ex command and in visual mode,
 * comes out the same: the text, the registers and `'[` `']`. Where the
 * cursor is left differs, and is each one's own test.
 */

import { describe, expect, it } from "vitest";
import { vim } from "./vim.testKit";

const TEXTS = [
  "one\n  |two (x\n\n\tthree) 四\nfive",
  "|only",
  "a\n|\n \t \nb",
  "a\n  b\nc|d  ",
];

/** Each row: the ways to do one act on the cursor's line, or on it and the next. */
const ACTS: readonly (readonly string[])[] = [
  ["dd", ":d<CR>", "Vd", "Vx", "VX", "d_"],
  ["dj", ":.,+1d<CR>", "Vjd", "2dd", ":d 2<CR>"],
  ["yy", ":y<CR>", "Vy", "y_"],
  ["yj", ":.,+1y<CR>", "Vjy", "2yy"],
  ["cc<Esc>", "Vc<Esc>", "S<Esc>", "c_<Esc>"],
  ["J", ":j<CR>", "VjJ", "2J"],
  ["gJ", ":j!<CR>", "VjgJ"],
  [">>", ":><CR>", "V>"],
  [">j", ":.,+1><CR>", "Vj>", "2>>"],
  ["<lt>j", ":.,+1<lt><CR>", "Vj<lt>", "2<lt><lt>"],
  ["gUU", "VgU", "VU"],
  ["g~~", "Vg~", "V~"],
  ["yyp", ":t.<CR>", ":y<CR>:pu<CR>"],
  ["yyP", ":t-<CR>", ":y<CR>:pu!<CR>"],
];

/** `.,+1` and `Vj` on the last line are of that line alone, or fail, where `dj` fails. */
const AT_END = /j|2|\+1/u;

it.each(ACTS.map((ways) => ({ ways })))("$ways", ({ ways }) => {
  for (const text of TEXTS) {
    const onLast = !text.slice(text.indexOf("|")).includes("\n");
    const tried = ways.filter((keys) => !(onLast && AT_END.test(keys)));
    const outcomes = tried.map((keys) => {
      const v = vim(text).keys(keys);
      const registers = Object.fromEntries(
        [...'"0123-'].map((name) => [name, v.register(name)]),
      );
      const at = (mark: string) => v.keys(`gg0\`${mark}`).notation();
      // `:t` copies past the registers and `:j`'s marks end on its line.
      return {
        keys,
        registers: keys.startsWith(":t") ? undefined : registers,
        text: v.notation().replace("|", ""),
        from: at("["),
        to: at("]"),
      };
    });
    const [first, ...rest] = outcomes;
    for (const one of rest) {
      const registers =
        one.registers === undefined || first?.registers === undefined
          ? {}
          : { registers: first.registers };
      expect(one, `${one.keys} as ${ways[0] ?? ""} on ${text}`).toMatchObject({
        text: first?.text,
        from: first?.from,
        to: first?.to,
        ...registers,
      });
    }
  }
});

it("a register's text goes in the same by p, :pu, <C-r> and @", () => {
  for (const text of ["|", "|a 四\tb", "👨‍👩‍👧|\n  x"]) {
    for (const [first, ...rest] of [
      [":pu a<CR>", "o<C-r>a<Esc>"],
      ["i<C-r>a<Esc>", '"aP'],
    ]) {
      const got = (keys: string) =>
        vim(`w四\u0301 z\n${text}`)
          .keys('ma2G0gg"ayw`a')
          .keys(keys)
          .notation()
          .replace("|", "");
      for (const keys of rest)
        expect(got(keys), `${keys} on ${text}`).toBe(got(first ?? ""));
    }
  }
});

const LIT = {
  options: {
    "editor.highlight_search": true,
    "editor.ignore_case": true,
    "editor.smart_case": true,
  },
};

it("n, :s and the highlight find the same matches", () => {
  const text = "|ab Ab\n\tab四ab\n\nxaab ab";
  for (const pattern of ["ab", "Ab", "\\bab", "a+b", "b$", "四"]) {
    const v = vim(text, LIT).keys(`G$/${pattern}<CR>`);
    const lit = v.view.highlights.get("search")?.length ?? 0;
    expect(lit, pattern).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (let i = 0; i < lit; i++) seen.add(v.keys("n").notation());
    expect(seen.size, `n of ${pattern}`).toBe(lit);
    v.keys("n");
    expect(seen.has(v.notation()), `n of ${pattern} goes round`).toBe(true);
    const replaced = v.keys(":%s//#/g<CR>").notation();
    expect(replaced.split("#").length - 1, `:s of ${pattern}`).toBe(lit);
  }
});

describe("a register run", () => {
  it("is refused in the same words by @ and :@", () => {
    for (const name of ["@", ":", "z", "&"]) {
      const said = (keys: string) => {
        const v = vim("|a").keys(keys);
        return [v.engine.lastFailed, v.engine.message?.text];
      };
      expect(said(`:@${name}<CR>`), name).toEqual(said(`@${name}`));
    }
  });
});

it("the search highlight goes off by <C-l> as by :noh", () => {
  for (const off of ["<C-l>", ":noh<CR>"]) {
    const v = vim("|a b\na", LIT).keys("/a<CR>");
    expect(v.view.highlights.get("search")?.length, off).toBe(2);
    v.keys(off);
    expect(v.view.highlights.get("search"), off).toEqual([]);
  }
});
