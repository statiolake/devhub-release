import { describe, expect, it } from "vitest";
import { defineOperator } from "../registry";
import { vim as harness } from "../vim.testKit";

// `d`: a stand-in for the operator, under its id.
const del = defineOperator({
  id: "delete",
  keys: ["d"],
  run(ctx, targets) {
    for (const t of targets) {
      if (t.type === "char") ctx.edit(t.range, "");
      else if (t.type === "line") {
        ctx.edit(
          {
            startLineNumber: t.lines.start,
            startColumn: 1,
            endLineNumber: t.lines.end + 1,
            endColumn: 1,
          },
          "",
        );
      }
    }
  },
});

/** A view `width` cells wide and `height` rows high. */
const vim = (text: string, width = 5, height = 20) =>
  harness(text, { view: { wrap: width, height }, entries: [del] });

describe("gj gk", () => {
  it("move by screen row inside a wrapped line", () => {
    vim("|abcdefghijklm").keys("gj").is("abcde|fghijklm");
    vim("|abcdefghijklm").keys("2gj").is("abcdefghij|klm");
    vim("abcdefghi|jklm").keys("gk").is("abcd|efghijklm");
  });

  it("keep curswant through rows of other lines", () => {
    vim("ab|cdefghij\nxy\nabcdefghij")
      .keys("gjgjgj")
      .is("abcdefghij\nxy\nab|cdefghij");
    vim("abcd|e\nxyz").keys("gj").is("abcde\nxy|z");
  });

  it("go from a line's first row to the row above", () => {
    vim("abcdefghij\n|xy").keys("gk").is("abcde|fghij\nxy");
  });

  it("go as far as there is with a count, and fail; fail on the edge row", () => {
    // Vim's nv_screengo moves as far as it can, then beeps
    const far = vim("|abcdefghij").keys("9gj").is("abcde|fghij");
    expect(far.engine.lastFailed).toBe(true);
    const back = vim("abcde|fghij").keys("9gk").is("|abcdefghij");
    expect(back.engine.lastFailed).toBe(true);
    expect(vim("|abcdefghij").keys("1gj").engine.lastFailed).toBe(false);
    // the beep cancels an operator
    vim("ab|cdefghij").keys("d9gj").is("ab|cdefghij");
    expect(vim("abcde|fghij").keys("gj").engine.lastFailed).toBe(true);
    expect(vim("|abcdefghij").keys("gk").engine.lastFailed).toBe(true);
  });

  it("are exclusive for an operator", () => {
    vim("ab|cdefghij").keys("dgj").is("ab|hij");
  });

  it("move every cursor, and leave one on the edge row where it is", () => {
    vim("|abcdefghij\n|klmnopqrst").keys("gj").is("abcde|fghij\nklmno|pqrst");
    vim("abcde‖fghij\n|klmnopqrst").keys("gj").is("abcdefghij\n‖klmno|pqrst");
    vim("|ab\nc‖d").keys("gj").is("ab\n|c‖d");
  });
});

describe("g0 g^ g$ gm", () => {
  it("g0 goes to the row's start", () => {
    vim("abcdefg|hij").keys("g0").is("abcde|fghij");
    vim("abc|defghij").keys("g0").is("|abcdefghij");
  });

  it("g^ goes to the row's first non-blank", () => {
    vim("  abc|defgh", 6).keys("g^").is("  |abcdefgh");
    vim("abcdef  |  xyz", 6).keys("g^").is("abcdef    |xyz");
    // a row of blanks: its last character
    vim("abcdef  |    xyz", 6).keys("g^").is("abcdef     | xyz");
  });

  it("g$ goes to the row's last character", () => {
    vim("|abcdefghijkl").keys("g$").is("abcd|efghijkl");
    vim("abcdefg|hijkl").keys("g$").is("abcdefghi|jkl");
    vim("abcdefghij|kl").keys("g$").is("abcdefghijk|l");
    vim("|abcdefghijkl").keys("2g$").is("abcdefghi|jkl");
    // past the last row: its end, and a failure
    const far = vim("|abcdefghijkl").keys("9g$").is("abcdefghijk|l");
    expect(far.engine.lastFailed).toBe(true);
  });

  it("g$ fails past the last row", () => {
    expect(vim("|abc").keys("2g$").engine.lastFailed).toBe(true);
  });

  it("g$ is inclusive for an operator", () => {
    vim("a|bcdefghij").keys("dg$").is("a|fghij");
  });

  it("gm goes half a screen width along, with N cursors", () => {
    const long = "a".repeat(30);
    harness(`|${long}\n|abc`, { view: { width: 20 } })
      .keys("gm")
      .is(`${"a".repeat(10)}|${"a".repeat(20)}\nab|c`);
  });

  it("gm goes half way along the row", () => {
    vim("|abcdefghijkl", 8).keys("gm").is("abcd|efghijkl");
    // a row shorter than half the screen: its last character (Vim's)
    vim("abcdefgh|ijkl", 8).keys("gm").is("abcdefghijk|l");
  });

  it("move every cursor", () => {
    vim("abc|defghij\nxy|z").keys("g0").is("|abcdefghij\n|xyz");
    vim("|abcdefghijkl\n|xyz").keys("g$").is("abcd|efghijkl\nxy|z");
  });
});

