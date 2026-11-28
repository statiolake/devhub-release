/**
 * `v V o gv {count}v`, `X D C R Y` and `:` in visual mode. Ported from
 * devhubVim's `vimEngine.test.ts` ("visual char and line", "gv, visual I A
 * …", "{count}v"), with N cursors added. Visual mode is entered with the
 * keys, through the real entries.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";
import { lastVisual } from "./visual";

describe("v V", () => {
  it("v and V start, switch and leave visual mode", () => {
    vim("a|bc").keys("v").isMode("visual").is("a[|b]c");
    vim("a|bc").keys("vv").isMode("normal").is("a|bc");
    vim("a|bc").keys("V").isMode("visualLine");
    vim("a|bc").keys("VV").isMode("normal").is("a|bc");
    vim("a|bc").keys("vV").isMode("visualLine");
    vim("a|bc").keys("Vv").isMode("visual");
    vim("a|bc").keys("v<Esc>").isMode("normal").is("a|bc");
  });

  it("operators act on the selection", () => {
    vim("|abc def").keys("vlld").is("| def");
    vim("|abc def").keys("veyP").is("ab|cabc def");
    vim("a\n|b\nc\nd").keys("Vjd").is("a\n|d");
    vim("|abc def").keys("viwd").is("| def");
    vim("|abc def").keys("vex").is("| def");
    vim("|abc def").keys("vllohd").is("| def");
    vim("|abc def").keys("vlc").isMode("insert");
    vim("|abc def").keys("vlcX<Esc>").is("|Xc def");
  });

  it("N cursors: every cursor has its own selection", () => {
    vim("|ab cd\n|ef gh").keys("vl").is("[a|b] cd\n[e|f] gh");
    vim("|ab cd\n|ef gh").keys("vld").is("| cd\n| gh");
    vim("|ab\ncd\n|ef\ngh").keys("Vd").is("|cd\n|gh");
    vim("ab\n|cd\n|ef").keys("Vd").is("|ab");
    vim("|ab\n|cd\n|ef").keys("Vd").is("|");
  });
});

describe("{count}v", () => {
  it("with no last selection selects count characters or lines", () => {
    vim("|abcdef").keys("3vd").is("|def");
    vim("|a\nb\nc\nd").keys("3Vd").is("|d");
    vim("|ab").keys("5vd").is("|");
  });

  it("selects the amount of the last selection, times the count", () => {
    vim("|ab cd ef gh").keys("vlyw1vd").is("ab | ef gh");
    vim("|ab cd ef gh ij").keys("vlyw2vd").is("ab |f gh ij");
    vim("|a\nb\nc\nd\ne").keys("Vjyjj1Vd").is("a\nb\n|e");
    vim("|a\nb\nc\nd\ne\nf").keys("Vjyjj2Vd").is("a\n|b");
    vim("ab|c\nde\nfg\nhi").keys("vjygg1vd").is("a|b\nfg\nhi");
  });

  it("takes the amount from the last selection an operator acted on, not one left with <Esc>", () => {
    vim("|ab cd efgh ij").keys("vlyw").keys("vll<Esc>w1vd").is("ab cd |gh ij");
    vim("|abcdef").keys("vll<Esc>02vd").is("|cdef");
    vim("|a\nb\nc\nd").keys("vX").keys("1vd").is("|c\nd");
  });

  it("N cursors: the amount from each cursor", () => {
    vim("|abcd\n|efgh").keys("2vd").is("|cd\n|gh");
    vim("|abcd\n|efgh").keys("vly1vd").is("|cd\n|gh");
  });
});

describe("o", () => {
  it("swaps the ends of the selection", () => {
    vim("a|bcd").keys("vlo").is("a[|bc]d");
    vim("a|bcd").keys("vloh").is("[|abc]d");
    vim("a|bcd").keys("vloo").is("a[b|c]d");
    vim("a|bcd").keys("vlolld").is("a|b");
  });

  it("works in linewise visual mode", () => {
    vim("a\n|b\nc").keys("Vjokd").is("|");
    vim("a\nb\n|c\nd").keys("Vjokd").is("|a");
  });

  it("N cursors: swaps each selection", () => {
    vim("|abc\n|def").keys("vlo").is("[|ab]c\n[|de]f");
    vim("|abc\n|def").keys("vlolld").is("|a\n|d");
  });
});

describe("gv", () => {
  it("reselects the last selection", () => {
    vim("|abc def").keys("vlly0gvd").is("| def");
    vim("a|bc def").keys("vl<Esc>wgv").isMode("visual").is("a[b|c] def");
    vim("a\n|b\nc").keys("Vj<Esc>ggVgv").isMode("visualLine");
  });

  it("fails with no last selection", () => {
    vim("|abc").keys("gv").isMode("normal").is("|abc");
  });

  it("keeps the direction of the selection", () => {
    vim("a|bcd").keys("vlo<Esc>gvd").is("a|d");
    vim("a|bcd").keys("vlo<Esc>gvo").is("a[b|c]d");
  });

  it("swaps with the current selection in visual mode", () => {
    vim("|ab cd").keys("vl<Esc>wvlgv").is("[a|b] cd");
    vim("|ab cd").keys("vl<Esc>wvlgvgv").is("ab [c|d]");
  });

  it("is clamped when the text has become shorter", () => {
    vim("abcdef\n|x").keys("vk<Esc>jddgv").isMode("visual");
  });

  it("N cursors: all the selections come back", () => {
    vim("|ab cd\n|ef gh").keys("vl<Esc>gvd").is("| cd\n| gh");
    vim("|ab cd\n|ef gh").keys("vl<Esc>gv").is("[a|b] cd\n[e|f] gh");
  });

  it("after X D C R Y keeps the mode they began in", () => {
    vim("a|bc\ndef").keys("vXgv").isMode("visual");
    vim("a|bc\ndef").keys("vYgv").isMode("visual").is("a[|b]c\ndef");
    vim("a|bc\ndef").keys("VYgv").isMode("visualLine");
    vim("|ab\n|cd\nef").keys("vlYgv").isMode("visual").is("[a|b]\n[c|d]\nef");
  });

  it("the last selection is recorded when visual mode ends", () => {
    const v = vim("a|bcd").keys("vl<Esc>");
    const saved = v.services?.state.get(lastVisual, v.buffer.id);
    expect(saved?.mode).toBe("visual");
    expect(saved?.selections).toEqual([
      {
        anchor: { lineNumber: 1, column: 2 },
        head: { lineNumber: 1, column: 3 },
        eol: false,
      },
    ]);
  });
});

describe("X D C R Y", () => {
  it("act on whole lines in charwise visual mode", () => {
    vim("ab|c\nd").keys("vX").is("|d");
    vim("a\nb|c\nd").keys("vD").is("a\n|d");
    vim("a\nb|c\nd").keys("vjX").is("|a");
    vim("ab|c\nd").keys("vCx<Esc>").is("|x\nd");
    vim("ab|c\nd").keys("vRx<Esc>").is("|x\nd");
    vim("a|bc\nd").keys("vYjp").is("abc\nd\n|abc");
    vim("a|bc\nd").keys("vY").isMode("normal").is("a|bc\nd");
  });

  it("act on whole lines in linewise visual mode too", () => {
    vim("a\n|b\nc").keys("VjD").is("|a");
    vim("a\n|b\nc").keys("VY").isMode("normal");
    vim("a\n|b\nc").keys("VjR").isMode("insert");
  });

  it("take a register", () => {
    vim("a|bc\nd").keys('v"aYG"ap').is("abc\nd\n|abc");
    vim("a|bc\nd").keys('v"aYG"bp').is("abc\n|d");
  });

  it(". repeats them by the amount of text", () => {
    vim("|a\nb\nc\nd\ne").keys("VjX").is("|c\nd\ne");
    vim("|a\nb\nc\nd\ne").keys("VjX.").is("|e");
    vim("|a\nb\nc\nd\ne").keys("vjX.").is("|e");
  });

  it("in block mode X Y are the block's d y, D C go to the line ends, R goes linewise", () => {
    const block = (keys: string) =>
      vim("a[bcd\nef|g]h", { mode: "visualBlock" }).keys(keys);
    expect(block("X").buffer.getValue()).toBe("ad\neh");
    expect(block("D").buffer.getValue()).toBe("a\ne");
    block("C").isMode("insert");
    expect(block("C").buffer.getValue()).toBe("a\ne");
    block("Y").isMode("normal");
    expect(block("Rx<Esc>").buffer.getValue()).toBe("x");
  });

  it("N cursors: the lines of every selection", () => {
    vim("a|b\nc\nd|e\nf").keys("vX").is("|c\n|f");
    vim("a|b\nc\nd|e\nf").keys("vYGp").is("ab\nc\nde\nf\n|ab\nde");
  });
});
