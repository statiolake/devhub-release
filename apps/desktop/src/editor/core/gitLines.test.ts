/** `]c` `[c`, `do` and `:diffget` over a text git's index has another version of. */

import { describe, expect, it } from "vitest";
import { lineChanges, splitLines } from "../../model/lineDiff";
import { vim } from "./vim.testKit";

const against = (base: string, notation: string) =>
  vim(notation, {
    gitLines: (lines) =>
      lineChanges(
        splitLines(base),
        lines.length === 1 && lines[0] === "" ? [] : lines,
      ),
  });

const line = (v: ReturnType<typeof vim>) =>
  v.cursors.cursors[0].head.lineNumber;

describe("]c and [c", () => {
  const base = "a\nb\nc\nd\ne\n";
  const text = "|a\nB\nc\ne\nf";

  it("go to each change, take a count and wrap", () => {
    const v = against(base, text);
    const at: number[] = [];
    for (const keys of ["]c", "]c", "]c", "]c", "[c", "2[c"]) {
      v.keys(keys);
      at.push(line(v));
    }
    expect(at).toEqual([2, 3, 5, 2, 5, 2]);
  });

  it("come back with <C-o>, and are an operator's motion", () => {
    const v = against(base, text);
    v.keys("]c<C-o>");
    expect(line(v)).toBe(1);
    v.keys("d]c");
    expect(v.buffer.getValue()).toBe("B\nc\ne\nf");
  });

  it("say why there is none", () => {
    const none = against("a\n", "|a");
    none.keys("]c");
    expect(none.engine.message?.text).toContain("変更はありません");
    const unknown = vim("|a");
    unknown.keys("]c");
    expect(unknown.engine.message?.text).toContain("Git の変更はわかりません");
  });
});

describe("do", () => {
  it.each([
    ["a changed line", "a\nb\nc\n", "a\n|B\nc", "a\nb\nc"],
    ["added lines", "a\nc\n", "a\nx\n|y\nc", "a\nc"],
    ["added lines at the end", "a\n", "a\nx\n|y", "a"],
    ["lines removed below the cursor", "a\nb\nc\n", "|a\nc", "a\nb\nc"],
    ["lines removed at the top", "a\nb\nc\n", "|c", "a\nb\nc"],
    ["lines removed at the end", "a\nb\n", "|a", "a\nb"],
    ["everything removed", "a\nb\n", "|", "a\nb"],
    ["everything added", "", "|a\nb", ""],
  ])("puts back %s, in one undo step", (_what, base, now, back) => {
    const v = against(base, now);
    const was = v.buffer.getValue();
    v.keys("do");
    expect(v.buffer.getValue()).toBe(back);
    v.keys("u");
    expect(v.buffer.getValue()).toBe(was);
  });

  it("puts back the one change it is on, and says so on none", () => {
    const v = against("a\nb\nc\nd\n", "A\nb\n|c\nD");
    v.keys("do");
    expect(v.engine.message?.text).toContain("この行に Git の変更はありません");
    expect(v.buffer.getValue()).toBe("A\nb\nc\nD");
    v.keys("gg" + "do");
    expect(v.buffer.getValue()).toBe("a\nb\nc\nD");
    // `.` is the next one's.
    v.keys("]c.");
    expect(v.buffer.getValue()).toBe("a\nb\nc\nd");
  });

  it("`:diffget` puts back every change its lines touch", () => {
    const v = against("a\nb\nc\nd\n", "|A\nb\nC\nD");
    v.keys(":1,2diffget<CR>");
    expect(v.buffer.getValue()).toBe("a\nb\nC\nD");
    v.keys(":%diffg<CR>");
    expect(v.buffer.getValue()).toBe("a\nb\nc\nd");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("a\nb\nC\nD");
  });
});
