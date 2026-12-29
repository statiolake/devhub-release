import { describe, expect, it } from "vitest";
import { linesOf } from "./buffer";
import { StringBuffer } from "./stringBuffer";
import { vim, type Vim } from "./vim.testKit";
import { cursorsThrough, lineHunks, reload, reloadEdits } from "./reload";

/** What `text` becomes with `edits` applied (through a buffer). */
function applied(text: string, next: string): string {
  const buffer = new StringBuffer(text);
  const edits = reloadEdits(buffer, next);
  buffer.pushEditOperations(
    {
      cursors: [
        {
          head: { lineNumber: 1, column: 1 },
          anchor: { lineNumber: 1, column: 1 },
        },
      ],
      primary: 0,
    },
    edits,
    () => ({
      cursors: [
        {
          head: { lineNumber: 1, column: 1 },
          anchor: { lineNumber: 1, column: 1 },
        },
      ],
      primary: 0,
    }),
  );
  return buffer.getValue();
}

/** The page's reload, on the harness: the text, then the engine's cursors carried through. */
function reloaded(v: Vim, text: string): Vim {
  const before = v.engine.cursors;
  const places = {
    cursors: before.cursors.map((c) => ({ head: c.head, anchor: c.anchor })),
    primary: before.primary,
  };
  const edits = reload(v.buffer, text, places);
  v.engine.handleViewCursors(cursorsThrough(places, edits));
  return v;
}

describe("lineHunks", () => {
  it("finds nothing in equal texts", () => {
    expect(lineHunks(["a", "b"], ["a", "b"])).toEqual([]);
  });

  it("keeps the lines both have, in the middle too", () => {
    expect(
      lineHunks(["a", "b", "c", "d", "e"], ["a", "x", "c", "d", "y", "e"]),
    ).toEqual([
      { oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2 },
      { oldStart: 4, oldEnd: 4, newStart: 4, newEnd: 5 },
    ]);
  });

  it("replaces the middle whole past the limit", () => {
    expect(lineHunks(["a", "b", "c", "d"], ["a", "x", "c", "y"], 1)).toEqual([
      { oldStart: 1, oldEnd: 4, newStart: 1, newEnd: 4 },
    ]);
  });
});

describe("reloadEdits", () => {
  it("a lone \\r ends a line, as in the buffer", () => {
    const buffer = new StringBuffer("a\rb\nc");
    expect(reloadEdits(buffer, "a\rb\nc")).toEqual([]);
    expect(applied("a\rb\nc", "a\rb\nd")).toBe("a\nb\nd");
  });

  const cases: [string, string, string][] = [
    ["a change in the middle", "a\nb\nc\n", "a\nB\nc\n"],
    ["a line added at the end", "a\nb", "a\nb\nc"],
    ["a line deleted at the end", "a\nb\nc", "a\nb"],
    ["a final line end added", "a\nb", "a\nb\n"],
    ["a final line end removed", "a\nb\n", "a\nb"],
    ["from empty", "", "a\nb\n"],
    ["to empty", "a\nb\n", ""],
    ["the first line", "a\nb\nc", "x\ny\nb\nc"],
    ["everything", "a\nb", "x\ny\nz"],
    ["lines moved", "1\n2\n3\n4\n5\n", "1\n4\n2\n3\n5\n"],
    ["CRLF read as lines", "a\nb\n", "a\r\nB\r\n"],
  ];
  for (const [name, from, to] of cases) {
    it(`gives the new text: ${name}`, () => {
      expect(applied(from, to)).toBe(to.replaceAll("\r\n", "\n"));
    });
  }

  it("edits only the changed lines", () => {
    const buffer = new StringBuffer("a\nb\nc\nd\n");
    expect(reloadEdits(buffer, "a\nB\nc\nd\n")).toEqual([
      {
        range: {
          startLineNumber: 2,
          startColumn: 1,
          endLineNumber: 3,
          endColumn: 1,
        },
        text: "B\n",
      },
    ]);
  });

  it("splits at every line end", () => {
    expect(linesOf("a\r\nb\nc")).toEqual(["a", "b", "c"]);
  });
});

describe("reload", () => {
  it("keeps the cursor outside the change", () => {
    reloaded(vim("one\ntwo\nth|ree\n"), "one\nTWO\n2b\nthree\n").is(
      "one\nTWO\n2b\nth|ree\n",
    );
  });

  it("moves a cursor inside the change to its start", () => {
    reloaded(vim("one\ntw|o\nthree\n"), "one\nTWO\nthree\n").is(
      "one\n|TWO\nthree\n",
    );
  });

  it("keeps a mark outside the change", () => {
    const v = vim("a\nb\n|c\nd").keys("mxgg");
    reloaded(v, "a\nnew\nb\nc\nd").keys("'x").is("a\nnew\nb\n|c\nd");
  });

  it("is one undo step: u shows the text before", () => {
    const v = vim("a\nb\n|c");
    reloaded(v, "a\nB\nc\nD");
    expect(v.buffer.getValue()).toBe("a\nB\nc\nD");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("a\nb\nc");
    v.keys("<C-r>");
    expect(v.buffer.getValue()).toBe("a\nB\nc\nD");
  });

  it("changes nothing when the text is the same", () => {
    const v = vim("a\n|b");
    const version = v.buffer.getVersionId();
    reloaded(v, "a\nb");
    expect(v.buffer.getVersionId()).toBe(version);
    v.is("a\n|b");
  });

  it("carries N cursors, the primary kept", () => {
    reloaded(vim("|a\nb\nc‖c\nd\n|e"), "a\nnew\nb\ncc\nd\ne").is(
      "|a\nnew\nb\nc‖c\nd\n|e",
    );
  });

  it("brings cursors in one hunk together", () => {
    reloaded(vim("a\n|b\n‖c\nd"), "a\nX\nd").is("a\n|X\nd");
  });
});
