import { describe, expect, it } from "vitest";
import { StringBuffer } from "../stringBuffer";
import { FakeView } from "./fakeView";

const caret = (lineNumber: number, column: number) => ({
  cursors: [
    { head: { lineNumber, column }, anchor: { lineNumber, column }, wantX: 0 },
  ],
  primary: 0,
});

describe("the fake view's geometry", () => {
  const buffer = new StringBuffer("abcdefgh\n\nx\tyz\n漢字かな");
  const view = new FakeView(buffer, { wrap: 3, height: 4 });

  it("wraps lines at a fixed width, in cells", () => {
    // "abcdefgh" in rows of three: abc, def, gh; then the empty line
    expect(view.viewLineRange(1)).toMatchObject({
      startLineNumber: 1,
      startColumn: 1,
      endColumn: 4,
    });
    expect(view.viewLineRange(3)).toMatchObject({
      startLineNumber: 1,
      startColumn: 7,
      endColumn: 9,
    });
    expect(view.viewLineRange(4)).toMatchObject({
      startLineNumber: 2,
      startColumn: 1,
      endColumn: 1,
    });
    // wide characters take two cells: one per row of three
    const last = view.viewLineCount();
    expect(view.viewLineRange(last)).toMatchObject({
      startLineNumber: 4,
      startColumn: 4,
      endColumn: 5,
    });
  });

  it("converts model and view positions", () => {
    expect(view.modelToView({ lineNumber: 1, column: 5 })).toEqual({
      viewLine: 2,
      column: 2,
    });
    expect(view.viewToModel({ viewLine: 2, column: 2 })).toEqual({
      lineNumber: 1,
      column: 5,
    });
    // the line end is on the last row
    expect(view.modelToView({ lineNumber: 1, column: 9 })).toEqual({
      viewLine: 3,
      column: 3,
    });
  });

  it("measures x in cells from the row's start, and finds the position at an x", () => {
    expect(view.xOf({ lineNumber: 1, column: 5 })).toBe(1);
    expect(view.xOf({ lineNumber: 4, column: 2 })).toBe(0);
    expect(view.positionAtX(1, 1.5)).toEqual({ lineNumber: 1, column: 2 });
    // beyond an earlier row's end: its last grapheme; beyond the last row's: the line end
    expect(view.positionAtX(1, 9)).toEqual({ lineNumber: 1, column: 3 });
    expect(view.positionAtX(3, 9)).toEqual({ lineNumber: 1, column: 9 });
  });

  it("scrolls and reveals", () => {
    const v = new FakeView(buffer, { wrap: 3, height: 4 });
    expect(v.visibleViewLines()).toEqual({ first: 1, last: 4 });
    v.scrollByViewLines(2);
    expect(v.top).toBe(3);
    v.reveal({ lineNumber: 1, column: 1 }, "minimal");
    expect(v.top).toBe(1);
    v.reveal({ lineNumber: 4, column: 1 }, "centerIfOutside");
    expect(v.visibleViewLines().first).toBeGreaterThan(1);
    v.scrollToViewLine(2, "top");
    expect(v.top).toBe(2);
  });
});

describe("the fake view's insert primitives", () => {
  it("type at every cursor, and keep the indent on a new line", () => {
    const buffer = new StringBuffer("  ab\ncd");
    const view = new FakeView(buffer);
    view.showCursors(caret(1, 4), "insert");
    view.insert.type("x");
    view.insert.newline();
    view.insert.type("y");
    expect(buffer.getValue()).toBe("  ax\n  yb\ncd");
    expect(view.insert.cursors().cursors[0].head).toEqual({
      lineNumber: 2,
      column: 4,
    });
    view.insert.deleteLeft();
    view.insert.deleteLeft();
    view.insert.deleteLeft();
    view.insert.deleteLeft();
    expect(buffer.getValue()).toBe("  axb\ncd");
    view.insert.deleteRight();
    expect(buffer.getValue()).toBe("  ax\ncd");
    view.insert.deleteRight();
    expect(buffer.getValue()).toBe("  axcd");
  });

  it("tab to the next stop, outdent one level", () => {
    const buffer = new StringBuffer("a", {
      options: { tabSize: 4, insertSpaces: true },
    });
    const view = new FakeView(buffer);
    view.showCursors(caret(1, 2), "insert");
    view.insert.tab();
    expect(buffer.getValue()).toBe("a   ");
    view.insert.type("b");
    view.showCursors(caret(1, 1), "insert");
    view.insert.tab();
    expect(buffer.getValue()).toBe("    a   b");
    view.insert.outdent();
    expect(buffer.getValue()).toBe("a   b");
  });

  it("refuses a line break through type", () => {
    const view = new FakeView(new StringBuffer("a"));
    view.showCursors(caret(1, 1), "insert");
    expect(() => view.insert.type("\n")).toThrow(/newline/u);
  });
});
