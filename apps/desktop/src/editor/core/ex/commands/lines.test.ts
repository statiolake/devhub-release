import { describe, expect, it } from "vitest";
import { vim } from "../../vim.testKit";

describe(":d and :y", () => {
  it("delete a range, or a count of lines", () => {
    vim("|a\nb\nc\nd").keys(":2,3d<CR>").is("a\n|d");
    vim("|a\nb\nc\nd").keys(":d 2<CR>").is("|c\nd");
    vim("|a\nb\nc").keys(":$d<CR>").is("a\n|b");
  });

  it("into a register; the lines are linewise", () => {
    const v = vim("|a\nb").keys(":d x<CR>");
    v.is("|b");
    expect(v.register("x")).toEqual({ type: "line", values: [["a"]] });
    vim("|a\nb").keys(":y x<CR>").keys('"xp').is("a\n|a\nb");
  });

  it("a register that is no register fails", () => {
    const v = vim("|a\nb").keys(":d ;<CR>");
    v.is("|a\nb");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("every cursor's line, one value each; one undo step", () => {
    const v = vim("|a\nb\n|c\nd").keys(":d<CR>");
    v.is("|b\n|d");
    expect(v.register('"')).toEqual({ type: "line", values: [["a"], ["c"]] });
    v.keys("u").is("|a\nb\n|c\nd");
  });

  it("y leaves the cursor", () => {
    vim("|a\nb\nc").keys(":2,3y<CR>").is("|a\nb\nc");
    vim("|a\nb\nc").keys(":2,3y<CR>P").is("|b\nc\na\nb\nc");
  });
});

describe(":m :t :co", () => {
  it("move below an address", () => {
    vim("|a\nb\nc").keys(":m$<CR>").is("b\nc\n|a");
    vim("a\nb\n|c").keys(":m0<CR>").is("|c\na\nb");
    vim("|a\nb\nc").keys(":1,2m$<CR>").is("c\na\n|b");
    vim("|a\nb\nc\nd").keys(":m2<CR>").is("b\n|a\nc\nd");
  });

  it("into itself is E134", () => {
    const v = vim("|a\nb\nc").keys(":1,3m2<CR>");
    v.is("|a\nb\nc");
    expect(v.engine.message?.code).toBe("E134");
  });

  it("moving next to itself changes nothing", () => {
    vim("a\n|b\nc").keys(":m.<CR>").is("a\n|b\nc");
    vim("a\n|b\nc").keys(":m-1<CR>").is("a\n|b\nc");
  });

  it("copy", () => {
    vim("|a\nb").keys(":t.<CR>").is("a\n|a\nb");
    vim("|a\nb").keys(":co$<CR>").is("a\nb\n|a");
    vim("|a\nb").keys(":%t0<CR>").is("a\n|b\na\nb");
    vim("|a\nb").keys(":t0<CR>").is("|a\na\nb");
  });

  it("an address is needed", () => {
    const v = vim("|a\nb").keys(":m<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("the cursors of a line each copy their line", () => {
    vim("|a\nb\n|c").keys(":t.<CR>").is("a\n|a\nb\nc\n|c");
    vim("|a\nb\n|c").keys(":m0<CR>").is("|c\n‖a\nb");
  });

  it("a mark address, then one undo step", () => {
    const v = vim("|a\nb\nc").keys("jmajmb:'a,'bt0<CR>");
    v.is("b\n|c\na\nb\nc");
    v.keys("u").is("a\nb\n|c");
  });
});

describe(":j", () => {
  it("joins the line and the next, or a range, or a count", () => {
    vim("|a\nb\nc").keys(":j<CR>").is("|a b\nc");
    vim("|a\nb\nc").keys(":1,3j!<CR>").is("|abc");
    vim("|a\nb\nc\nd").keys(":j 3<CR>").is("|a b c\nd");
    vim("|a\n  b").keys(":j<CR>").is("|a b");
  });

  it("on the last line fails", () => {
    const v = vim("a\n|b").keys(":j<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("each cursor", () => {
    vim("|a\nb\n|c\nd").keys(":j<CR>").is("|a b\n|c d");
  });
});

describe("editor.start_of_line", () => {
  const on = { options: { "editor.start_of_line": true } };
  it("is where :{n}, :m and :t leave the cursor", () => {
    vim("a|bc\n  def", on).keys(":2<CR>").is("abc\n  |def");
    vim("  a|bc\nd", on).keys(":m2<CR>").is("d\n  |abc");
    vim("  a|bc\nd", on).keys(":t2<CR>").is("  abc\nd\n  |abc");
    vim("  a|bc\nd").keys(":m2<CR>").is("d\n  a|bc");
  });
});

describe(":> and :<", () => {
  it("shift the lines by 'shiftwidth'", () => {
    vim("|a\nb").keys(":><CR>").is("    |a\nb");
    vim("|a\nb").keys(":%><CR>").is("    a\n    |b");
    vim("|a\nb", { options: { "editor.indent_width": 2 } })
      .keys(":>><CR>")
      .is("    |a\nb");
    vim("    |a\nb").keys(":<<CR>").is("|a\nb");
    vim("|a\n\nb").keys(":%><CR>").is("    a\n\n    |b");
  });

  it("a count of lines", () => {
    vim("|a\nb\nc").keys(":> 2<CR>").is("    a\n    |b\nc");
  });

  it("cursors", () => {
    vim("|a\nb\n|c").keys(":><CR>").is("    ‖a\nb\n    |c");
  });
});

describe(":pu", () => {
  it("puts the register's lines below the line, above with !", () => {
    vim("|a").keys("yy:pu<CR>").is("a\n|a");
    vim("|a\nb").keys("yy:2pu!<CR>").is("a\n|a\nb");
    vim("a\n|b").keys("yy:0pu<CR>").is("|b\na\nb");
    vim("|a\nb").keys('"xyl:pu x<CR>').is("a\n|a\nb");
  });

  it("an empty register fails", () => {
    const v = vim("|a").keys(":pu z<CR>");
    expect(v.engine.message?.code).toBe("E353");
  });

  it("each cursor puts below its line", () => {
    vim("|a\nb\n|c").keys('"xyy:pu x<CR>').is("a\n‖a\nb\nc\n|c");
  });
});

describe(":normal", () => {
  it("runs keys on each line of the range", () => {
    vim("|a\nb").keys(":%norm Ax<CR>").is("ax\nb|x");
  });

  it("without a range once, with every cursor", () => {
    vim("|a\nb\n|c").keys(":norm Ax<CR>").is("a‖x\nb\nc|x");
  });

  it("notation, and an unfinished command ends", () => {
    vim("|abc").keys(":norm ix<lt>Esc>y<CR>").is("|xabc");
    vim("|abc def").keys(":norm d<CR>").is("|abc def");
  });

  it("an argument is needed", () => {
    const v = vim("|a").keys(":norm<CR>");
    expect(v.engine.message?.code).toBe("E471");
  });

  it("a failing key stops its line, and the next has its turn", () => {
    vim("|a,b\nc\nd,e").keys(":%norm f,x<CR>").is("ab\nc\nd|e");
  });

  it("fails when the keys did on every line", () => {
    const v = vim("|a\nb").keys(":%norm fzx<CR>");
    v.is("a\n|b");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("is one undo step", () => {
    vim("|a\nb").keys(":%norm Ax<CR>u").is("|a\nb");
    vim("a\nb|b").keys(":%norm Ax<CR>u").is("a\nb|b");
  });
});

describe(":sort", () => {
  it("sorts the whole buffer, reversed with !", () => {
    vim("|c\na\nb").keys(":sort<CR>").is("|a\nb\nc");
    vim("|c\na\nb").keys(":sort!<CR>").is("|c\nb\na");
  });

  it("i n u", () => {
    vim("|b\nA\nc").keys(":sort i<CR>").is("|A\nb\nc");
    vim("|b\nA\nc").keys(":sort<CR>").is("|A\nb\nc");
    vim("|x10\nx9\nx100").keys(":sort n<CR>").is("|x9\nx10\nx100");
    vim("|b\na\nb\na").keys(":sort u<CR>").is("|a\nb");
    vim("|x\n3\n1").keys(":sort n<CR>").is("|x\n1\n3");
    vim("|0x1F\n0xA\n0x2").keys(":sort x<CR>").is("|0x2\n0xA\n0x1F");
  });

  it("/pat/ sorts by what follows it, r by what it matches", () => {
    vim("|a3 z\nb1 y\nc2 x")
      .keys(":sort /[a-z]\\d /<CR>")
      .is("|c2 x\nb1 y\na3 z");
    vim("|a3\nb1\nc2").keys(":sort /\\d/ r<CR>").is("|b1\nc2\na3");
    vim("|b\nx\na").keys(":sort /[ab]/ r<CR>").is("|x\na\nb");
    vim("|b\na").keys(":sort | s/a/x/<CR>").is("|x\nb");
    vim("|xb1\nya0").keys(":sort /x|y/ | s/a/c/<CR>").is("|yc0\nxb1");
    // No match sorts as nothing, like a match with nothing after it.
    vim("|b1x\nz\nb2").keys(":sort /\\d/<CR>").is("|z\nb2\nb1x");
    vim("|a\nx1\nb\nx2").keys(":sort! /x/<CR>").is("|x2\nx1\nb\na");
  });

  it("a range", () => {
    vim("|d\nc\nb\na").keys(":2,3sort<CR>").is("d\n|b\nc\na");
  });

  it("is one undo step", () => {
    vim("|c\na\nb").keys(":sort<CR>u").is("|c\na\nb");
  });

  it("a bad argument", () => {
    const v = vim("|b\na").keys(":sort q<CR>");
    expect(v.engine.message?.code).toBe("E474");
  });
});

describe(":retab", () => {
  it("turns tabs into spaces with 'expandtab'", () => {
    vim("|\ta\tb").keys(":retab<CR>").is("|    a   b");
  });

  it("! also reworks runs of spaces without it", () => {
    vim("|        a", { options: { "editor.insert_spaces": false } })
      .keys(":retab!<CR>")
      .is("|\t\ta");
  });
});

describe(":left :right :center", () => {
  it("left sets the indent", () => {
    vim("|    a\n  b").keys(":%le<CR>").is("|a\nb");
    vim("|a").keys(":le 3<CR>").is("   |a");
  });

  it("right and center use the width", () => {
    vim("|a").keys(":ri 5<CR>").is("    |a");
    vim("|ab").keys(":ce 6<CR>").is("  |ab");
    // 0 is no width: 'textwidth', then 80
    vim("|ab", { options: { "editor.text_width": 6 } })
      .keys(":ce 0<CR>")
      .is("  |ab");
    vim("|ab", { options: { "editor.text_width": 10 } })
      .keys(":ri<CR>")
      .is("        |ab");
  });

  it("right keeps a text with a tab in it within the width", () => {
    const options = { "editor.tab_width": 8 };
    // From 12 the tab ends at 16 and the text at 23; from 13, at 24 and 31.
    vim("|abc\tde fghi", { options })
      .keys(":ri 24<CR>")
      .is("            |abc\tde fghi");
    vim("   |a é\t-- ab --", { options })
      .keys(":ri 30<CR>")
      .is("            |a é\t-- ab --");
  });

  it("blank lines are left alone", () => {
    vim("|a\n\nb").keys(":%ri 4<CR>").is("   |a\n\n   b");
  });
});

describe("a wide blank after a number or an address", () => {
  it("is nothing", () => {
    vim("|a\nb").keys(":m$\u3000<CR>").is("b\n|a");
    vim("|a\nb").keys(":t$\u00a0<CR>").is("a\nb\n|a");
    vim("|a").keys(":ri 3\u3000<CR>").is("  |a");
    vim("  |a").keys(":le \u3000<CR>").is("|a");
  });
});

describe("with N cursors, spans that share lines or change their number", () => {
  it("a count after the marks takes each line once", () => {
    const v = vim("|a\n‖b\nc\nd").keys(":>> 2<CR>");
    expect(v.buffer.getValue()).toBe("        a\n        b\n        c\nd");
  });
  it("each cursor of :sort u is on its own lines after", () => {
    vim("|b\nb\na\nx\n‖d\nd\nc").keys("Vjj:sort u<CR>").is("|a\nb\nx\n‖c\nd");
  });
});

describe("what random command lines found (Neovim 0.9.5 does the same)", () => {
  it("a pattern right after an address is searched from it", () => {
    vim("|x\na\nb\na").keys(":3/a/d<CR>").is("x\na\n|b");
    vim("|a\nb\na\nc").keys(":0;/a/d<CR>").is("|b\na\nc");
  });
  it("line 0 before :m and :co is the first line", () => {
    vim("|a\nb\nc").keys(":0m2<CR>").is("b\n|a\nc");
    vim("|a\nb\nc").keys(":.-1co2<CR>").is("a\nb\n|a\nc");
  });
  it(":3j 1 joins nothing, :j 1 the next line", () => {
    vim("|a\nb\nc").keys(":1j 1<CR>").is("|a\nb\nc");
    vim("|a\nb\nc").keys(":j 1<CR>").is("|a b\nc");
  });
  it(":sort f reads the number the line begins with; no number is 0", () => {
    const v = vim("|b2\nzz\n  -10.5\n\na 7\n+3\n0x1f").keys(":sort f<CR>");
    expect(v.buffer.getValue()).toBe("\n  -10.5\nb2\nzz\na 7\n+3\n0x1f");
  });
  it("the marks and gv go with the lines :m moves", () => {
    vim("|a\nb\nc\nd").keys("Vj:m '>+1<CR>gvd").is("c\n|d");
    vim("a\n|b\nc").keys("ma:m$<CR>gg'ax").is("a\nc\n|");
  });
  it("a mark stays on its line through :sort", () => {
    vim("c\n|b\na").keys("ma:%sort<CR>G'aD").is("a\n|\nc");
  });
  it("a read-only register is refused, not thrown", () => {
    const v = vim("|a\nb").keys(':let<CR>":dd').is("|a\nb");
    expect(v.engine.lastFailed).toBe(true);
  });
});
