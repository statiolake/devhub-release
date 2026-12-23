import { describe, expect, it } from "vitest";
import {
  FLOAT_GAP,
  FLOAT_KEYS_START,
  FLOAT_LINE,
  FLOAT_MAX_HEIGHT,
  FLOAT_MAX_WIDTH,
  floatKey,
  floatParts,
  sections,
  floatText,
  placeFloat,
  scrolled,
  type FloatAction,
} from "./floatParts";

const press = (...keys: string[]): FloatAction[] => {
  let state = FLOAT_KEYS_START;
  return keys.map((key) => {
    const result = floatKey(state, key);
    state = result.state;
    return result.action;
  });
};

describe("floatKey", () => {
  it("scrolls by line, half page and page, and to the ends", () => {
    expect(press("j", "k", "<Down>", "<Up>")).toEqual([
      { kind: "scroll", by: "line", direction: 1 },
      { kind: "scroll", by: "line", direction: -1 },
      { kind: "scroll", by: "line", direction: 1 },
      { kind: "scroll", by: "line", direction: -1 },
    ]);
    expect(press("<C-d>", "<C-u>", "<C-f>", "<C-b>")).toEqual([
      { kind: "scroll", by: "half", direction: 1 },
      { kind: "scroll", by: "half", direction: -1 },
      { kind: "scroll", by: "page", direction: 1 },
      { kind: "scroll", by: "page", direction: -1 },
    ]);
    expect(press("G")).toEqual([{ kind: "scroll", to: "bottom" }]);
  });

  it("gg goes to the top; g and another key are the text's", () => {
    expect(press("g", "g")).toEqual([
      { kind: "none" },
      { kind: "scroll", to: "top" },
    ]);
    expect(press("g", "d", "g", "g")[1]).toEqual({
      kind: "pass",
      keys: ["g", "d"],
    });
    expect(press("g", "<Esc>")[1]).toEqual({ kind: "close" });
    expect(press("g", "j", "j")[2]).toEqual({
      kind: "scroll",
      by: "line",
      direction: 1,
    });
  });

  it("y copies; <Esc>, q and <C-c> close; any other key is the text's", () => {
    expect(press("y")).toEqual([{ kind: "copy" }]);
    for (const key of ["<Esc>", "q", "<C-c>"])
      expect(press(key)).toEqual([{ kind: "close" }]);
    expect(press("x", "<CR>", ":")).toEqual([
      { kind: "pass", keys: ["x"] },
      { kind: "pass", keys: ["<CR>"] },
      { kind: "pass", keys: [":"] },
    ]);
  });
});

describe("scrolled", () => {
  const at = { top: 40, viewport: 100, content: 300 };
  it("steps and stays inside the content", () => {
    expect(scrolled({ kind: "scroll", by: "line", direction: 1 }, at)).toBe(
      40 + FLOAT_LINE,
    );
    expect(scrolled({ kind: "scroll", by: "half", direction: 1 }, at)).toBe(90);
    expect(scrolled({ kind: "scroll", by: "page", direction: -1 }, at)).toBe(0);
    expect(scrolled({ kind: "scroll", to: "bottom" }, at)).toBe(200);
    expect(scrolled({ kind: "scroll", to: "top" }, at)).toBe(0);
    expect(
      scrolled(
        { kind: "scroll", by: "page", direction: 1 },
        { top: 190, viewport: 100, content: 300 },
      ),
    ).toBe(200);
  });
  it("does not move content that fits", () => {
    expect(
      scrolled(
        { kind: "scroll", by: "line", direction: 1 },
        { top: 0, viewport: 100, content: 80 },
      ),
    ).toBe(0);
  });
});

