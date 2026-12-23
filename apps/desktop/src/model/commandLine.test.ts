import { describe, expect, it } from "vitest";
import {
  complete,
  helpText,
  readArgs,
  readLine,
  type CommandDeclaration,
  type CommandTable,
  type Signature,
} from "./commandLine.js";
import type { Schema } from "./schema.js";

/** As `set`'s are: one signature per setting, derived from a registry. */
const SETTINGS: Record<string, Schema> = {
  "editor.wrap": { type: "boolean" },
  "editor.tabWidth": { type: "number", integer: true, minimum: 1 },
  "editor.lineEnding": { type: "enum", values: ["lf", "crlf"] },
  "editor.rulers": { type: "list", of: { type: "number", integer: true } },
  "editor.font": {
    type: "object",
    keys: {
      family: { schema: { type: "string" } },
      size: { schema: { type: "number" }, optional: true },
    },
  },
};
const SET: CommandDeclaration = {
  name: "set",
  title: "Set a setting for this run",
  needs: "nothing",
  signatures: Object.entries(SETTINGS).map(
    ([key, schema]): Signature => ({
      positionals: [
        { name: "key", schema: { type: "literal", value: key } },
        { name: "value", schema, optional: true },
      ],
      flags: [{ name: "persist", short: "p", title: "Save it too" }],
    }),
  ),
};
const SUBSTITUTE: CommandDeclaration = {
  name: "substitute",
  abbreviation: "s",
  title: "Substitute in lines",
  needs: "editor",
  range: true,
  ownLine: true,
};
const DELETE: CommandDeclaration = {
  name: "delete",
  abbreviation: "d",
  title: "Delete lines",
  needs: "editor",
  range: true,
  ownLine: true,
};
const WRITE: CommandDeclaration = {
  name: "write",
  abbreviation: "w",
  title: "Write the buffer",
  needs: "editor",
  ownLine: true,
};
const OPEN: CommandDeclaration = {
  name: "workspace.open",
  title: "Open a Workspace",
  needs: "nothing",
  signatures: [
    {
      flags: [
        { name: "force", short: "f", title: "Even if it is open" },
        { name: "mode", schema: { type: "enum", values: ["full", "saving"] } },
        { name: "depth", schema: { type: "number", integer: true } },
      ],
      positionals: [
        {
          name: "name",
          schema: { type: "string", candidates: "workspace" },
          title: "Which",
        },
        {
          name: "tags",
          schema: { type: "string" },
          optional: true,
          many: true,
        },
      ],
    },
  ],
};
/** Overloads told apart by the second argument's type. */
const GO: CommandDeclaration = {
  name: "go",
  title: "Go",
  needs: "nothing",
  signatures: [
    {
      positionals: [
        { name: "where", schema: { type: "string" } },
        { name: "line", schema: { type: "number" } },
      ],
    },
    {
      positionals: [
        { name: "where", schema: { type: "string" } },
        { name: "mark", schema: { type: "enum", values: ["top", "end"] } },
      ],
    },
    {
      positionals: [
        { name: "where", schema: { type: "string" } },
        { name: "thing", schema: { type: "string" } },
      ],
    },
  ],
};
const PAGE: CommandDeclaration = {
  name: "show_page:alice/review-relay",
  title: "Page: Review",
  needs: "nothing",
};
const TABLE: CommandTable = {
  all: () => [SET, SUBSTITUTE, DELETE, WRITE, OPEN, PAGE, GO],
};

const ran = (line: string) => {
  const r = readLine(TABLE, line);
  if (r.kind !== "run") throw new Error(`${line}: ${JSON.stringify(r)}`);
  return r.invocation;
};
const refused = (line: string) => {
  const r = readLine(TABLE, line);
  if (r.kind !== "refused") throw new Error(`${line}: not refused`);
  return r;
};

