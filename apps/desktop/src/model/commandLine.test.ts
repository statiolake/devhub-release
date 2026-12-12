import { describe, expect, it } from "vitest";
import {
  complete,
  helpText,
  lex,
  rangeLength,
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
  name: "show_page:statiolake/review-relay",
  title: "Page: Review",
  needs: "workspace",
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

describe("lexing", () => {
  it("knows shapes only: words, quoted strings, JSON, flags", () => {
    const l = lex(
      `a 'b c' "d \\"e\\"" f\\ g {"x": [1, "}"]} [2] -f --n=4 -- -z`,
    );
    if ("error" in l) throw new Error(l.error);
    expect(
      l.tokens.map((t) =>
        t.kind === "flag" ? `flag ${t.name}` : `${t.kind} ${t.text}`,
      ),
    ).toEqual([
      "word a",
      "quoted b c",
      'quoted d "e"',
      "quoted f g",
      'json {"x": [1, "}"]}',
      "json [2]",
      "flag f",
      "flag n",
      "word -z",
    ]);
  });

  it("refuses an unclosed quote or bracket where it starts", () => {
    expect(lex("a 'b")).toMatchObject({ at: 2 });
    expect(lex('a {"b": 1')).toMatchObject({ error: "{ is not closed", at: 2 });
    expect(lex("a {b}")).toMatchObject({ at: 2 });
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
      'value: the string "4" is not a whole number from 1',
    );
  });

  it("refuses with the nearest signature's error, naming the argument, what it wanted, and where", () => {
    expect(refused("set editor.lineEnding cr")).toMatchObject({
      message: 'value: "cr" is not "lf" | "crlf"',
      at: 22,
    });
    expect(refused("set editor.tabWidth 0").message).toBe(
      "value: 0 is not a whole number from 1",
    );
    expect(refused('set editor.font {"family": 1}').message).toBe(
      "value: family: 1 is not a string",
    );
    expect(refused('set editor.font {"famly": "x"}').message).toMatch(
      /it has no key "famly"/u,
    );
    expect(refused("set editor.wrap 3").message).toBe(
      "value: 3 is not true or false",
    );
    // Every signature failed at the same place: what each wanted, together.
    expect(refused("set nothing.here 1")).toMatchObject({
      message:
        'key: nothing.here is not "editor.wrap", "editor.tabWidth", "editor.lineEnding", "editor.rulers" or 1 more',
      at: 4,
    });
  });

  it("lets any argument discriminate, and refuses a line two signatures take", () => {
    expect(ran("go here x").arguments).toEqual({ where: "here", thing: "x" });
    // A word is a number and a string alike; a quoted one only a string.
    expect(refused("go here 5").message).toMatch(/^ambiguous/u);
    expect(ran('go here "5"').arguments).toEqual({ where: "here", thing: "5" });
    const ambiguous = refused("go here top").message;
    expect(ambiguous).toMatch(/^ambiguous: the line fits 2 forms of go/u);
    expect(ambiguous).toMatch(/<mark: "top" \| "end">/u);
  });

  it("reads flags anywhere, --name=value and --name value alike; -- ends them", () => {
    const a = ran(":workspace.open --force --mode=full --depth 3 alpha x y");
    expect(a.flags).toEqual({ force: true, mode: "full", depth: 3 });
    expect(a.arguments).toEqual({ name: "alpha", tags: ["x", "y"] });
    expect(ran("workspace.open a --force x").flags).toEqual({ force: true });
    expect(ran("workspace.open -- --odd").arguments).toEqual({ name: "--odd" });
  });

  it("asks for help with --help or -h", () => {
    expect(readLine(TABLE, "workspace.open --help").kind).toBe("help");
    expect(readLine(TABLE, "set -h").kind).toBe("help");
  });

  it("refuses an unknown command, an unknown flag, a missing or extra argument", () => {
    expect(refused("teleport now").message).toBe("teleport is no command");
    expect(refused("workspace.open --fast a")).toMatchObject({
      message:
        "workspace.open has no flag --fast here (it has --force, --mode, --depth)",
      at: 15,
    });
    expect(refused("workspace.open --force=yes a").message).toBe(
      "--force takes no value",
    );
    expect(refused("workspace.open").message).toBe(
      "workspace.open needs name (a string (workspace))",
    );
    expect(refused("show_page:statiolake/review-relay x").message).toMatch(
      /one too many/u,
    );
    expect(ran("show_page:statiolake/review-relay").command).toBe(PAGE);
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
    expect(refused("%w").message).toBe("write takes no range");
  });

  it("reads a range by Vim's addresses", () => {
    expect(rangeLength("'<,'>s")).toBe(5);
    expect(rangeLength(".,$-1d")).toBe(5);
    expect(rangeLength("s/a/b/")).toBe(0);
  });
});

describe("a binding's arguments", () => {
  it("are one token each, resolved as a line is", () => {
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
        ':workspace.open <name: a string (workspace)> [<tags: a string>…] [--force] [--mode=<"full" | "saving">] [--depth=<a whole number>]',
        "    --force, -f: Even if it is open",
        "    name: Which",
      ].join("\n"),
    );
    expect(helpText(SET).split("\n")).toContain(
      ':set editor.lineEnding [<value: "lf" | "crlf">] [--persist]',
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
    expect(inserts("revi")[0]).toBe("show_page:statiolake/review-relay");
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

  it("completes the keys an object literal's schema declares", () => {
    const line = 'set editor.font {"family": "x", ';
    const c = complete(TABLE, line, line.length, candidates);
    expect(c.items.map((i) => i.insert)).toEqual(['"size": ']);
    expect(c.from).toBe(line.length);
    expect(inserts('set editor.font {"fa')).toEqual(['"family": ']);
  });
});
