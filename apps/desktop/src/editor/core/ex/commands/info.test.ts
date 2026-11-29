/**
 * `:reg :di :marks :=`, `:ma :k`, `:undo :redo`, `:@`.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../../testing/vim";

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

  it("is a table: the name and the contents monospace, the type in words", () => {
    const v = vim("|a b\nc").keys('"ayw:reg a<CR>');
    expect(v.engine.message?.table).toEqual({
      title: "Registers",
      columns: [{ label: "Name" }, { label: "Type" }, { label: "Content" }],
      rows: [
        {
          cells: [
            { text: '"a', mono: true },
            { text: "characters", dim: true },
            { text: "a ", mono: true },
          ],
        },
      ],
    });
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

  it("is a table, the line's text monospace", () => {
    const v = vim("a\n  |bc").keys("lma:marks a<CR>");
    expect(v.engine.message?.table?.rows).toEqual([
      {
        cells: [
          { text: "a", mono: true },
          "2",
          "3",
          { text: "bc", mono: true },
        ],
      },
    ]);
  });

  it("filters, and says when none match", () => {
    const v = vim("|a").keys("ma:marks b<CR>");
    expect(text(v)).toBe('E283: No marks matching "b"');
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe(":=", () => {
  it("the last line, or the line of the range", () => {
    expect(text(vim("|a\nb\nc").keys(":=<CR>"))).toBe("3");
    expect(text(vim("|a\nb\nc").keys(":2=<CR>"))).toBe("2");
    expect(text(vim("|a\nb\nc").keys(":.=<CR>"))).toBe("1");
  });
});

describe(":mark and :k", () => {
  it("set a mark on the line of the range", () => {
    vim("|a\nb\nc").keys(":3ka<CR>gg'add").is("a\n|b");
    vim("|a\nb\nc").keys(":2mark b<CR>gg'bdd").is("a\n|c");
    vim("|a\nb\nc").keys(":k a<CR>jj'add").is("|b\nc");
  });

  it("a bad name", () => {
    const v = vim("|a").keys(":k 1<CR>");
    expect(text(v)).toContain("E191");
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
    expect(text(v)).toBe("Already at oldest change");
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
    expect(text(v)).toContain("E748");
  });
});