/** What each argument is follows from its declared type alone. */
const NOTE: CommandDeclaration = {
  name: "note",
  title: "Note",
  needs: "nothing",
  signatures: [
    {
      positionals: [
        { name: "where", schema: { type: "string" } },
        {
          name: "text",
          schema: { type: "string" },
          optional: true,
          many: true,
        },
      ],
      flags: [
        { name: "title", short: "t", schema: { type: "string" } },
        {
          name: "lines",
          schema: { type: "list", of: { type: "number", integer: true } },
        },
        { name: "loud" },
      ],
    },
  ],
};

describe("the parts of a line", () => {
  const noted = (line: string) => {
    const r = readLine({ all: () => [NOTE] }, line);
    if (r.kind !== "run") throw new Error(`${line}: ${JSON.stringify(r)}`);
    return r.invocation;
  };
  const refusedNote = (line: string) => {
    const r = readLine({ all: () => [NOTE] }, line);
    if (r.kind !== "refused") throw new Error(`${line}: not refused`);
    return r;
  };

  it("are words, quoted strings and options, -- ending the options", () => {
    const a = noted(`note a 'b c' "d \\"e\\"" f\\ g --loud -t=x -- -z`);
    expect(a.arguments).toEqual({
      where: "a",
      text: ["b c", 'd "e"', "f g", "-z"],
    });
    expect(a.flags).toEqual({ loud: true, title: "x" });
  });

  it("are JSON where a list or an object is declared, and nowhere else", () => {
    const a = noted("note {x} [ -- -f ] [80, --lines");
    expect(a.arguments).toEqual({
      where: "{x}",
      text: ["[", "-f", "]", "[80,", "--lines"],
    });
    expect(noted("note [a] --lines [80, 100] {").flags.lines).toEqual([
      80, 100,
    ]);
    expect(noted("note --lines=[80, 100] x").flags.lines).toEqual([80, 100]);
    expect(noted("note --title [80, x").flags.title).toBe("[80,");
  });

  it("give a flag the value after it, whatever it looks like", () => {
    expect(noted("note --title --loud x").flags).toEqual({ title: "--loud" });
    expect(noted("note --title= x")).toMatchObject({
      flags: { title: "" },
      arguments: { where: "x" },
    });
  });

  it("are refused where a quote or a bracket is not closed", () => {
    expect(refusedNote("note a 'b")).toMatchObject({
      message: "text: ' が閉じていません",
      at: 7,
    });
    expect(refusedNote("note --lines [1, 2")).toMatchObject({
      message: "--lines: [ が閉じていません",
      at: 13,
    });
  });
});

