import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

// Regions (indentation): 1-7 (a), 2-4 (b), 6-7 (c); line 8 closes, 9 is plain.
const TEXT = [
  "a",
  "  b",
  "    b1",
  "    b2",
  "  x",
  "  c",
  "    c1",
  "e",
  "f",
].join("\n");

function at(line: number, text = TEXT): string {
  return text
    .split("\n")
    .map((l, i) => (i + 1 === line ? "|" + l : l))
    .join("\n");
}

function folds(v: ReturnType<typeof vim>): string {
  return v.view.folding
    .regions()
    .map(
      (r) =>
        `${String(r.startLine)}-${String(r.endLine)}${r.collapsed ? "c" : ""}`,
    )
    .join(" ");
}

describe("regions", () => {
  it("follow Monaco's indentation rule", () => {
    expect(folds(vim(at(1)))).toBe("1-7 2-4 6-7");
  });
});

describe("zc zo za", () => {
  it("zc closes the innermost fold, zc again the one around it", () => {
    const v = vim(at(3)).keys("zc");
    expect(folds(v)).toBe("1-7 2-4c 6-7");
    expect(v.view.viewLineCount()).toBe(7);
    v.keys("zc");
    expect(folds(v)).toBe("1-7c 2-4c 6-7");
    expect(v.view.viewLineCount()).toBe(3);
  });

  it("move a cursor the fold hides to the fold's first line", () => {
    vim(at(4)).keys("zc").is(at(2));
  });

  it("zo opens the outermost closed fold; a count opens that many", () => {
    const v = vim(at(1)).keys("zM");
    expect(folds(v)).toBe("1-7c 2-4c 6-7c");
    v.keys("zo");
    expect(folds(v)).toBe("1-7 2-4c 6-7c");
    v.keys("zM2zo");
    expect(folds(v)).toBe("1-7 2-4c 6-7c");
  });

  it("za toggles, zA recursively", () => {
    const v = vim(at(3)).keys("za");
    expect(folds(v)).toBe("1-7 2-4c 6-7");
    v.keys("za");
    expect(folds(v)).toBe("1-7 2-4 6-7");
    v.keys("zC");
    expect(folds(v)).toBe("1-7c 2-4c 6-7");
    v.keys("zA");
    expect(folds(v)).toBe("1-7 2-4 6-7");
  });

  it("zO opens the chain and the folds in the innermost", () => {
    const v = vim(at(1)).keys("zMzO");
    expect(folds(v)).toBe("1-7 2-4 6-7");
  });

  it("zv opens what hides the line", () => {
    const v = vim(at(1)).keys("zM");
    expect(folds(v.keys("zv"))).toBe("1-7 2-4c 6-7c");
  });

  it("a line outside any fold fails with E490", () => {
    const v = vim(at(9));
    v.keys("zc");
    expect(v.engine.message?.text).toMatch(/E490/u);
    expect(folds(v)).toBe("1-7 2-4 6-7");
  });
});

describe("zR zM", () => {
  it("open and close every fold", () => {
    const v = vim(at(3)).keys("zM");
    expect(folds(v)).toBe("1-7c 2-4c 6-7c");
    expect(v.view.viewLineCount()).toBe(3);
    v.keys("zR");
    expect(folds(v)).toBe("1-7 2-4 6-7");
    expect(v.view.viewLineCount()).toBe(9);
  });
});

describe("zj zk [z ]z", () => {
  it("zj goes to the start of the next fold, with a count", () => {
    vim(at(1)).keys("zj").is(at(2));
    vim(at(1)).keys("2zj").is(at(6));
    vim(at(2)).keys("zj").is(at(6));
  });

  it("zj fails with no fold after the cursor", () => {
    const v = vim(at(6)).keys("zj").is(at(6));
    expect(v.engine.message).toBeUndefined();
  });

  it("zj skips the folds inside a closed fold", () => {
    // closed 1-7: the folds at 2 and 6 are inside it
    vim(at(1)).keys("zczj").is(at(1));
    vim(at(1)).keys("zcjzk").is(at(1));
  });

  it("zk goes to the end of the previous fold", () => {
    vim(at(8)).keys("zk").is(at(7));
    vim(at(6)).keys("zk").is(at(4));
  });

  it("[z and ]z go to the start and end of the open fold", () => {
    vim(at(3)).keys("[z").is(at(2));
    vim(at(2)).keys("[z").is(at(1));
    vim(at(3)).keys("]z").is(at(4));
    vim(at(3)).keys("2]z").is(at(7));
  });

  it("are linewise: d]z", () => {
    vim(at(3))
      .keys("d]z")
      .is(
        ["a", "|  b", "  x", "  c", "    c1", "e", "f"]
          .join("\n")
          .replace("|  b", "  b")
          .replace("  x", "|  x"),
      );
  });

  it("run at every cursor", () => {
    const text = "a\n  b\nc\n  d\ne";
    vim("|a\n  b\n|c\n  d\ne").keys("zc").is("|a\n  b\n|c\n  d\ne");
    const v = vim("|a\n  b\n|c\n  d\ne").keys("zc");
    expect(v.view.viewLineCount()).toBe(3);
    v.keys("zo");
    expect(v.view.viewLineCount()).toBe(5);
    vim("a\n  |b\nc\n  |d\ne").keys("[z").is("|a\n  b\n|c\n  d\ne");
    expect(text).toBeTruthy();
  });
});

describe("a closed fold is one line", () => {
  const F = "top\na1\n  a2\n  a3\nmid\nend";
  const on = (line: number, keys: string) => vim(at(line, F)).keys("zM" + keys);

  it("to a doubled operator, its count and a linewise selection", () => {
    on(2, "dd").is("top\n|mid\nend");
    on(1, "2dd").is("|mid\nend");
    on(2, "2dd").is("top\n|end");
    on(2, "Vd").is("top\n|mid\nend");
    on(2, "gUU").is("top\n|A1\n  A2\n  A3\nmid\nend");
    expect(on(2, "yy").register('"')?.values).toEqual([["a1", "  a2", "  a3"]]);
  });

  it("characters are taken as they are", () => {
    on(2, "x").is("top\n|1\n  a2\n  a3\nmid\nend");
  });

  it("an open fold is lines", () => {
    on(2, "zodd").is("top\n|  a2\n  a3\nmid\nend");
  });

  it("to + - _, and lines put after it go below it", () => {
    on(2, "+").is(at(5, F));
    on(5, "-").is(at(2, F));
    on(1, "yyjp").is("top\na1\n  a2\n  a3\n|top\nmid\nend");
  });
});