describe("H M L", () => {
  const rows = (n: number, cursor: number) =>
    Array.from({ length: n }, (_, i) =>
      i + 1 === cursor ? `|${String(i + 1)}` : String(i + 1),
    ).join("\n");

  it("go to the top, middle and bottom row of the window", () => {
    vim(rows(8, 1), 5, 4).keys("L").is(rows(8, 4));
    vim(rows(8, 4), 5, 4).keys("H").is(rows(8, 1));
    vim(rows(8, 1), 5, 4).keys("M").is(rows(8, 2));
  });

  it("take a count from the top or the bottom", () => {
    vim(rows(8, 1), 5, 4).keys("3H").is(rows(8, 3));
    vim(rows(8, 1), 5, 4).keys("2L").is(rows(8, 3));
    vim(rows(8, 1), 5, 4).keys("9H").is(rows(8, 4));
  });

  it("follow a scrolled window", () => {
    const v = vim(rows(8, 1), 5, 4);
    v.view.top = 5;
    v.keys("H").is(rows(8, 5));
    v.keys("L").is(rows(8, 8));
  });

  it("M is the middle of the text when the window is not full", () => {
    vim(rows(3, 1), 5, 10).keys("M").is(rows(3, 2));
  });

  it("count screen rows of a wrapped line", () => {
    // rows: abcde / fghij / k, so L of three is the line below
    vim("|abcdefghij\nk", 5, 3).keys("L").is("abcdefghij\n|k");
    vim("abcdefghij\n|k", 5, 3).keys("2H").is("|abcdefghij\nk");
  });

  it("keep the column with 'startofline' off, as j does", () => {
    vim("ab|cd\nefgh\nijkl", 10, 3).keys("L").is("abcd\nefgh\nij|kl");
    harness("ab|cd\n  efgh", {
      options: { "editor.start_of_line": true },
      view: { height: 2 },
    })
      .keys("L")
      .is("abcd\n  |efgh");
  });

  it("are linewise for an operator", () => {
    vim("1\n|2\n3\n4\n5", 5, 3).keys("dL").is("1\n|4\n5");
  });

  describe("with editor.scroll_off", () => {
    /** Ten rows of thirty lines from `top`, three of them the margin. */
    const from = (top: number, keys: string) => {
      const v = harness(rows(30, top + 5), {
        view: { height: 10 },
        options: { "editor.scroll_off": 3 },
      });
      v.view.top = top;
      return v.keys(keys);
    };

    it.each([
      ["H", 8],
      ["3H", 8],
      ["5H", 9],
      ["9H", 11],
      ["M", 9],
      ["L", 11],
      ["3L", 11],
      ["6L", 9],
      ["9L", 8],
    ])("%s keeps to the rows inside the margin", (keys, line) => {
      // 5..14 on screen
      const v = from(5, keys);
      v.is(rows(30, line));
      expect(v.view.top).toBe(5);
    });

    it("has no margin at the file's first and last line", () => {
      from(1, "H").is(rows(30, 1));
      from(1, "2H").is(rows(30, 2));
      from(1, "L").is(rows(30, 7));
      from(21, "L").is(rows(30, 30));
      from(21, "2L").is(rows(30, 29));
      from(21, "H").is(rows(30, 24));
    });

    it("has none for an operator", () => {
      const v = harness("1\n2\n3\n4\n|5\n6\n7\n8\n9", {
        view: { height: 6 },
        options: { "editor.scroll_off": 2 },
        entries: [del],
      });
      v.view.top = 3;
      v.keys("dH").is("1\n2\n|6\n7\n8\n9");
    });
  });

  it("pass over a line that begins above the rows the cursor keeps to", () => {
    // rows: 1 / abcde / fghij / klmno / 3 / 4 / 5 / 6 / 7 / 8
    const text = "1\nabcdefghijklmno\n3\n|4\n5\n6\n7\n8";
    const third = "1\nabcdefghijklmno\n|3\n4\n5\n6\n7\n8";
    const cut = vim(text, 5, 6);
    cut.view.top = 3;
    cut.keys("H").is(third);
    const margin = harness(text, {
      view: { wrap: 5, height: 6 },
      options: { "editor.scroll_off": 2 },
    });
    margin.view.top = 2;
    margin.keys("H").is(third);
  });

  it("collapse the cursors to the primary's", () => {
    vim("1|\n2‖\n3|\n4", 5, 4).keys("H").is("‖1\n2\n3\n4");
    vim("1|\n2‖\n3|\n4", 5, 4).keys("L").is("1\n2\n3\n‖4");
  });
});
