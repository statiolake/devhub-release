/**
 * `gn` `gN` (`:help gn`). Ported from devhubVim's "gn: cgn then . changes
 * the next match", with N cursors added.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("gn after an operator", () => {
  it("cgn then . changes the next match", () => {
    vim("|foo x foo x foo").keys("/foo<CR>NcgnX<Esc>..").is("X x X x |X");
  });

  it("dgn deletes the match under the cursor or the next one", () => {
    vim("|a foo b").keys("/foo<CR>ggdgn").is("a | b");
    vim("|a foo b foo").keys("/foo<CR>04ldgn").is("a | b foo");
    vim("|a foo b foo").keys("/foo<CR>0dgn").is("a | b foo");
    vim("|foo a foo").keys("/foo<CR>dgN").is("foo a| ");
  });

  it("a count takes the count-th match", () => {
    vim("|a foo foo foo").keys("/foo<CR>02dgn").is("a foo | foo");
  });

  it("no last search, or no match", () => {
    const v = vim("|abc").keys("dgn").is("|abc");
    expect(v.engine.message?.text).toMatch(/^E35/u);
    const w = vim("|abc").keys("/x<CR>dgn");
    expect(w.engine.message?.text).toMatch(/^E486/u);
  });

  it("N cursors: each takes its own match", () => {
    vim("|a foo\n|b foo").keys("/foo<CR>0dgn").is("a‖ \nb| ");
  });
});

describe("gn in normal and visual mode", () => {
  it("selects the match, which d deletes", () => {
    vim("|a foo b").keys("/foo<CR>gggnd").is("a | b");
    vim("|a foo b").keys("/foo<CR>0gn").isMode("visual").is("a [fo|o] b");
    vim("a foo |b").keys("/foo<CR>GgN").isMode("visual");
  });

  it("extends a selection to the next match", () => {
    vim("|a foo b foo").keys("/foo<CR>0vgnd").is("| b foo");
    vim("|a foo b foo c").keys("/foo<CR>0gngnd").is("a | c");
    vim("|a foo b foo").keys("/foo<CR>$vgNd").is("a foo b| ");
  });

  it("N cursors in normal mode", () => {
    vim("|a foo\n|b foo").keys("/foo<CR>0gnd").is("a‖ \nb| ");
  });
});
