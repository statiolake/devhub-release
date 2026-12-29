import { describe, expect, it } from "vitest";
import {
  extendTo,
  gridRows,
  lineAt,
  onScreen,
  routeMouse,
  selectedText,
  selectionSpans,
  wordAt,
  type MouseFacts,
  type Rows,
  type Selection,
} from "./selection";
import { linkSpan, plainIssueAt, plainPathAt, plainUrlAt } from "./links";
import { applyView, newTerminalView, setMarks } from "./terminalView";

/** Rows from lines of text, a wide character followed by its `""` half. */
function rows(lines: string[], width: number, wrapped: number[] = []): Rows {
  const chars: string[] = [];
  for (const line of lines) {
    const cells: string[] = [];
    for (const ch of line) {
      cells.push(ch);
      if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) cells.push("");
    }
    while (cells.length < width) cells.push(" ");
    chars.push(...cells.slice(0, width));
  }
  return gridRows({ width, height: lines.length, chars }, new Set(wrapped));
}

const sel = (
  anchor: [number, number],
  head: [number, number],
  unit: Selection["unit"] = "cell",
): Selection => ({
  anchor: { x: anchor[0], y: anchor[1] },
  head: { x: head[0], y: head[1] },
  unit,
});

/** The colours of a view's marks, each its own. */
const COLORS = {
  foreground: 0xffffff,
  background: 0,
  selection: 1,
  found: 2,
  current: 3,
  currentText: 4,
};
const NO_MARKS = { selection: [], found: [], current: [], underline: [] };

