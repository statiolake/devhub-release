import { describe, expect, it } from "vitest";
import {
  appendText,
  completeNames,
  completionTarget,
  expandFileName,
  fileLines,
  insertLines,
  rangeText,
  resolveFileName,
  type NameEnv,
} from "./fileNames";

const env: NameEnv = {
  root: "/ws",
  home: "/Users/me",
  current: "/ws/src/vim/main.ts",
  alternate: "/ws/README.md",
  ofBuffer: (n) => (n === 3 ? "/ws/three.txt" : undefined),
};
const path = (arg: string, e: NameEnv = env) => resolveFileName(arg, e);

describe("file names", () => {
  it("are relative to the Workspace's folder", () => {
    expect(path("README.md")).toEqual({ text: "/ws/README.md" });
    expect(path("./src/../b.ts")).toEqual({ text: "/ws/b.ts" });
    expect(path("../other/c.ts")).toEqual({ text: "/other/c.ts" });
    expect(path("  src/a.ts ")).toEqual({ text: "/ws/src/a.ts" });
    expect(path("")).toEqual({ error: "E32: No file name" });
  });

  it("/ is absolute and ~ the machine's home", () => {
    expect(path("/etc/hosts")).toEqual({ text: "/etc/hosts" });
    expect(path("~/.zshrc")).toEqual({ text: "/Users/me/.zshrc" });
    expect(path("~")).toEqual({ text: "/Users/me" });
    expect(path("~x/y")).toEqual({ text: "/ws/~x/y" });
    expect(path("a~b")).toEqual({ text: "/ws/a~b" });
    expect(path("~/x", { root: "/ws" })).toMatchObject({
      error: expect.stringMatching(/^E474/u) as string,
    });
  });

  it("% is the current file, with :p :h :t :r :e", () => {
    expect(path("%")).toEqual({ text: "/ws/src/vim/main.ts" });
    expect(path("%:p")).toEqual({ text: "/ws/src/vim/main.ts" });
    expect(path("%:h/keys.ts")).toEqual({ text: "/ws/src/vim/keys.ts" });
    expect(path("%:h:h")).toEqual({ text: "/ws/src" });
    expect(path("%:r.test.ts")).toEqual({ text: "/ws/src/vim/main.test.ts" });
    expect(path("%:t")).toEqual({ text: "/ws/main.ts" });
    expect(path("x.%:e")).toEqual({ text: "/ws/x.ts" });
    expect(expandFileName("%:p", env)).toEqual({ text: "/ws/src/vim/main.ts" });
    expect(expandFileName("%:.", env)).toEqual({ text: "src/vim/main.ts" });
    expect(expandFileName("%:p:~", env)).toEqual({
      text: "/ws/src/vim/main.ts",
    });
    expect(expandFileName("%:p:~", { ...env, home: "/ws/src" })).toEqual({
      text: "~/vim/main.ts",
    });
    expect(expandFileName("%:h", { ...env, current: "/ws/a.ts" })).toEqual({
      text: ".",
    });
  });

  it("# is the alternate file, #N buffer N", () => {
    expect(path("#")).toEqual({ text: "/ws/README.md" });
    expect(path("#3:r.bak")).toEqual({ text: "/ws/three.bak" });
    expect(path("#9")).toMatchObject({
      error: expect.stringMatching(/^E194/u) as string,
    });
    expect(path("#", { root: "/ws" })).toMatchObject({
      error: expect.stringMatching(/^E194/u) as string,
    });
  });

  it("no current file is E499", () => {
    expect(path("%:h/x", { root: "/ws" })).toMatchObject({
      error: expect.stringMatching(/^E499/u) as string,
    });
  });

  it("\\% \\# and \\<blank> are themselves", () => {
    expect(path("100\\%.txt")).toEqual({ text: "/ws/100%.txt" });
    expect(path("a\\#b")).toEqual({ text: "/ws/a#b" });
    expect(path("my\\ notes.md")).toEqual({ text: "/ws/my notes.md" });
    expect(path("my notes.md")).toEqual({ text: "/ws/my notes.md" });
    expect(path("a*b")).toEqual({ text: "/ws/a*b" });
  });
});

