import { describe, expect, it } from "vitest";
import { vim as harness } from "../vim.testKit";

/** `n` numbered lines, the cursor at `col` (0-based) of line `at`, in a window `height` rows high. */
function numbered(
  n: number,
  at: number,
  height = 10,
  col = 0,
  mode?: "visual",
) {
  const text = Array.from({ length: n }, (_, i) => {
    const line = `${String(i + 1).padStart(2, "0")}abcd`;
    return i + 1 === at ? line.slice(0, col) + "|" + line.slice(col) : line;
  }).join("\n");
  return harness(text, { view: { height }, mode });
}

/** The line the primary is on, and the first visible row. */
function where(v: ReturnType<typeof harness>): { line: number; top: number } {
  const { cursors } = v.cursors;
  return { line: cursors[v.cursors.primary].head.lineNumber, top: v.view.top };
}

describe("CTRL-D CTRL-U", () => {
  it("scroll half a window and move the cursor as far", () => {
    const v = numbered(30, 1);
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 6, top: 6 });
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 11, top: 11 });
    v.keys("<C-u>");
    expect(where(v)).toEqual({ line: 6, top: 6 });
  });

  it("half the window's height, also near the end of the file", () => {
    // 10 rows high, lines 25..30 on screen: still 5 rows a step
    const v = numbered(30, 25);
    v.keys("zt");
    expect(v.view.visibleViewLines()).toEqual({ first: 25, last: 30 });
    v.keys("<C-u>");
    expect(where(v).line).toBe(20);
    const w = numbered(30, 22);
    w.view.top = 22;
    w.keys("<C-d>");
    expect(where(w).line).toBe(27);
    // N cursors move by the same amount
    const n = harness("|1\n2\n|3\n4\n5\n6\n7\n8", { view: { height: 4 } });
    n.keys("<C-d>").is("1\n2\n|3\n4\n|5\n6\n7\n8");
  });

  it("keep the column (curswant)", () => {
    numbered(30, 1, 10, 3)
      .keys("<C-d>")
      .is(
        Array.from({ length: 30 }, (_, i) => {
          const line = `${String(i + 1).padStart(2, "0")}abcd`;
          return i + 1 === 6 ? line.slice(0, 3) + "|" + line.slice(3) : line;
        }).join("\n"),
      );
  });

  it("take the first non-blank with 'startofline'", () => {
    harness("|a\n  b\n  c\n  d", {
      view: { height: 2 },
      options: { "editor.start_of_line": true },
    })
      .keys("<C-d>")
      .is("a\n  |b\n  c\n  d");
  });

  it("a count sets the amount for the keys after it", () => {
    const v = numbered(30, 1);
    v.keys("3<C-d>");
    expect(where(v)).toEqual({ line: 4, top: 4 });
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 7, top: 7 });
    v.keys("<C-u>");
    expect(where(v)).toEqual({ line: 4, top: 4 });
  });

  it("stop scrolling at the end of the file but move the cursor on", () => {
    const v = numbered(30, 18);
    v.view.top = 18;
    v.keys("<C-d>");
    // the window shows 18..27, the end at 30: three lines to scroll
    expect(where(v)).toEqual({ line: 23, top: 21 });
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 28, top: 21 });
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 30, top: 21 });
    expect(v.engine.lastFailed).toBe(false);
    v.keys("<C-d>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("CTRL-U stops at the top and fails on the first line", () => {
    const v = numbered(30, 3);
    v.keys("<C-u>");
    expect(where(v)).toEqual({ line: 1, top: 1 });
    v.keys("<C-u>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("count view rows: a wrapped line is as many rows as it wraps to", () => {
    const v = harness("|abcdefghij\nxy\nz\nw", {
      view: { wrap: 5, height: 4 },
    });
    // rows: abcde / fghij / xy / z / w; half a window is 2 rows
    v.keys("<C-d>");
    expect(where(v)).toEqual({ line: 2, top: 2 });
  });

  it("move every cursor, and scroll with the primary", () => {
    const v = harness(
      Array.from({ length: 20 }, (_, i) =>
        i === 0 ? "|a" : i === 1 ? "‖b" : "c",
      ).join("\n"),
      { view: { height: 4 } },
    );
    v.keys("<C-d>");
    expect(v.cursors.cursors.map((c) => c.head.lineNumber)).toEqual([3, 4]);
    expect(v.view.top).toBe(3);
  });

  it("extend a selection in visual mode", () => {
    const v = numbered(30, 1, 10, 0, "visual");
    v.keys("<C-d>");
    expect(v.mode).toBe("visual");
    const c = v.cursors.cursors[0];
    expect(c.anchor.lineNumber).toBe(1);
    expect(c.head.lineNumber).toBe(6);
  });
});

