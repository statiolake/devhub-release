import { describe, expect, it } from "vitest";
import {
  clamp,
  clampPos,
  forEachCursor,
  mapPos,
  mapThroughEdits,
  moveCursors,
  normalise,
} from "./cursors";
import { StringBuffer } from "./stringBuffer";
import type { Cursor, CursorSet, Mode, Pos, Range, TextEdit } from "./types";
import { parse, print } from "./testing/notation";

const p = (lineNumber: number, column: number): Pos => ({ lineNumber, column });
const r = (sl: number, sc: number, el: number, ec: number): Range => ({
  startLineNumber: sl,
  startColumn: sc,
  endLineNumber: el,
  endColumn: ec,
});
const edit = (range: Range, text: string): TextEdit => ({ range, text });

/** A cursor set from notation, each cursor's wantX its index (to see whose survives). */
function set(notation: string): { text: string; set: CursorSet } {
  const parsed = parse(notation);
  return {
    text: parsed.text,
    set: {
      cursors: parsed.cursors.cursors.map(
        (c, i): Cursor => ({ ...c, wantX: i }),
      ),
      primary: parsed.cursors.primary,
    },
  };
}

function show(text: string, s: CursorSet, mode: Mode): string {
  return print(text, s, { visual: mode.startsWith("visual") });
}

/** `notation`'s set normalised in `mode`, as notation. */
function normalised(notation: string, mode: Mode): string {
  const { text, set: s } = set(notation);
  return show(text, normalise(s, mode), mode);
}

describe("normalise", () => {
  it("sorts by head and keeps the primary", () => {
    const s: CursorSet = {
      cursors: [
        { head: p(2, 1), anchor: p(2, 1), wantX: 0 },
        { head: p(1, 2), anchor: p(1, 2), wantX: 1 },
        { head: p(1, 1), anchor: p(1, 1), wantX: 2 },
      ],
      primary: 0,
    };
    expect(show("ab\ncd", normalise(s, "normal"), "normal")).toBe("|a|b\n‖cd");
  });

  it("merges equal heads; the primary survives a merge", () => {
    const s: CursorSet = {
      cursors: [
        { head: p(1, 2), anchor: p(1, 2), wantX: 0 },
        { head: p(1, 3), anchor: p(1, 3), wantX: 1 },
        { head: p(1, 2), anchor: p(1, 2), wantX: 2 },
      ],
      primary: 2,
    };
    const merged = normalise(s, "normal");
    expect(show("abc", merged, "normal")).toBe("a‖b|c");
    // the merged cursor is the primary's: its curswant
    expect(merged.cursors[0].wantX).toBe(2);
  });

  it("leaves one cursor and distinct cursors alone", () => {
    expect(normalised("a|b", "normal")).toBe("a|b");
    expect(normalised("|a‖b|c", "normal")).toBe("|a‖b|c");
  });

  it("merges overlapping selections, inclusive; adjacent ones stay apart", () => {
    expect(normalised("[ab|c]de", "visual")).toBe("[ab|c]de");
    // [abc] and [cde] share c
    const { text, set: s } = set("[abc]de");
    const two: CursorSet = {
      cursors: [s.cursors[0], { head: p(1, 5), anchor: p(1, 3), wantX: 9 }],
      primary: 1,
    };
    const merged = normalise(two, "visual");
    expect(show(text, merged, "visual")).toBe("[abcd|e]");
    expect(merged.cursors[0].wantX).toBe(9);
    // a backward primary keeps the merged selection backward
    const back: CursorSet = {
      cursors: [s.cursors[0], { head: p(1, 3), anchor: p(1, 5), wantX: 9 }],
      primary: 1,
    };
    expect(show(text, normalise(back, "visual"), "visual")).toBe("[|abcde]");
    expect(normalised("[ab][cd]e", "visual")).toBe("[a‖b][c|d]e");
  });

  it("merges a caret inside a selection, and selections that touch at one grapheme", () => {
    const { text, set: s } = set("[abc|d]");
    const withCaret: CursorSet = {
      cursors: [s.cursors[0], { head: p(1, 2), anchor: p(1, 2), wantX: 5 }],
      primary: 0,
    };
    expect(show(text, normalise(withCaret, "visual"), "visual")).toBe(
      "[abc|d]",
    );
  });

  it("in visualLine mode, selections on one line are one", () => {
    const s: CursorSet = {
      cursors: [
        { head: p(1, 1), anchor: p(1, 1), wantX: 0 },
        { head: p(1, 3), anchor: p(1, 3), wantX: 1 },
        { head: p(2, 1), anchor: p(2, 1), wantX: 2 },
      ],
      primary: 1,
    };
    const merged = normalise(s, "visualLine");
    expect(merged.cursors.map((c) => c.head)).toEqual([p(1, 3), p(2, 1)]);
    expect(merged.primary).toBe(0);
    expect(normalise(s, "visual").cursors).toHaveLength(3);
  });

  it("refuses a set with no cursor or no primary", () => {
    expect(() => normalise({ cursors: [], primary: 0 }, "normal")).toThrow();
    expect(() =>
      normalise(
        { cursors: [{ head: p(1, 1), anchor: p(1, 1), wantX: 0 }], primary: 1 },
        "normal",
      ),
    ).toThrow();
  });
});