describe("the text of the file commands", () => {
  it("a final line end ends the last line", () => {
    expect(fileLines("x\ny\n")).toEqual(["x", "y"]);
    expect(fileLines("x\r\ny")).toEqual(["x", "y"]);
    expect(fileLines("")).toEqual([]);
  });

  it(":%w writes the bytes :w does; a part is lines each ended", () => {
    // A file `a\nb\nc\n` is the lines a, b, c; `:w` writes them ended.
    const lines = ["a", "b", "c"];
    const whole = "a\nb\nc\n";
    expect(rangeText(lines, "\n", undefined, whole)).toBe(whole);
    expect(rangeText(lines, "\n", [{ start: 1, end: 3 }], whole)).toBe(whole);
    expect(rangeText(lines, "\n", [{ start: 1, end: 2 }], whole)).toBe(
      "a\nb\n",
    );
    expect(rangeText(lines, "\r\n", [{ start: 2, end: 2 }], whole)).toBe(
      "b\r\n",
    );
    expect(
      rangeText(
        lines,
        "\n",
        [
          { start: 1, end: 1 },
          { start: 3, end: 3 },
        ],
        whole,
      ),
    ).toBe("a\nc\n");
    // A last line that is empty is a line of the file (`a\n\n`).
    expect(rangeText(["a", ""], "\n", [{ start: 2, end: 2 }], "a\n\n")).toBe(
      "\n",
    );
    expect(rangeText(lines, "\n", [{ start: 3, end: 9 }], whole)).toBe("c\n");
  });

  it(":w >> puts the text after the file's", () => {
    expect(appendText("x\n", "a\n")).toBe("x\na\n");
  });

  it(":r inserts the file's lines (not one more) below each line", () => {
    const file = fileLines("x\ny\n");
    expect(file).toHaveLength(2);
    expect(insertLines(["a", "b"], [1], file)).toEqual({
      lines: ["a", "x", "y", "b"],
      first: [2],
    });
    expect(insertLines(["a", "b"], [0], file).lines).toEqual([
      "x",
      "y",
      "a",
      "b",
    ]);
    expect(insertLines(["a", "b"], [1, 2], file)).toEqual({
      lines: ["a", "x", "y", "b", "x", "y"],
      first: [2, 5],
    });
  });

  it(":r inserts a file of a million lines", () => {
    const big = Array.from({ length: 1_000_000 }, () => "x");
    const inserted = insertLines(["a", "b"], [1], big);
    expect(inserted.lines).toHaveLength(1_000_002);
    expect(inserted.lines.at(-1)).toBe("b");
    expect(inserted.first).toEqual([2]);
  });
});

describe("completing the typed directory", () => {
  const entries = [
    { name: "src", directory: true },
    { name: "README.md", directory: false },
    { name: ".git", directory: true },
    { name: "my notes", directory: false },
    { name: "main.ts", directory: false },
  ];

  it("lists the typed directory and matches the typed name", () => {
    const target = completionTarget("src/ma", env);
    expect(target).toEqual({
      directory: "/ws/src",
      typedDirectory: "src/",
      prefix: "ma",
    });
    expect(completeNames({ ...(target as object) } as never, entries)).toEqual([
      "src/main.ts",
    ]);
    expect(completionTarget("~/", env)).toMatchObject({
      directory: "/Users/me",
    });
    expect(completionTarget("", env)).toMatchObject({ directory: "/ws" });
  });

  it("puts / after directories, hides dotfiles unless asked, escapes blanks", () => {
    const all = completionTarget("", env) as never;
    expect(completeNames(all, entries)).toEqual([
      "README.md",
      "main.ts",
      "my\\ notes",
      "src/",
    ]);
    const dot = completionTarget(".", env) as never;
    expect(completeNames(dot, entries)).toEqual([".git/"]);
  });
});