describe("floatParts and floatText", () => {
  it("splits prose and fenced code, with the language", () => {
    const text =
      "```rust\nfn main() {}\n```\n\nDoes a thing.\n\n~~~\nplain\n~~~";
    expect(floatParts(text)).toEqual([
      { kind: "code", language: "rust", text: "fn main() {}" },
      { kind: "markdown", text: "\nDoes a thing.\n" },
      { kind: "code", language: "", text: "plain" },
    ]);
  });
  it("runs an unclosed fence to the end; a longer fence is not closed by a shorter", () => {
    expect(floatParts("````ts\na\n```\nb")).toEqual([
      { kind: "code", language: "ts", text: "a\n```\nb" },
    ]);
  });
  it("is one Markdown part without a fence, and none when empty", () => {
    expect(floatParts("**x**")).toEqual([{ kind: "markdown", text: "**x**" }]);
    expect(floatParts("")).toEqual([]);
  });
  it("copies the text with its code fenced again", () => {
    expect(
      floatText([
        { kind: "code", language: "ts", text: "let a" },
        { kind: "markdown", text: "A thing." },
      ]),
    ).toBe("```ts\nlet a\n```\n\nA thing.");
  });
});

describe("sections", () => {
  it("sets a leading signature apart, and cuts at each thematic break", () => {
    const parts = floatParts(
      "```go\nvar i int\n```\nThe count.\n\n---\n\nfrom another server",
    );
    expect(sections(parts)).toEqual([
      [{ kind: "code", language: "go", text: "var i int" }],
      [{ kind: "markdown", text: "The count.\n" }],
      [{ kind: "markdown", text: "\nfrom another server" }],
    ]);
  });

  it("keeps code inside the prose in its section, and drops empty ones", () => {
    const parts = floatParts("intro\n```ts\na\n```\n***\n");
    expect(sections(parts)).toEqual([
      [
        { kind: "markdown", text: "intro" },
        { kind: "code", language: "ts", text: "a" },
      ],
    ]);
  });
});

describe("placeFloat", () => {
  const area = { x: 0, y: 30, width: 800, height: 600 };
  const cell = (x: number, y: number) => ({ x, y, width: 8, height: 19 });
  const size = { width: 300, height: 100 };

  it("sits above the cell, its left edge the cell's", () => {
    const p = placeFloat(cell(100, 300), size, area, "above");
    expect(p).toMatchObject({ side: "above", x: 100, width: 300, height: 100 });
    expect(p.y + p.height + FLOAT_GAP).toBe(300);
  });

  it("flips below at the top line", () => {
    const p = placeFloat(cell(100, 31), size, area, "above");
    expect(p.side).toBe("below");
    expect(p.y).toBe(31 + 19 + FLOAT_GAP);
  });

  it("prefers below when asked, and flips above at the bottom", () => {
    expect(placeFloat(cell(100, 300), size, area, "below").side).toBe("below");
    const p = placeFloat(cell(100, 610), size, area, "below");
    expect(p.side).toBe("above");
  });

  it("is kept inside the right and left edges", () => {
    expect(placeFloat(cell(790, 300), size, area, "above").x).toBe(500);
    expect(placeFloat(cell(-20, 300), size, area, "above").x).toBe(0);
  });

  it("is at most 500 wide and 250 tall, and no wider than the area", () => {
    const p = placeFloat(
      cell(0, 300),
      { width: 900, height: 900 },
      area,
      "above",
    );
    expect(p.width).toBe(FLOAT_MAX_WIDTH);
    expect(p.height).toBe(FLOAT_MAX_HEIGHT);
    const narrow = { x: 10, y: 30, width: 200, height: 600 };
    expect(placeFloat(cell(10, 300), size, narrow, "above").width).toBe(200);
  });

  it("is shortened to the larger side when neither fits", () => {
    const small = { x: 0, y: 0, width: 800, height: 120 };
    const p = placeFloat(
      cell(10, 80),
      { width: 300, height: 200 },
      small,
      "above",
    );
    expect(p.side).toBe("above");
    expect(p.height).toBe(80 - FLOAT_GAP);
    expect(p.y).toBe(0);
  });
});