describe("clamp: the caret rule", () => {
  const b = new StringBuffer("abc\n\n😀éx\nab👨‍👩‍👧");

  it("an empty line: column 1 in every mode", () => {
    for (const mode of ["normal", "visual", "insert"] as const) {
      expect(clampPos(b, p(2, 5), mode)).toEqual(p(2, 1));
    }
  });

  it("the end of a line: on the last grapheme in normal mode, the line end in insert and visual mode", () => {
    expect(clampPos(b, p(1, 4), "normal")).toEqual(p(1, 3));
    expect(clampPos(b, p(1, 99), "normal")).toEqual(p(1, 3));
    expect(clampPos(b, p(1, 4), "insert")).toEqual(p(1, 4));
    expect(clampPos(b, p(1, 4), "replace")).toEqual(p(1, 4));
    expect(clampPos(b, p(1, 4), "visual")).toEqual(p(1, 4));
    expect(clampPos(b, p(4, 9), "normal")).toEqual(p(4, 3));
  });

  it("emoji and combining marks: the start of the grapheme, never inside it", () => {
    // line 3: 😀 = columns 1-2, é = 3-4 (e and the combining acute), x = 5
    expect(clampPos(b, p(3, 2), "normal")).toEqual(p(3, 1));
    expect(clampPos(b, p(3, 4), "normal")).toEqual(p(3, 3));
    expect(clampPos(b, p(3, 4), "insert")).toEqual(p(3, 3));
    expect(clampPos(b, p(3, 5), "normal")).toEqual(p(3, 5));
    expect(clampPos(b, p(3, 99), "normal")).toEqual(p(3, 5));
    // a ZWJ family is one grapheme of eight code units
    expect(clampPos(b, p(4, 6), "normal")).toEqual(p(4, 3));
  });

  it("lines out of range come back into it; a position that is no number throws", () => {
    expect(clampPos(b, p(0, 2), "normal")).toEqual(p(1, 2));
    expect(clampPos(b, p(9, 1), "normal")).toEqual(p(4, 1));
    expect(() => clampPos(b, p(1, Number.NaN), "normal")).toThrow();
  });

  it("a set: no selection outside visual mode, and cursors brought together are merged", () => {
    const s: CursorSet = {
      cursors: [
        { head: p(1, 3), anchor: p(1, 1), wantX: 0 },
        { head: p(1, 9), anchor: p(1, 9), wantX: 1 },
      ],
      primary: 1,
    };
    const normal = clamp(b, s, "normal");
    expect(normal.cursors).toEqual([
      { head: p(1, 3), anchor: p(1, 3), wantX: 1 },
    ]);
    expect(normal.primary).toBe(0);
    // in visual mode the line end is a place of its own, next to [abc]
    const visual = clamp(b, s, "visual");
    expect(visual).toEqual({
      cursors: [
        { head: p(1, 3), anchor: p(1, 1), wantX: 0 },
        { head: p(1, 4), anchor: p(1, 4), wantX: 1 },
      ],
      primary: 1,
    });
  });
});