describe("resolution against the signatures", () => {
  it("coerces a word to the schema it meets", () => {
    expect(ran("set editor.tabWidth 4").arguments).toEqual({
      key: "editor.tabWidth",
      value: 4,
    });
    expect(ran("set editor.wrap false --persist")).toMatchObject({
      flags: { persist: true },
      arguments: { key: "editor.wrap", value: false },
    });
    expect(ran("set --persist editor.lineEnding crlf").arguments).toEqual({
      key: "editor.lineEnding",
      value: "crlf",
    });
    expect(ran("set editor.wrap").arguments).toEqual({ key: "editor.wrap" });
  });

  it("takes a JSON value for a list or an object, anywhere", () => {
    expect(
      ran('set --persist editor.font {"family": "Iosevka", "size": 13}')
        .arguments,
    ).toEqual({ key: "editor.font", value: { family: "Iosevka", size: 13 } });
    expect(ran("set editor.rulers [80, 100] -p")).toMatchObject({
      flags: { persist: true },
      arguments: { value: [80, 100] },
    });
  });

  it("never reads a quoted string as anything but a string", () => {
    expect(refused(`set editor.tabWidth "4"`).message).toBe(
      'value: 文字列 "4" は 1 以上の整数ではありません',
    );
    expect(refused(`set editor.rulers '[80]'`).message).toBe(
      'value: 文字列 "[80]" は整数のリストではありません。引用符で囲まずに JSON で書いてください',
    );
  });

  it("refuses with the nearest signature's error, naming the argument, what it wanted, and where", () => {
    expect(refused("set editor.lineEnding cr")).toMatchObject({
      message: 'value: "cr" は "lf"、"crlf" のいずれかではありません',
      at: 22,
    });
    expect(refused("set editor.tabWidth 0").message).toBe(
      "value: 0 は 1 以上の整数ではありません",
    );
    expect(refused('set editor.font {"family": 1}').message).toBe(
      "value: family: 1 は文字列ではありません",
    );
    expect(refused('set editor.font {"famly": "x"}').message).toMatch(
      /キー "famly" はありません/u,
    );
    expect(refused("set editor.wrap 3").message).toBe(
      "value: 3 は true か false ではありません",
    );
    // Every signature failed at the same place: what each wanted, together.
    expect(refused("set nothing.here 1")).toMatchObject({
      message:
        'key: nothing.here は "editor.wrap"、"editor.tabWidth"、"editor.lineEnding"、"editor.rulers"、"editor.font" のいずれでもありません',
      at: 4,
    });
  });

  it("lets any argument discriminate, and refuses a line two signatures take", () => {
    expect(ran("go here x").arguments).toEqual({ where: "here", thing: "x" });
    // A word is a number and a string alike; a quoted one only a string.
    expect(refused("go here 5").message).toMatch(/^どの形か決まりません/u);
    expect(ran('go here "5"').arguments).toEqual({ where: "here", thing: "5" });
    const ambiguous = refused("go here top").message;
    expect(ambiguous).toMatch(
      /^どの形か決まりません: この行は go の 2 通りの形に当てはまります/u,
    );
    expect(ambiguous).toMatch(/<mark: "top"、"end" のいずれか>/u);
  });

  it("reads flags anywhere, --name=value and --name value alike; -- ends them", () => {
    const a = ran(":workspace.open --force --mode=full --depth 3 alpha x y");
    expect(a.flags).toEqual({ force: true, mode: "full", depth: 3 });
    expect(a.arguments).toEqual({ name: "alpha", tags: ["x", "y"] });
    expect(ran("workspace.open a --force x").flags).toEqual({ force: true });
    expect(ran("workspace.open -- --odd").arguments).toEqual({ name: "--odd" });
  });

  it("refuses a flag given twice, saying why, but one declared many", () => {
    // Neither value is dropped for the other: nothing says which is meant.
    expect(
      readLine(TABLE, "workspace.open x --depth 1 --depth=2"),
    ).toMatchObject({
      kind: "refused",
      message:
        "--depth が 2 回以上あります。どの値を使うのか決められないので、1 回にしてください",
      at: "workspace.open x --depth 1 ".length,
    });
    expect(readLine(TABLE, "workspace.open -f x --force")).toMatchObject({
      kind: "refused",
      message: "--force が 2 回以上あります。1 回にしてください",
    });
    expect(readArgs(OPEN, ["x", "--depth", "1", "--depth", "1"])).toMatchObject(
      { kind: "refused", at: 3 },
    );
    const tag: CommandDeclaration = {
      name: "tag",
      needs: "nothing",
      signatures: [
        { flags: [{ name: "add", schema: { type: "string" }, many: true }] },
      ],
    };
    expect(readArgs(tag, ["--add", "a", "--add", "b"])).toMatchObject({
      kind: "run",
      invocation: { flags: { add: ["a", "b"] } },
    });
    expect(helpText(tag)).toContain("[--add=<文字列>]…");
  });

  it("asks for help with --help or -h", () => {
    expect(readLine(TABLE, "workspace.open --help").kind).toBe("help");
    expect(readLine(TABLE, "set -h").kind).toBe("help");
  });

  it("refuses an unknown command, an unknown flag, a missing or extra argument", () => {
    expect(refused("teleport now").message).toBe(
      "teleport というコマンドはありません",
    );
    expect(refused("workspace.open --fast a")).toMatchObject({
      message:
        "workspace.open に --fast というフラグはありません (あるのは --force, --mode, --depth)。文字として渡すなら -- の後に書いてください",
      at: 15,
    });
    expect(refused("workspace.open --force=yes a").message).toBe(
      "--force は値を取りません",
    );
    expect(refused("workspace.open").message).toBe(
      "workspace.open の name（ワークスペース名）を指定してください",
    );
    expect(refused("show_page:alice/review-relay x").message).toMatch(
      /x は多すぎます/u,
    );
    expect(ran("show_page:alice/review-relay").command).toBe(PAGE);
  });
});