describe("selection geometry", () => {
  const screen = rows(["$ echo hello-world (x)", "second line", ""], 24);

  it("a drag selects its cells, both ends, in reading order whichever way it went", () => {
    expect(selectedText(sel([2, 0], [5, 0]), screen)).toBe("echo");
    expect(selectedText(sel([5, 0], [2, 0]), screen)).toBe("echo");
    expect(selectionSpans(sel([7, 0], [5, 1]), screen)).toEqual([
      { row: 0, col0: 7, col1: 24 },
      { row: 1, col0: 0, col1: 6 },
    ]);
    // Each row its own line, its trailing blanks dropped.
    expect(selectedText(sel([7, 0], [5, 1]), screen)).toBe(
      "hello-world (x)\nsecond",
    );
  });

  it("a word is a run of word characters, of blanks, or one boundary character", () => {
    expect(wordAt(screen, { x: 9, y: 0 })).toEqual({
      start: { x: 7, y: 0 },
      end: { x: 17, y: 0 },
    });
    expect(selectedText(sel([9, 0], [9, 0], "word"), screen)).toBe(
      "hello-world",
    );
    expect(selectedText(sel([19, 0], [19, 0], "word"), screen)).toBe("(");
    expect(selectedText(sel([20, 0], [20, 0], "word"), screen)).toBe("x");
    // A drag by words takes whole words at both ends.
    expect(selectedText(sel([3, 0], [9, 0], "word"), screen)).toBe(
      "echo hello-world",
    );
  });

  it("a line is the whole row, and the rows a soft wrap goes on in", () => {
    const wrapped = rows(["abcdef", "ghi", "next"], 6, [0]);
    expect(lineAt(wrapped, 1)).toEqual({
      start: { x: 0, y: 0 },
      end: { x: 5, y: 1 },
    });
    expect(selectedText(sel([1, 1], [1, 1], "line"), wrapped)).toBe(
      "abcdefghi",
    );
    expect(selectedText(sel([0, 2], [0, 2], "line"), wrapped)).toBe("next");
    // The blanks a wide character left as it did not fit are not the program's.
    const wide = rows(["ab cd", "日本 x"], 7, [0]);
    expect(selectedText(sel([0, 1], [0, 1], "line"), wide)).toBe("ab cd日本 x");
    // A word goes on across the wrap too.
    expect(selectedText(sel([4, 0], [4, 0], "word"), wrapped)).toBe(
      "abcdefghi",
    );
  });

  it("takes a wide character whole at either edge, and copies it once", () => {
    const cjk = rows(["a日本語b c"], 12);
    // The edges on the right half of 日 and the left half of 語.
    expect(selectionSpans(sel([2, 0], [5, 0]), cjk)).toEqual([
      { row: 0, col0: 1, col1: 7 },
    ]);
    expect(selectedText(sel([2, 0], [5, 0]), cjk)).toBe("日本語");
    // Backwards, the same cells.
    expect(selectedText(sel([5, 0], [2, 0]), cjk)).toBe("日本語");
    // A word of wide characters, clicked on a right half.
    expect(selectedText(sel([4, 0], [4, 0], "word"), cjk)).toBe("a日本語b");
  });

  it("is in the engine's rows: drawn where its rows are on the screen, and copied whole from rows past it", () => {
    // Every row the engine keeps, history first; the screen shows 3…5.
    const engine = rows(
      ["zero", "one", "two-and-", "more", "four   ", "five", "six"],
      8,
      [2],
    );
    const screen = rows(["more", "four   ", "five"], 8);
    const top = 3;
    // Begun on "one" (row 1), extended to "five" (row 5) as the view moved.
    const s = sel([0, 1], [3, 5]);
    // On the screen only the rows it shows are drawn, from their start.
    expect(selectionSpans(onScreen(s, top), screen)).toEqual([
      { row: 0, col0: 0, col1: 8 },
      { row: 1, col0: 0, col1: 8 },
      { row: 2, col0: 0, col1: 4 },
    ]);
    // Copied from the engine's rows: those the screen scrolled past too,
    // the soft wrap joined and the trailing blanks dropped.
    expect(selectedText(s, engine)).toBe("one\ntwo-and-more\nfour\nfive");
    // The other way round, with the head above the screen.
    expect(selectedText(sel([3, 5], [0, 1]), engine)).toBe(
      "one\ntwo-and-more\nfour\nfive",
    );
    // Lines too: a line's soft wrap is read where the screen does not show it.
    expect(selectedText(sel([2, 3], [0, 5], "line"), engine)).toBe(
      "two-and-more\nfour\nfive",
    );
    // Wholly off the screen: nothing drawn, all of it copied.
    expect(selectionSpans(onScreen(sel([0, 0], [2, 1]), top), screen)).toEqual(
      [],
    );
    expect(selectedText(sel([0, 0], [2, 1]), engine)).toBe("zero\none");
  });

  it("a shift-click moves the end nearer the click", () => {
    const s = sel([5, 0], [10, 0]);
    expect(extendTo(s, { x: 2, y: 0 })).toMatchObject({
      anchor: { x: 10, y: 0 },
      head: { x: 2, y: 0 },
    });
    expect(extendTo(s, { x: 14, y: 0 })).toMatchObject({
      anchor: { x: 5, y: 0 },
      head: { x: 14, y: 0 },
    });
  });
});

describe("routeMouse", () => {
  const facts = (over: Partial<MouseFacts>): MouseFacts => ({
    forced: false,
    reports: false,
    ...over,
  });

  it("a shell's gestures are DevHub's selection", () => {
    expect(routeMouse(facts({}))).toBe("devhub");
  });

  it("a program that grabs the mouse gets it; Shift or Option forces DevHub's selection", () => {
    expect(routeMouse(facts({ reports: true }))).toBe("program");
    expect(routeMouse(facts({ reports: true, forced: true }))).toBe("devhub");
  });
});