describe("mapping through edits", () => {
  const cursor = p(1, 5); // "abcd|efgh"

  it("an edit after the position leaves it", () => {
    expect(mapPos(cursor, [edit(r(1, 6, 1, 7), "XYZ")])).toEqual({
      pos: cursor,
      deleted: false,
    });
    expect(mapPos(cursor, [edit(r(2, 1, 2, 1), "x\ny")])).toEqual({
      pos: cursor,
      deleted: false,
    });
  });

  it("inserts and deletes before it move it", () => {
    expect(mapPos(cursor, [edit(r(1, 1, 1, 1), "XY")]).pos).toEqual(p(1, 7));
    expect(mapPos(cursor, [edit(r(1, 2, 1, 4), "")]).pos).toEqual(p(1, 3));
    expect(mapPos(cursor, [edit(r(1, 2, 1, 2), "x\nyy")]).pos).toEqual(p(2, 6));
    // a line above, deleted or inserted
    expect(mapPos(p(3, 2), [edit(r(1, 1, 2, 1), "")]).pos).toEqual(p(2, 2));
    expect(mapPos(p(3, 2), [edit(r(1, 1, 1, 1), "new\n")]).pos).toEqual(
      p(4, 2),
    );
    // a deletion that joins the line above onto the position's line
    expect(mapPos(p(2, 3), [edit(r(1, 3, 2, 1), "")]).pos).toEqual(p(1, 5));
  });

  it("an insert exactly at it: after it by default, before it with left gravity", () => {
    expect(mapPos(cursor, [edit(r(1, 5, 1, 5), "XY")]).pos).toEqual(p(1, 7));
    expect(mapPos(cursor, [edit(r(1, 5, 1, 5), "XY")], "left").pos).toEqual(
      cursor,
    );
    // a replacement starting at it never moves it; one ending at it does
    expect(mapPos(cursor, [edit(r(1, 5, 1, 7), "X")]).pos).toEqual(cursor);
    expect(mapPos(cursor, [edit(r(1, 3, 1, 5), "XYZ")], "left").pos).toEqual(
      p(1, 6),
    );
  });

  it("inside a replaced range: the start of the new text, marked deleted", () => {
    expect(mapPos(cursor, [edit(r(1, 3, 1, 7), "Z")])).toEqual({
      pos: p(1, 3),
      deleted: true,
    });
    expect(mapPos(p(2, 2), [edit(r(1, 1, 3, 1), "")])).toEqual({
      pos: p(1, 1),
      deleted: true,
    });
  });

  it("a batch of several edits, in any order, in the coordinates before it", () => {
    const edits = [
      edit(r(1, 7, 1, 8), "LONG"),
      edit(r(1, 1, 1, 1), ">"),
      edit(r(1, 3, 1, 4), ""),
    ];
    // "ab|cdefgh" -> ">a" + "b" + "" ... : the cursor on e (column 5) ends up at column 5
    expect(mapPos(cursor, edits).pos).toEqual(p(1, 5));
    expect(mapPos(p(1, 9), edits).pos).toEqual(p(1, 12));
  });

  it("every cursor of a set, curswant kept; normalise merges what met", () => {
    const s: CursorSet = {
      cursors: [
        { head: p(1, 2), anchor: p(1, 2), wantX: 10 },
        { head: p(1, 4), anchor: p(1, 4), wantX: 20 },
        { head: p(2, 1), anchor: p(2, 1), wantX: 30 },
      ],
      primary: 2,
    };
    const mapped = mapThroughEdits(s, [edit(r(1, 2, 1, 4), "")]);
    expect(mapped.cursors.map((c) => [c.head, c.wantX])).toEqual([
      [p(1, 2), 10],
      [p(1, 2), 20],
      [p(2, 1), 30],
    ]);
    expect(normalise(mapped, "normal").cursors).toHaveLength(2);
  });

  it("three cursors typing at once: each moves past what was typed at it and before it", () => {
    const s: CursorSet = {
      cursors: [1, 2, 3].map((line) => ({
        head: p(line, 2),
        anchor: p(line, 2),
        wantX: 0,
      })),
      primary: 0,
    };
    const typed = [1, 2, 3].map((line) => edit(r(line, 2, line, 2), "xy"));
    expect(mapThroughEdits(s, typed).cursors.map((c) => c.head)).toEqual([
      p(1, 4),
      p(2, 4),
      p(3, 4),
    ]);
    const sameLine: CursorSet = {
      cursors: [2, 4].map((column) => ({
        head: p(1, column),
        anchor: p(1, column),
        wantX: 0,
      })),
      primary: 0,
    };
    const both = [edit(r(1, 2, 1, 2), "x"), edit(r(1, 4, 1, 4), "x")];
    expect(mapThroughEdits(sameLine, both).cursors.map((c) => c.head)).toEqual([
      p(1, 3),
      p(1, 6),
    ]);
  });
});

describe("the per-cursor runner", () => {
  const s: CursorSet = {
    cursors: [1, 2, 3].map((line) => ({
      head: p(line, 1),
      anchor: p(line, 1),
      wantX: 0,
    })),
    primary: 1,
  };

  it("runs at every cursor in order; a failure at one leaves that cursor", () => {
    const seen: number[] = [];
    const moved = moveCursors(s, (c, i) => {
      seen.push(i);
      return c.head.lineNumber === 2
        ? undefined
        : { ...c, head: { ...c.head, column: 2 } };
    });
    expect(seen).toEqual([0, 1, 2]);
    expect(moved.failedEverywhere).toBe(false);
    expect(moved.set.cursors.map((c) => c.head)).toEqual([
      p(1, 2),
      p(2, 1),
      p(3, 2),
    ]);
    expect(moved.set.primary).toBe(1);
  });

  it("says when it failed at every cursor", () => {
    expect(forEachCursor(s, () => undefined).failedEverywhere).toBe(true);
    expect(
      forEachCursor(s, (_c, i) => (i === 2 ? "found" : undefined)),
    ).toEqual({
      results: [undefined, undefined, "found"],
      failedEverywhere: false,
    });
  });

  it("a throw is a bug and is not swallowed", () => {
    expect(() =>
      forEachCursor(s, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
  });
});
