import { describe, it } from "vitest";
import { vim } from "../vim.testKit";

describe("x X <Del>", () => {
  it("x deletes under the cursor, a count that many", () => {
    vim("|abc").keys("x").is("|bc");
    vim("|abc").keys("2x").is("|c");
    vim("a|bc").keys("5x").is("|a");
  });

  it("X deletes before the cursor", () => {
    vim("ab|c").keys("X").is("a|c");
    vim("abc|d").keys("2X").is("a|d");
  });

  it("<Del> is x", () => {
    vim("a|bc").keys("<Del>").is("a|c");
    vim("|abc").keys("2<Del>").is("|c");
  });

  it("x in visual mode deletes the selection", () => {
    vim("[|abc] def").keys("x").is("| def");
    vim("[|abc] def").keys("<Del>").is("| def");
  });

  it("N cursors: every cursor deletes its own character", () => {
    vim("|abc\n|def").keys("x").is("|bc\n|ef");
    vim("a|bc\nd|ef").keys("X").is("|bc\n|ef");
  });
});

describe("s S", () => {
  it("s changes the characters under the cursor", () => {
    vim("|abc").keys("sx<Esc>").is("|xbc");
    vim("|abc").keys("2sx<Esc>").is("|xc");
    vim("|abc").keys("sx<Esc>l.").is("x|xc");
  });

  it("S changes the line", () => {
    vim("a|bc\nd").keys("Sx<Esc>").is("|x\nd");
    // 'autoindent' keeps the first line's indent (`:help cc`)
    vim("  a|bc\nd").keys("Sx<Esc>").is("  |x\nd");
  });

  it("s in visual mode changes the selection", () => {
    vim("[|ab]c def").keys("sX<Esc>").is("|Xc def");
  });

  it("N cursors: every cursor changes its own", () => {
    vim("|ab\n|cd").keys("sx<Esc>").is("|xb\n|xd");
  });
});

describe("C D Y", () => {
  it("D deletes to the line end, a count adds lines", () => {
    vim("a|bc\nd").keys("D").is("|a\nd");
    vim("a|bc\nde\nf").keys("2D").is("|a\nf");
  });

  it("C changes to the line end", () => {
    vim("a|bc\nd").keys("Cx<Esc>").is("a|x\nd");
  });

  it("Y yanks to the line end", () => {
    vim("a|bc\nd").keys("Yjp").is("abc\ndb|c");
  });

  it("r<Tab> puts the tab insert mode would, once per count", () => {
    const options = {
      "editor.insert_spaces": true,
      "editor.indent_width": 4,
    };
    vim("a|bcd", { options }).keys("r<Tab>").is("a  | cd");
    vim("a|bcd", { options }).keys("2r<Tab>").is("a      | d");
    vim("a|bc", { options: { "editor.insert_spaces": false } })
      .keys("r<Tab>")
      .is("a|\tc");
  });

  it("N cursors: every cursor takes its own line end", () => {
    vim("a|bc\nd|ef").keys("D").is("|a\n|d");
    vim("a|bc\nd|ef").keys("Cx<Esc>").is("a|x\nd|x");
  });
});

describe("r", () => {
  it("replaces the character under the cursor", () => {
    vim("|abc").keys("rx").is("|xbc");
    vim("a|bc").keys("rx").is("a|xc");
  });

  it("a count replaces that many, the cursor on the last", () => {
    vim("|abc").keys("2rx").is("x|xc");
    vim("|abc").keys("3rx").is("xx|x");
  });

  it("fails with fewer characters than the count", () => {
    vim("a|bc").keys("3rx").is("a|bc");
    vim("|").keys("rx").is("|");
  });

  it("replaces a whole grapheme", () => {
    vim("|éb").keys("rx").is("|xb");
  });

  it("dot repeats it, with its count", () => {
    vim("|abc").keys("rx.").is("|xbc");
    vim("a|bc").keys("rxl.").is("ax|x");
    vim("|abcd").keys("2rxl.").is("xxx|x");
    vim("|abcd").keys("rx3.").is("xx|xd");
  });

  it("an IME commit is the character", () => {
    vim("|abc").keys("r").commit("日").is("|日bc");
  });

  it("<Esc> cancels", () => {
    vim("|abc").keys("r<Esc>").is("|abc");
  });

  it("r<CR> breaks the line, a count replaces that many with one break", () => {
    vim("a|bc").keys("r<CR>").is("a\n|c");
    vim("|abc").keys("2r<CR>").is("\n|c");
    vim("ab|c").keys("r<CR>").is("ab\n|");
    // 'autoindent', as Neovim: the indent goes on, the blanks after are taken
    vim("  ab|, cd").keys("r<CR>").is("  ab\n | cd");
    vim("  ab|c").keys("r<CR>").is("  ab\n|");
  });

  it("N cursors: every cursor replaces its own, and one failing fails all", () => {
    vim("|ab\n|cd").keys("rx").is("|xb\n|xd");
    vim("|ab\n|cd").keys("r<CR>").is("\n|b\n\n|d");
    vim("|abc\n|d").keys("2rx").is("|abc\n|d");
  });

  it("is one undo step", () => {
    vim("|ab\n|cd").keys("rxu").is("|ab\n|cd");
  });
});

describe("cursors nearer than the count", () => {
  it("{N}r stops at the next cursor", () => {
    vim("|a|bcde").keys("3rx").is("‖xxx|xe");
  });
});