describe("a command that interprets its own line", () => {
  it("with a range and an abbreviation, as Vim's ex commands", () => {
    const s = ran(":%s/a b/c/g");
    expect(s.command).toBe(SUBSTITUTE);
    expect(s.range).toBe("%");
    expect(s.text).toBe("/a b/c/g");
    expect(ran("'<,'>s/x/y/").range).toBe("'<,'>");
    expect(ran("5,10d").command).toBe(DELETE);
    expect(ran("'a,'bd").range).toBe("'a,'b");
    expect(ran("/foo/,/bar/d").range).toBe("/foo/,/bar/");
    expect(ran("w!").command).toBe(WRITE);
    expect(ran("wri foo.txt").text).toBe(" foo.txt");
    // Not lexed: no quoting rule.
    expect(ran(`s/'/"/`).text).toBe(`/'/"/`);
  });

  it("refuses a range on a command that takes none", () => {
    expect(refused("%w").message).toBe("write は範囲を取りません");
  });
});

describe("arguments given apart", () => {
  const args = (command: CommandDeclaration, ...given: string[]) => {
    const r = readArgs(command, given);
    return r.kind === "run"
      ? { ...r.invocation.flags, ...r.invocation.arguments }
      : r.kind === "refused"
        ? r.message
        : r.kind;
  };

  it("are what was written where text is declared, with none of the line's quoting", () => {
    for (const text of ["[80, 100]", '{"a": 1}', '"a b"', "a\\b", "it's", ""]) {
      expect(args(NOTE, text)).toEqual({ where: text });
      expect(args(NOTE, "--title", text, "x")).toMatchObject({ title: text });
      expect(args(NOTE, `--title=${text}`, "x")).toMatchObject({ title: text });
    }
    expect(args(NOTE, "x", "--loud=no")).toBe("--loud は値を取りません");
    expect(args(NOTE, "x", "--title")).toBe(
      "--title に文字列を指定してください",
    );
  });

  it("are JSON where a list or an object is declared, refused whole when they are not", () => {
    expect(args(NOTE, "x", "--lines", "[80, 100]")).toMatchObject({
      lines: [80, 100],
    });
    expect(args(NOTE, "x", "--lines=[80, 100]")).toMatchObject({
      lines: [80, 100],
    });
    expect(args(NOTE, "x", "--lines", "80, 100")).toMatch(
      /^--lines: 80, 100 は整数のリストではありません。JSON で書いてください（JSON として読めません: .+）$/u,
    );
    expect(args(NOTE, "x", "--lines", "80")).toBe(
      "--lines: 80 は整数のリストではありません。JSON で書いてください",
    );
    expect(args(NOTE, "x", "--lines", '["a"]')).toBe(
      '--lines: [0]: "a" は整数ではありません',
    );
    expect(args(NOTE, "x", "--lines", "")).toMatch(
      /^--lines: "" は整数のリストではありません。JSON で書いてください/u,
    );
  });

  it("ask for help with --help before --, and say which argument every signature refused", () => {
    expect(args(NOTE, "x", "--help")).toBe("help");
    expect(args(NOTE, "x", "--", "--help")).toEqual({
      where: "x",
      text: ["--help"],
    });
    expect(args(SET, "--persist", "nothing.here", "1")).toMatch(
      /^key: nothing\.here は/u,
    );
  });

  it("are resolved as a line is", () => {
    const r = readArgs(OPEN, ["--mode", "saving", "alpha beta"]);
    expect(r.kind === "run" && r.invocation.arguments).toEqual({
      name: "alpha beta",
    });
    expect(readArgs(OPEN, ["--mode=slow", "a"])).toMatchObject({
      kind: "refused",
    });
    const j = readArgs(SET, ["editor.rulers", "[80, 100]", "--persist"]);
    expect(j.kind === "run" && j.invocation).toMatchObject({
      flags: { persist: true },
      arguments: { key: "editor.rulers", value: [80, 100] },
    });
    const n = readArgs(SET, ["editor.tabWidth", "2"]);
    expect(n.kind === "run" && n.invocation.arguments).toEqual({
      key: "editor.tabWidth",
      value: 2,
    });
  });
});

