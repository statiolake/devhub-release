import { describe, it } from "vitest";
import { vim } from "./testing/vim";

// What the view reports of the mouse (`Engine.handleViewCursors`), as Vim's
// mouse does it (`:help visual-mode`, `:help mouse-using`).

const select = (anchor: [number, number], head: [number, number]) => ({
  cursors: [
    {
      anchor: { lineNumber: anchor[0], column: anchor[1] },
      head: { lineNumber: head[0], column: head[1] },
    },
  ],
  primary: 0,
});

describe("the mouse's selections", () => {
  it("a triple-click's selection is visual line mode", () => {
    const v = vim("|abc\ndef");
    v.engine.handleViewCursors(select([1, 1], [1, 4]), "line");
    v.isMode("visualLine");
    v.keys("d").is("de|f");
  });

  it("a double-click's (a word) is visual mode", () => {
    const v = vim("|abc def");
    v.engine.handleViewCursors(select([1, 5], [1, 7]));
    v.isMode("visual").keys("d").is("abc| ");
  });

  it("a drag in insert mode is (insert) visual: its command goes back to the insert", () => {
    const v = vim("abc def|").keys("A");
    v.engine.handleViewCursors(select([1, 1], [1, 3]));
    v.isMode("visual");
    v.keys("d").isMode("insert").keys("X<Esc>").is("|X def");
  });

  it("<Esc> in (insert) visual goes back to the insert, and so does a click", () => {
    const v = vim("abc def|").keys("A");
    v.engine.handleViewCursors(select([1, 1], [1, 3]));
    v.keys("<Esc>").isMode("insert");
    const w = vim("abc def|").keys("A");
    w.engine.handleViewCursors(select([1, 1], [1, 3]));
    w.engine.handleViewCursors(select([1, 5], [1, 5]));
    w.isMode("insert").keys("X<Esc>").is("abc |Xdef");
  });
});