describe("CTRL-E", () => {
  it("scrolls the text up and keeps the cursor in the window", () => {
    const v = numbered(30, 2);
    v.keys("<C-e>");
    expect(where(v)).toEqual({ line: 2, top: 2 });
    v.keys("3<C-e>");
    expect(where(v)).toEqual({ line: 5, top: 5 });
  });

  it("scrolls until the last line is at the top, and does not fail there", () => {
    const v = numbered(12, 1);
    v.keys("99<C-e>");
    expect(where(v)).toEqual({ line: 12, top: 12 });
    v.keys("<C-e>");
    expect(where(v)).toEqual({ line: 12, top: 12 });
    expect(v.engine.lastFailed).toBe(false);
  });

  it("takes the end of the selection with it in visual mode", () => {
    const v = numbered(30, 1, 10, 0, "visual");
    v.keys("4<C-e>");
    expect(v.mode).toBe("visual");
    const c = v.cursors.cursors[0];
    expect(c.anchor.lineNumber).toBe(1);
    expect(c.head.lineNumber).toBe(5);
  });

  it("is undone by CTRL-Y, the cursor left where it was", () => {
    const v = numbered(30, 6);
    v.keys("2<C-e>2<C-y>");
    expect(where(v)).toEqual({ line: 6, top: 1 });
  });
});

describe("CTRL-Y", () => {
  it("scrolls the text down and keeps the cursor in the window", () => {
    const v = numbered(30, 14);
    v.view.top = 5;
    v.keys("<C-y>");
    expect(where(v)).toEqual({ line: 13, top: 4 });
    v.keys("3<C-y>");
    expect(where(v)).toEqual({ line: 10, top: 1 });
  });

  it("leaves the cursor alone while it is in the window", () => {
    const v = numbered(30, 6);
    v.view.top = 5;
    v.keys("<C-y>");
    expect(where(v)).toEqual({ line: 6, top: 4 });
  });

  it("does nothing at the top of the file, and does not fail", () => {
    const v = numbered(30, 1);
    v.keys("<C-y>");
    expect(where(v)).toEqual({ line: 1, top: 1 });
    expect(v.engine.lastFailed).toBe(false);
  });

  it("leaves the last line alone while the end of the file is on screen", () => {
    const v = numbered(30, 30);
    v.view.top = 25;
    // 25..30 on screen in a window of ten rows: one row up, 30 is still on it
    v.keys("<C-y>");
    expect(where(v)).toEqual({ line: 30, top: 24 });
  });

  it("moves only the primary cursor", () => {
    const v = harness(
      Array.from({ length: 20 }, (_, i) =>
        i === 6 ? "|a" : i === 8 ? "‖b" : "c",
      ).join("\n"),
      { view: { height: 4 } },
    );
    v.view.top = 6;
    v.keys("<C-y>");
    // the window is now 5..8: the primary (9) moves to 8, the other stays
    expect(v.cursors.cursors.map((c) => c.head.lineNumber)).toEqual([7, 8]);
    expect(v.view.top).toBe(5);
  });
});