describe("help", () => {
  it("lists the signatures, from the declaration", () => {
    expect(helpText(OPEN)).toBe(
      [
        "Open a Workspace",
        ':workspace.open <name: ワークスペース名> [<tags: 文字列>…] [--force] [--mode=<"full"、"saving" のいずれか>] [--depth=<整数>]',
        "    --force, -f: Even if it is open",
        "    name: Which",
      ].join("\n"),
    );
    expect(helpText(SET).split("\n")).toContain(
      ':set editor.lineEnding [<value: "lf"、"crlf" のいずれか>] [--persist]',
    );
  });
});

describe("completion", () => {
  const candidates = (source: string) =>
    source === "workspace"
      ? ["alpha", "beta"].map((v) => ({ insert: v, label: v }))
      : [];
  const inserts = (line: string, caret = line.length) =>
    complete(TABLE, line, caret, candidates).items.map((i) => i.insert);

  it("finds a command by its name or its title, fuzzily", () => {
    expect(inserts("revi")[0]).toBe("show_page:alice/review-relay");
    const byName = complete(TABLE, ":wo", 3, candidates);
    expect(byName).toMatchObject({ from: 1, to: 3 });
    expect(byName.items[0].insert).toBe("workspace.open");
  });

  it("offers the union of the signatures still consistent with the line", () => {
    expect(inserts("set editor.lin")[0]).toBe("editor.lineEnding");
    expect(inserts("set editor.lineEnding ")).toEqual(["lf", "crlf"]);
    expect(inserts("set --persist editor.wrap ")).toEqual(["true", "false"]);
    expect(inserts("set editor.tabWidth ")).toEqual([]);
    expect(inserts("go here ")).toEqual(["top", "end"]);
  });

  it("completes flags, and a flag's values", () => {
    expect(inserts("workspace.open --m")).toEqual(["--mode"]);
    expect(inserts("workspace.open --mode=")).toEqual(["full", "saving"]);
    expect(inserts("workspace.open --mode s")).toEqual(["saving"]);
    expect(inserts("workspace.open --force b")).toEqual(["beta"]);
  });

  it("completes what is being typed, however far it is quoted or looks like an option", () => {
    expect(inserts('workspace.open "al')).toEqual(["alpha"]);
    expect(inserts("workspace.open {")).toEqual([]);
    expect(inserts("workspace.open --mode=full al")).toEqual(["alpha"]);
    expect(inserts("workspace.open --mode ")).toEqual(["full", "saving"]);
    expect(inserts("workspace.open --fast=")).toEqual([]);
  });

  it("completes the keys an object literal's schema declares", () => {
    const line = 'set editor.font {"family": "x", ';
    const c = complete(TABLE, line, line.length, candidates);
    expect(c.items.map((i) => i.insert)).toEqual(['"size": ']);
    expect(c.from).toBe(line.length);
    expect(inserts('set editor.font {"fa')).toEqual(['"family": ']);
  });
});