describe("links", () => {
  it("an OSC 8 link's cells are the run of its id, across rows", () => {
    const screen = rows(["see LINK", "TEXT more"], 8);
    const ids = (x: number, y: number) =>
      (y === 0 && x >= 4) || (y === 1 && x < 4) ? 7 : 0;
    const span = linkSpan(
      screen,
      ids,
      (id) => (id === 7 ? "https://a.example/" : undefined),
      {
        x: 1,
        y: 1,
      },
    );
    expect(span).toEqual({
      uri: "https://a.example/",
      start: { x: 4, y: 0 },
      end: { x: 3, y: 1 },
    });
    expect(linkSpan(screen, ids, () => "x", { x: 0, y: 0 })).toBeUndefined();
  });

  it("finds a plain URL under the pointer, whole across a soft wrap, without the text's punctuation", () => {
    const screen = rows(["go to https://exa", "mple.com/a_(b). ok"], 17, [0]);
    expect(plainUrlAt(screen, { x: 3, y: 1 })).toEqual({
      uri: "https://example.com/a_(b)",
      start: { x: 6, y: 0 },
      end: { x: 13, y: 1 },
    });
    expect(plainUrlAt(screen, { x: 1, y: 0 })).toBeUndefined();
    expect(
      plainUrlAt(rows(["(see https://x.example/y)"], 30), { x: 8, y: 0 })?.uri,
    ).toBe("https://x.example/y");
  });

  it("finds an Issue reference under the pointer, read by the rows above it and then by those under it", () => {
    const context = {
      current: { owner: "example", repository: "devhub" },
      known: [{ owner: "acme", repository: "tracker" }],
    };
    const screen = rows(
      [
        "#41 and #7",
        "tracker#41 open",
        "fix (#41) (#42) C#7",
        "acme/tracker#6",
      ],
      24,
    );
    const at = (x: number, y: number) =>
      plainIssueAt(screen, { x, y }, context);
    // Nothing above the first row: the rows under it say.
    expect(at(1, 0)?.names).toBe("acme/tracker#41");
    expect(at(9, 0)?.names).toBe("acme/tracker#7");
    expect(at(3, 1)).toEqual({
      uri: "https://github.com/acme/tracker/issues/41",
      names: "acme/tracker#41",
      start: { x: 0, y: 1 },
      end: { x: 9, y: 1 },
    });
    expect(at(6, 2)?.names).toBe("acme/tracker#41");
    expect(at(12, 2)?.names).toBe("acme/tracker#42");
    // No clone is named C, and no cell beside a reference is one.
    expect(at(17, 2)).toBeUndefined();
    expect(at(1, 2)).toBeUndefined();
    // With no repository and nothing said, a bare number names nothing.
    expect(
      plainIssueAt(
        rows(["see #9"], 10),
        { x: 5, y: 0 },
        {
          current: undefined,
          known: [],
        },
      ),
    ).toBeUndefined();
  });

  it("finds a file path under the pointer by the conversation's rule: its position with it, whole across a soft wrap, and never a URL", () => {
    const screen = rows(["src/main/a.ts:12:5: error TS1005"], 40);
    expect(plainPathAt(screen, { x: 4, y: 0 })).toEqual({
      path: "src/main/a.ts",
      range: { line: 12, column: 5 },
      start: { x: 0, y: 0 },
      end: { x: 17, y: 0 },
    });
    // The message after the position is not the link's.
    expect(plainPathAt(screen, { x: 22, y: 0 })).toBeUndefined();
    const wrapped = rows(["see this: docs/deci", "sions/layout.md now"], 19, [
      0,
    ]);
    expect(plainPathAt(wrapped, { x: 2, y: 1 })).toMatchObject({
      path: "docs/decisions/layout.md",
      start: { x: 10, y: 0 },
      end: { x: 14, y: 1 },
    });
    expect(
      plainPathAt(rows(["go to https://example.com/a.html"], 40), {
        x: 20,
        y: 0,
      }),
    ).toBeUndefined();
    expect(
      plainPathAt(rows(["just words here"], 20), { x: 6, y: 0 }),
    ).toBeUndefined();
  });

  it("ends a plain URL before Japanese and full-width brackets, across a soft wrap too", () => {
    // Each wide character takes two cells.
    const screen = rows(["（https://x.co", "/a/12）を参照"], 14, [0]);
    expect(plainUrlAt(screen, { x: 4, y: 0 })).toEqual({
      uri: "https://x.co/a/12",
      start: { x: 2, y: 0 },
      end: { x: 4, y: 1 },
    });
    expect(plainUrlAt(screen, { x: 7, y: 1 })).toBeUndefined();
    expect(
      plainUrlAt(rows(["https://example.com/fooを参照"], 40), { x: 3, y: 0 })
        ?.uri,
    ).toBe("https://example.com/foo");
    expect(
      plainUrlAt(rows(["see www.example.com/a."], 30), { x: 6, y: 0 })?.uri,
    ).toBe("http://www.example.com/a");
    // A devhub: link printed by a program is not opened from the terminal.
    expect(
      plainUrlAt(rows(["devhub:task/12"], 20), { x: 3, y: 0 }),
    ).toBeUndefined();
  });
});

