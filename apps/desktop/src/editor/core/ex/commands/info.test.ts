/**
 * `:reg :di :marks :=`, `:ma :k`, `:undo :redo`, `:@`.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../../vim.testKit";

const text = (v: ReturnType<typeof vim>) => v.engine.message?.text;

describe(":reg and :di", () => {
  it("list the registers that hold something", () => {
    const v = vim("|a b\nc").keys('"ayw"byy:reg<CR>');
    expect(text(v)).toBe(
      [
        "Type Name Content",
        '  l  ""   a b^J',
        '  c  "a   a ',
        '  l  "b   a b^J',
      ].join("\n"),
    );
  });

  it("is the :reg output, one line a message", () => {
    const v = vim("|a b\nc").keys('"ayw:reg a<CR>');
    expect(text(v)).toBe('Type Name Content\n  c  "a   a ');
    // One buffer per command, whichever of its names ran it.
    expect(v.engine.message?.output).toBe(":registers");
  });

  it("only the names given", () => {
    const v = vim("|a\tb").keys('"ayy:di a<CR>');
    expect(text(v)).toBe('Type Name Content\n  l  "a   a^Ib^J');
  });
});

describe(":marks", () => {
  it("lists marks with their line, column and text", () => {
    const v = vim("a\n  |bc").keys("lma:marks<CR>");
    expect(text(v)).toContain("mark line  col file/text");
    expect(text(v)).toContain(" a      2    3 bc");
  });

  it("is the :marks output", () => {
    const v = vim("a\n  |bc").keys("lma:marks a<CR>");
    expect(text(v)).toBe("mark line  col file/text\n a      2    3 bc");
    expect(v.engine.message?.output).toBe(":marks");
  });

  it("filters, and says when none match", () => {
    const v = vim("|a").keys("ma:marks b<CR>");
    expect(text(v)).toBe('"b" に当たるマークがありません');
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe(":=", () => {
  it("the last line, or the line of the range", () => {
    expect(text(vim("|a\nb\nc").keys(":=<CR>"))).toBe("全 3 行");
    expect(text(vim("|a\nb\nc").keys(":2=<CR>"))).toBe("2 行目");
    expect(text(vim("|a\nb\nc").keys(":.=<CR>"))).toBe("1 行目");
  });
});

describe(":mark and :k", () => {
  it("set a mark on the line of the range", () => {
    vim("|a\nb\nc").keys(":3ka<CR>gg'add").is("a\n|b");
    vim("|a\nb\nc").keys(":2mark b<CR>gg'bdd").is("a\n|c");
    vim("|a\nb\nc").keys(":k a<CR>jj'add").is("|b\nc");
  });

  it("a bad name is told the signs, each of which it takes", () => {
    const v = vim("|a").keys(":k 1<CR>");
    expect(v.engine.message?.code).toBe("E191");
    const signs = /英字 1 文字か、(.+) のどれか/u
      .exec(v.engine.message?.text ?? "")?.[1]
      ?.split(" ");
    expect(signs).toEqual(expect.arrayContaining(["'", "`", "[", "<"]));
    for (const sign of signs ?? [])
      expect(
        vim("|a").keys(`:mark ${sign}<CR>`).engine.message,
      ).toBeUndefined();
    for (const kept of [".", "^"]) {
      expect(signs).not.toContain(kept);
      const refused = vim("|a").keys(`:mark ${kept}<CR>`);
      expect(refused.engine.message?.code).toBe("E191");
    }
  });

  it("each is one mark: the last line of the range", () => {
    vim("|a\nb\nc").keys(":1,2ka<CR>G'add").is("a\n|c");
  });
});

describe(":undo and :redo", () => {
  it("undo and redo one step", () => {
    vim("|a\nb").keys("dd:undo<CR>").is("|a\nb");
    vim("|a\nb").keys("dd:undo<CR>:redo<CR>").is("|b");
  });

  it("fail with nothing to undo", () => {
    const v = vim("|a").keys(":undo<CR>");
    expect(v.engine.lastFailed).toBe(true);
    // Nothing older: nothing is said.
    expect(v.engine.message).toBeUndefined();
  });
});

describe(":@", () => {
  it("runs the lines of a register as ex commands", () => {
    vim("|:2d\nb\nc").keys('"xyy:@x<CR>').is(":2d\n|c");
  });

  it("@: runs the last ex line again", () => {
    vim("|a\nb\nc\nd").keys(":d<CR>:@:<CR>").is("|c\nd");
  });

  it("a range moves the cursor first", () => {
    vim("|:d\nb\nc").keys('"xyy:3@x<CR>').is(":d\n|b");
  });

  it("an empty register fails", () => {
    const v = vim("|a\nb").keys(":@z<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.code).toBe("E748");
  });
});
