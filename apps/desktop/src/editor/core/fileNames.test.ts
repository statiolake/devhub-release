import { ok, refused } from "../../model/result";
import { coded } from "../../model/vimErrors";
import { describe, expect, it } from "vitest";
import {
  appendText,
  completeNames,
  completionTarget,
  type CompletionTarget,
  escapeName,
  expandFileName,
  namesTyped,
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
/** The path of the machine's file `arg` names, or the error. */
const path = (arg: string, e: NameEnv = env) => {
  const file = resolveFileName(arg, e);
  if (file.kind === "refused") return file;
  expect(file.value.on).toBe("machine");
  return ok(file.value.path);
};

/** What a typed name completes, which must be something. */
function found(target: ReturnType<typeof completionTarget>): CompletionTarget {
  if (target.kind === "refused") throw new Error(target.refusal.words);
  return target.value;
}

describe("file names", () => {
  it("are relative to the Workspace's folder", () => {
    expect(path("README.md")).toEqual(ok("/ws/README.md"));
    expect(path("./src/../b.ts")).toEqual(ok("/ws/b.ts"));
    expect(path("../other/c.ts")).toEqual(ok("/other/c.ts"));
    expect(path("src/a.ts")).toEqual(ok("/ws/src/a.ts"));
    expect(path("")).toEqual(refused(coded("E32", "ファイル名がありません")));
  });

  it("/ is absolute and ~ the machine's home", () => {
    expect(path("/etc/hosts")).toEqual(ok("/etc/hosts"));
    expect(path("~/.zshrc")).toEqual(ok("/Users/me/.zshrc"));
    expect(path("~")).toEqual(ok("/Users/me"));
    expect(path("~x/y")).toEqual(ok("/ws/~x/y"));
    expect(path("a~b")).toEqual(ok("/ws/a~b"));
    expect(path("~/x", { root: "/ws" })).toMatchObject({
      refusal: { code: "E474" },
    });
  });

  it("% is the current file, with :p :h :t :r :e", () => {
    expect(path("%")).toEqual(ok("/ws/src/vim/main.ts"));
    expect(path("%:p")).toEqual(ok("/ws/src/vim/main.ts"));
    expect(path("%:h/keys.ts")).toEqual(ok("/ws/src/vim/keys.ts"));
    expect(path("%:h:h")).toEqual(ok("/ws/src"));
    expect(path("%:r.test.ts")).toEqual(ok("/ws/src/vim/main.test.ts"));
    expect(path("%:t")).toEqual(ok("/ws/main.ts"));
    expect(path("x.%:e")).toEqual(ok("/ws/x.ts"));
    expect(expandFileName("%:p", env)).toEqual(ok("/ws/src/vim/main.ts"));
    expect(expandFileName("%:.", env)).toEqual(ok("src/vim/main.ts"));
    expect(expandFileName("%:p:~", env)).toEqual(ok("/ws/src/vim/main.ts"));
    expect(expandFileName("%:p:~", { ...env, home: "/ws/src" })).toEqual(
      ok("~/vim/main.ts"),
    );
    expect(expandFileName("%:h", { ...env, current: "/ws/a.ts" })).toEqual(
      ok("."),
    );
  });

  it("# is the alternate file, #N buffer N", () => {
    expect(path("#")).toEqual(ok("/ws/README.md"));
    expect(path("#3:r.bak")).toEqual(ok("/ws/three.bak"));
    expect(path("#9")).toMatchObject({
      refusal: { code: "E194" },
    });
    expect(path("#", { root: "/ws" })).toMatchObject({
      refusal: { code: "E194" },
    });
  });

  it("no current file is E499", () => {
    expect(path("%:h/x", { root: "/ws" })).toMatchObject({
      refusal: { code: "E499" },
    });
  });

  it("\\% \\# and \\<blank> are themselves", () => {
    expect(path("100\\%.txt")).toEqual(ok("/ws/100%.txt"));
    expect(path("a\\#b")).toEqual(ok("/ws/a#b"));
    expect(path("my\\ notes.md")).toEqual(ok("/ws/my notes.md"));
    expect(path("my notes.md")).toEqual(ok("/ws/my notes.md"));
    expect(path("a*b")).toEqual(ok("/ws/a*b"));
  });

  it("a name completed is the file it was made of, whatever is in it", () => {
    for (const name of ["a b", "100%", "#1", "a\\b", "a\\ b", "a\tb"])
      expect(path(escapeName(name))).toEqual(ok(`/ws/${name}`));
  });

  it("names typed one after another are parted by the blanks not escaped", () => {
    expect(namesTyped(" a\\ b  c\\\\ d ")).toEqual(["a\\ b", "c\\\\", "d"]);
    expect(namesTyped(" ")).toEqual([]);
  });
});

describe("the text of the file commands", () => {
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
    const file = ["x", "y"];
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
    expect(target).toEqual(
      ok({
        directory: "/ws/src",
        typedDirectory: "src/",
        prefix: "ma",
      }),
    );
    expect(completeNames(found(target), entries)).toEqual(["src/main.ts"]);
    expect(completionTarget("~/", env)).toMatchObject({
      value: { directory: "/Users/me" },
    });
    expect(completionTarget("", env)).toMatchObject({
      value: { directory: "/ws" },
    });
  });

  it("puts / after directories, hides dotfiles unless asked, escapes blanks", () => {
    const all = found(completionTarget("", env));
    expect(completeNames(all, entries)).toEqual([
      "README.md",
      "main.ts",
      "my\\ notes",
      "src/",
    ]);
    const dot = found(completionTarget(".", env));
    expect(completeNames(dot, entries)).toEqual([".git/"]);
  });
});