describe("the frames carry their links into the view", () => {
  const frame = (
    rows: { y: number; text: string; links?: number[]; wrapped?: boolean }[],
    links?: [number, string][],
  ) => ({
    kind: "pane" as const,
    seq: 1,
    modes: {
      mouse: false,
      alternateScreen: false,
    },
    frame: {
      cols: 6,
      rows: 2,
      full: false,
      cursor: undefined,
      styles: [],
      dirty: rows.map((r) => ({
        y: r.y,
        cells: [...r.text.padEnd(6)],
        styles: new Uint32Array(6),
        ...(r.links === undefined ? {} : { links: Uint32Array.from(r.links) }),
        ...(r.wrapped === true ? { wrapped: true } : {}),
      })),
      ...(links === undefined ? {} : { links }),
    },
  });

  it("keeps each cell's link id and the URI the frame names, and the wrapped rows", () => {
    const view = newTerminalView({
      ...COLORS,
      foreground: 0,
      background: 0xffffff,
    });
    applyView(
      view,
      frame(
        [{ y: 0, text: "go now", links: [0, 0, 0, 2, 2, 2], wrapped: true }],
        [[2, "https://a.example/"]],
      ),
    );
    expect([...(view.linkIds ?? [])].slice(0, 6)).toEqual([0, 0, 0, 2, 2, 2]);
    expect(view.linkUris.get(2)).toBe("https://a.example/");
    expect(view.wrapped.has(0)).toBe(true);
    // The row redrawn without links (or a wrap): none any more.
    applyView(view, frame([{ y: 0, text: "plain" }]));
    expect([...(view.linkIds ?? [])].slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(view.wrapped.has(0)).toBe(false);
  });

  it("draws DevHub's selection and the hovered link over the cells, and takes them away", () => {
    const view = newTerminalView({
      ...COLORS,
      foreground: 0,
      background: 0xffffff,
    });
    applyView(view, frame([{ y: 0, text: "abcdef" }]));
    const { grid } = view.state;
    const own = grid?.hls[1];
    setMarks(view, {
      ...NO_MARKS,
      selection: [{ row: 0, col0: 1, col1: 3 }],
      underline: [{ row: 0, col0: 2, col1: 4 }],
    });
    const hl = (x: number) => view.state.hl.get(grid?.hls[x] ?? 0) ?? {};
    expect(hl(1).background).toBe(view.colors.selection);
    expect(hl(2)).toMatchObject({
      background: view.colors.selection,
      underline: true,
    });
    expect(hl(3).underline).toBe(true);
    expect(hl(3).background).toBeUndefined();
    setMarks(view, NO_MARKS);
    expect(grid?.hls[1]).toBe(own);
    expect(view.marks).toBeUndefined();
  });

  it("draws what the find bar found, the current match over a selection", () => {
    const view = newTerminalView(COLORS);
    applyView(view, frame([{ y: 0, text: "abcdef" }]));
    const { colors } = view;
    setMarks(view, {
      ...NO_MARKS,
      selection: [{ row: 0, col0: 2, col1: 4 }],
      found: [
        { row: 0, col0: 0, col1: 1 },
        { row: 0, col0: 2, col1: 3 },
      ],
      current: [{ row: 0, col0: 2, col1: 3 }],
    });
    const hl = (x: number) =>
      view.state.hl.get(view.state.grid?.hls[x] ?? 0) ?? {};
    expect(hl(0).background).toBe(colors.found);
    expect(hl(2)).toMatchObject({
      background: colors.current,
      foreground: colors.currentText,
    });
    expect(hl(3).background).toBe(colors.selection);
  });
});