describe("editor.scroll_off", () => {
  const off = (at: number, top: number) => {
    const text = Array.from({ length: 30 }, (_, i) =>
      i + 1 === at ? "|x" : "x",
    ).join("\n");
    const v = harness(text, {
      view: { height: 10 },
      options: { "editor.scroll_off": 3 },
    });
    v.view.top = top;
    return v;
  };

  it("keeps the cursor that many rows from the window's edges", () => {
    // 5..14 on screen: rows 8 to 11 are the cursor's
    const down = off(8, 5).keys("<C-e>");
    expect(where(down)).toEqual({ line: 9, top: 6 });
    const up = off(11, 5).keys("<C-y>");
    expect(where(up)).toEqual({ line: 10, top: 4 });
    const page = off(8, 5).keys("<C-f>");
    expect(where(page)).toEqual({ line: 16, top: 13 });
  });

  it("not at the file's first and last row", () => {
    const top = off(8, 5).keys("9<C-y>");
    expect(where(top)).toEqual({ line: 7, top: 1 });
    top.keys("gg<C-y>");
    expect(where(top)).toEqual({ line: 1, top: 1 });
    const end = off(30, 21).keys("2<C-e>");
    expect(where(end)).toEqual({ line: 30, top: 23 });
  });
});

describe("<C-f> <C-b>, <PageDown> <PageUp>", () => {
  it.each([
    ["<C-f>", "<C-b>"],
    ["<PageDown>", "<PageUp>"],
    ["<S-Down>", "<S-Up>"],
  ])("%s and %s are one pair", (down, up) => {
    const v = numbered(60, 1);
    v.keys(`2${down}`);
    expect(where(v)).toEqual({ line: 17, top: 17 });
    v.keys(up);
    expect(where(v)).toEqual({ line: 17, top: 9 });
  });

  it("scroll a window less two rows, the cursor to the new top", () => {
    const v = numbered(40, 1);
    v.keys("<PageDown>");
    expect(where(v)).toEqual({ line: 9, top: 9 });
    v.keys("<PageDown>");
    expect(where(v)).toEqual({ line: 17, top: 17 });
    v.keys("<PageUp>");
    // the window is 9..18: the cursor was at 17 and stays
    expect(where(v)).toEqual({ line: 17, top: 9 });
    v.keys("<PageUp>");
    expect(where(v)).toEqual({ line: 10, top: 1 });
  });

  it("scroll a whole window's page with the end of the file on screen, the primary alone moving", () => {
    const v = harness(
      Array.from({ length: 40 }, (_, i) =>
        i === 36 ? "‖x" : i === 38 ? "|y" : String(i + 1),
      ).join("\n"),
      { view: { height: 10 } },
    );
    v.view.top = 35;
    // rows 35..40 on screen, but the window is ten rows: a page is eight
    v.keys("<PageUp>");
    expect(v.view.top).toBe(27);
    expect(v.cursors.cursors.map((c) => c.head.lineNumber)).toEqual([36, 39]);
    expect(v.cursors.primary).toBe(0);
  });

  it("take a count of pages", () => {
    const v = numbered(60, 1);
    v.keys("2<PageDown>");
    expect(where(v)).toEqual({ line: 17, top: 17 });
  });

  it("fail at the end and at the start of the file", () => {
    const v = numbered(5, 1);
    v.keys("<PageUp>");
    expect(v.engine.lastFailed).toBe(true);
    // the whole file on screen: a page down puts its last line at the top
    v.keys("<PageDown>");
    expect(where(v)).toEqual({ line: 5, top: 5 });
    v.keys("<PageDown>");
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe("zt zz zb", () => {
  it("put the cursor's line at the top, middle and bottom", () => {
    const v = numbered(40, 15);
    v.keys("zt");
    expect(where(v)).toEqual({ line: 15, top: 15 });
    v.keys("zz");
    expect(where(v)).toEqual({ line: 15, top: 10 });
    v.keys("zb");
    expect(where(v)).toEqual({ line: 15, top: 6 });
  });

  it("leave the cursor, and its column", () => {
    numbered(40, 15, 10, 4)
      .keys("zt")
      .is(
        Array.from({ length: 40 }, (_, i) => {
          const line = `${String(i + 1).padStart(2, "0")}abcd`;
          return i + 1 === 15 ? line.slice(0, 4) + "|" + line.slice(4) : line;
        }).join("\n"),
      );
  });

  it("take a line number, the cursor going there at its column", () => {
    const v = numbered(40, 1, 10, 3);
    v.keys("20zt");
    expect(where(v)).toEqual({ line: 20, top: 20 });
    expect(v.cursors.cursors[0].head.column).toBe(4);
    v.keys("30zb");
    expect(where(v)).toEqual({ line: 30, top: 21 });
    v.keys("99zz");
    expect(where(v)).toEqual({ line: 40, top: 35 });
  });

  it("z<CR> z. z- go to the first non-blank as well", () => {
    const text = (at: number) =>
      Array.from({ length: 30 }, (_, i) =>
        i + 1 === at ? "  |ab" : "  ab",
      ).join("\n");
    const start = (c: string) =>
      harness(text(1).replace("  |ab", "|  ab"), { view: { height: 10 } }).keys(
        c,
      );
    const a = start("12z<CR>");
    a.is(text(12));
    expect(a.view.top).toBe(12);
    const b = start("12z.");
    b.is(text(12));
    expect(b.view.top).toBe(7);
    const c = start("12z-");
    c.is(text(12));
    expect(c.view.top).toBe(3);
    // no count: the cursor's own line
    const d = harness("  ab\n|  ab", { view: { height: 10 } }).keys("z<CR>");
    d.is("  ab\n  |ab");
  });

  it("scroll to the row of the line: the last row for zb", () => {
    const v = harness("a\n|abcdefghij\nz", { view: { wrap: 5, height: 2 } });
    v.keys("zt");
    expect(v.view.top).toBe(2);
    v.keys("zb");
    // the line's last row (3) at the bottom of a window of 2
    expect(v.view.top).toBe(2);
    // zz centres the cursor's row (2) in a window of 2
    v.keys("zz");
    expect(v.view.top).toBe(1);
  });

  it("a count collapses the cursors to the primary's line; no count keeps them", () => {
    const v = harness(
      Array.from({ length: 30 }, (_, i) =>
        i === 4 ? "|a" : i === 5 ? "‖b" : "c",
      ).join("\n"),
      { view: { height: 10 } },
    );
    v.keys("zt");
    expect(v.cursors.cursors).toHaveLength(2);
    expect(v.view.top).toBe(6);
    v.keys("12zt");
    expect(v.cursors.cursors).toHaveLength(1);
    expect(where(v)).toEqual({ line: 12, top: 12 });
  });

  it("z<CR> moves every cursor to its line's first non-blank", () => {
    harness("  a|b\n  c|d\n", { view: { height: 10 } })
      .keys("z<CR>")
      .is("  |ab\n  |cd\n");
  });
});

describe("scrolls animate: each command computes from where the last one put the window", () => {
  // `MonacoView` animates a scroll and reports the window at the
  // animation's target (`monaco/view.test.ts`); `FakeView` is always there.
  // So a key pressed mid-animation sees what these see.
  it("CTRL-D CTRL-D lands exactly two half windows down; CTRL-U one back", () => {
    const v = numbered(100, 1);
    v.keys("<C-d><C-d>");
    expect(where(v)).toEqual({ line: 11, top: 11 });
    v.keys("<C-d><C-d><C-d><C-u>");
    expect(where(v)).toEqual({ line: 21, top: 21 });
  });

  it("H M L right after zt, CTRL-Y and <PageDown>", () => {
    const v = numbered(100, 50);
    v.keys("ztL");
    expect(where(v)).toEqual({ line: 59, top: 50 });
    v.keys("H");
    expect(where(v).line).toBe(50);
    v.keys("<C-y><C-y>M");
    expect(where(v)).toEqual({ line: 52, top: 48 });
    v.keys("<PageDown>H");
    expect(where(v)).toEqual({ line: 56, top: 56 });
  });

  it("G then CTRL-U, gg then CTRL-D: from the revealed window", () => {
    const v = numbered(100, 1);
    v.keys("G");
    expect(v.view.visibleViewLines().last).toBe(100);
    v.keys("<C-u>");
    expect(where(v)).toEqual({ line: 95, top: 86 });
    v.keys("gg<C-d>");
    expect(where(v)).toEqual({ line: 6, top: 6 });
  });
});
