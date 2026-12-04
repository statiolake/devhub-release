import { describe, expect, it } from "vitest";
import {
  middleSplit,
  parseRevision,
  reviewEntries,
  viewedState,
  parseChangedFiles,
  parseFileDiff,
  rangeLabel,
  rangeOf,
} from "./review.js";

describe("parseChangedFiles", () => {
  it("reads renames and binary files from -z output", () => {
    expect(
      parseChangedFiles(
        "M\0a.ts\0R090\0old.ts\0new.ts\0A\0img.png\0",
        "1\t2\ta.ts\0" + "3\t0\t\0old.ts\0new.ts\0" + "-\t-\timg.png\0",
      ),
    ).toEqual([
      { path: "a.ts", status: "M", added: 1, deleted: 2 },
      { path: "img.png", status: "A" },
      { path: "new.ts", oldPath: "old.ts", status: "R", added: 3, deleted: 0 },
    ]);
  });
});

describe("parseFileDiff", () => {
  it("numbers both sides", () => {
    const diff = [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1,2 +1,2 @@",
      " a",
      "-b",
      "+B",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseFileDiff(diff)).toEqual({
      rows: [
        { kind: " ", old: 1, new: 1, text: "a" },
        { kind: "-", old: 2, text: "b" },
        { kind: "+", new: 2, text: "B" },
      ],
    });
  });
  it("says binary", () => {
    expect(parseFileDiff("Binary files a/x and b/x differ\n")).toEqual({
      binary: true,
    });
  });
});

describe("rangeOf", () => {
  const rows = [
    { kind: " ", old: 1, new: 1, text: "a" },
    { kind: "-", old: 2, text: "b" },
    { kind: "+", new: 2, text: "B" },
  ] as const;
  it("is on the new side when it holds new lines", () => {
    expect(rangeOf(rows, 2, 0)).toEqual({
      side: "new",
      start: 1,
      end: 2,
      quote: " a\n-b\n+B",
    });
  });
  it("is on the old side for deleted lines alone", () => {
    const range = rangeOf(rows, 1, 1);
    expect(range.side).toBe("old");
    expect(rangeLabel({ path: "x", ...range })).toBe("x:2 (削除側)");
  });
});

describe("the incremental review's pieces", () => {
  it("draws the list as compacted folders, folders first, or as paths", () => {
    const files = [
      { path: "src/main/a.ts", status: "M" as const },
      { path: "src/main/b.ts", status: "A" as const },
      { path: "README.md", status: "M" as const },
      { path: "docs/x/y.md", status: "D" as const },
    ];
    expect(
      reviewEntries(files, "tree").map(
        (one) =>
          `${" ".repeat(one.depth)}${one.label}${one.kind === "folder" ? "/" : ""}`,
      ),
    ).toEqual(["docs/x/", " y.md", "src/main/", " a.ts", " b.ts", "README.md"]);
    const folder = reviewEntries(files, "tree")[2]!;
    expect(folder.kind === "folder" ? folder.files : []).toEqual([
      "src/main/a.ts",
      "src/main/b.ts",
    ]);
    expect(reviewEntries(files, "flat").map((one) => one.label)).toEqual(
      files.map((one) => one.path),
    );
  });

  it("reads a mark against the file now", () => {
    expect(viewedState(undefined, "a")).toBeUndefined();
    expect(viewedState("a", "a")).toBe("viewed");
    expect(viewedState("a", "b")).toBe("changed");
    expect(viewedState("-", undefined)).toBe("viewed");
    expect(viewedState("-", "b")).toBe("changed");
  });

  it("takes X and X... and refuses what the work tree cannot be the right side of", () => {
    expect(parseRevision(" main ")).toEqual({
      revision: "main",
      mergeBase: false,
    });
    expect(parseRevision("origin/main...")).toEqual({
      revision: "origin/main",
      mergeBase: true,
    });
    expect(() => parseRevision("a..b")).toThrow(/range/u);
    expect(() => parseRevision("--cached")).toThrow(/not a revision/u);
    expect(() => parseRevision("")).toThrow(/name a revision/u);
  });
});

describe("middleSplit", () => {
  it("keeps a path's base name whole and gives way in its folders", () => {
    expect(middleSplit("src/deep/dir/test_calc.py")).toEqual({
      head: "src/deep/dir/",
      tail: "test_calc.py",
    });
    expect(middleSplit("src/main")).toEqual({ head: "src/", tail: "main" });
  });

  it("keeps a name's extension and the characters before it", () => {
    expect(middleSplit("test_calc.py")).toEqual({
      head: "test_",
      tail: "calc.py",
    });
    expect(middleSplit("calc.py")).toEqual({ head: "", tail: "calc.py" });
    expect(middleSplit("Makefile")).toEqual({ head: "Make", tail: "file" });
  });
});
