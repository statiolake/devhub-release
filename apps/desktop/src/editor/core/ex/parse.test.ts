/**
 * Reading ex lines, over a registry of stand-ins with Vim's names and
 * abbreviations.
 */

import { coded } from "../../../model/vimErrors";
import { describe, expect, it } from "vitest";
import { defineEx, type ExSpec } from "../registry";
import { lineStart, parseExLine, type ParsedCommand } from "./parse";
import { registryOf } from "../vim.testKit";

const ex = (name: string, abbreviation?: string, more: Partial<ExSpec> = {}) =>
  defineEx({
    name,
    title: name,
    english: name,
    abbreviation,
    range: true,
    args: "raw",
    run() {},
    ...more,
  });

const registry = registryOf([
  ex("", undefined, { args: "none" }),
  ex("substitute", "s", { bar: true }),
  ex("split", "sp"),
  ex("set", "se", { range: false, bar: true }),
  ex("sort", "sor"),
  ex("write", "w", { bang: true, bar: true }),
  ex("wall", "wa", { range: false, args: "none" }),
  ex("nohlsearch", "noh", { range: false, args: "none" }),
  ex("normal", "norm", { bang: true, args: "required", text: true }),
  ex("copy", "co", { bar: true }),
  ex("t", "t", { bar: true }),
  ex("move", "m", { bar: true }),
  ex("global", "g", { bang: true }),
  ex("delete", "d", { args: "none", register: true, count: true }),
  ex("yank", "y", { args: "none", register: true, count: true }),
  ex("k", "k", { args: "required", bar: true }),
  ex("&&", undefined, { bar: true }),
  ex(">", undefined, { bar: true }),
  ex("!", undefined),
  ex("buffers", "buffers", { range: false, args: "none" }),
  ex("bnext", "bn", { range: false, args: "none" }),
  ex("bdelete", "bd", { range: false, args: "none" }),
  ex("tabnext", "tabn", { range: false, args: "none" }),
  ex("tabnew", "tabnew", { range: false, args: "none" }),
]);

const one = (line: string): ParsedCommand => {
  const all = parseExLine(line, registry);
  expect(all).toHaveLength(1);
  return all[0];
};

/** The parts a test reads, without the offsets. */
const brief = (p: ParsedCommand) => ({
  name: p.entry?.name,
  bang: p.bang,
  args: p.args,
  ...(p.range
    ? {
        range: p.range.addresses.map(
          (a) =>
            `${a.semicolon ? ";" : ""}${JSON.stringify(a.base)}${a.offsets.map((o) => (o < 0 ? String(o) : `+${String(o)}`)).join("")}`,
        ),
      }
    : {}),
  ...(p.register !== undefined ? { register: p.register } : {}),
  ...(p.count !== undefined ? { count: p.count } : {}),
  ...(p.error !== undefined ? { error: p.error } : {}),
});

const line = (n: number) => JSON.stringify({ kind: "line", line: n });
const CUR = JSON.stringify({ kind: "current" });
const LAST = JSON.stringify({ kind: "last" });
const mark = (name: string) => JSON.stringify({ kind: "mark", name });

describe("ex names", () => {
  it("abbreviations: at least the entry's, and a prefix of its name", () => {
    const names = [
      "s",
      "su",
      "sp",
      "se",
      "sor",
      "w",
      "wa",
      "noh",
      "norm",
      "t",
      "co",
      "m",
      "g",
      "d",
      "y",
      "ls",
      "bn",
      "tabn",
      "no",
    ].map((n) => parseExLine(n, registry)[0].entry?.name);
    expect(names).toEqual([
      "substitute",
      "substitute",
      "split",
      "set",
      "sort",
      "write",
      "wall",
      "nohlsearch",
      "normal",
      "t",
      "copy",
      "move",
      "global",
      "delete",
      "yank",
      undefined,
      "bnext",
      "tabnext",
      undefined,
    ]);
    expect(one("frob x").error).toEqual(
      coded("E492", "frob x というコマンドはありません"),
    );
    expect(one("  :frob").error).toEqual(
      coded("E492", "frob というコマンドはありません"),
    );
    expect(one("no").error).toEqual(
      coded("E492", "no というコマンドはありません"),
    );
  });

  it("an ambiguous abbreviation is E464", () => {
    const r = registryOf([ex("foo", "f"), ex("far", "f")]);
    expect(parseExLine("f", r)[0].error).toEqual(
      coded("E464", "コマンド名があいまいです: f"),
    );
    expect(parseExLine("fo", r)[0].entry?.name).toBe("foo");
  });

  it("Vim's one-character names, and :k with its mark glued on", () => {
    expect(brief(one("&&"))).toEqual({ name: "&&", bang: false, args: "" });
    expect(brief(one(">>"))).toEqual({ name: ">", bang: false, args: ">" });
    expect(brief(one("!ls -l"))).toEqual({
      name: "!",
      bang: false,
      args: "ls -l",
    });
    expect(brief(one("ka"))).toEqual({ name: "k", bang: false, args: "a" });
    expect(brief(one("k b"))).toEqual({ name: "k", bang: false, args: "b" });
  });
});

describe("the :machine modifier", () => {
  it("comes before the range and the name, and is not a name", () => {
    const p = one(":machine 1,3!sort");
    expect(p.machine).toBe(true);
    expect(brief(p)).toMatchObject({ name: "!", args: "sort" });
    expect(one("machine !ls").machine).toBe(true);
    expect(one("machine machine !ls").machine).toBe(true);
    expect(one("!ls").machine).toBe(false);
  });

  it("alone is E471, and a longer name is a name", () => {
    expect(one("machine").error).toEqual(coded("E471", "引数が必要です"));
    expect(one("machinery").error?.code).toBe("E492");
    expect(one("machinery").machine).toBe(false);
  });
});

describe("ex ranges", () => {
  it("numbers, . $ % and offsets", () => {
    expect(brief(one("%s/a/b/g")).range).toEqual([line(1), LAST]);
    expect(brief(one("3,7d")).range).toEqual([line(3), line(7)]);
    expect(brief(one(".,$-1d")).range).toEqual([CUR, `${LAST}-1`]);
    expect(brief(one("+3d")).range).toEqual([`${CUR}+3`]);
    expect(brief(one("-d")).range).toEqual([`${CUR}-1`]);
    expect(brief(one(".+2-1++d")).range).toEqual([`${CUR}+2-1+1+1`]);
    // a number after an address adds to it
    expect(brief(one(".5d")).range).toEqual([`${CUR}+5`]);
    // a missing address beside a comma is the current line
    expect(brief(one(",5d")).range).toEqual([CUR, line(5)]);
    expect(brief(one("5,d")).range).toEqual([line(5), CUR]);
  });

  it("marks, patterns, ; and *", () => {
    expect(brief(one("'a,'bd")).range).toEqual([mark("a"), mark("b")]);
    expect(brief(one("'<,'>d")).range).toEqual([mark("<"), mark(">")]);
    expect(brief(one("*y")).range).toEqual([mark("<"), mark(">")]);
    expect(brief(one("/foo/,/bar/d")).range).toEqual([
      JSON.stringify({ kind: "pattern", pattern: "foo", backwards: false }),
      JSON.stringify({ kind: "pattern", pattern: "bar", backwards: false }),
    ]);
    expect(brief(one("?a\\?b?+1d")).range).toEqual([
      `${JSON.stringify({ kind: "pattern", pattern: "a\\?b", backwards: true })}+1`,
    ]);
    // other escapes are the pattern's
    expect(brief(one("/a\\db/d")).range).toEqual([
      JSON.stringify({ kind: "pattern", pattern: "a\\db", backwards: false }),
    ]);
    expect(brief(one("\\/d")).range).toEqual([
      JSON.stringify({
        kind: "lastPattern",
        backwards: false,
        substitute: false,
      }),
    ]);
    expect(brief(one("2;+3d")).range).toEqual([line(2), `;${CUR}+3`]);
    // an unterminated pattern at the line's end is the whole rest
    expect(brief(one("/foo")).range).toEqual([
      JSON.stringify({ kind: "pattern", pattern: "foo", backwards: false }),
    ]);
  });

  it('a range alone is the "" command; blanks and colons around', () => {
    expect(brief(one("5"))).toEqual({
      name: "",
      bang: false,
      args: "",
      range: [line(5)],
    });
    expect(brief(one(" : 3 : d"))).toMatchObject({ name: "delete" });
    expect(one("").entry).toBeUndefined();
    expect(one("").error).toBeUndefined();
  });
});

describe("ex arguments, |, ! and errors", () => {
  it("| ends a command that takes it; one with the rest of the line keeps it", () => {
    const parts = parseExLine("s/a/b/|s/c\\|d/e/|g/x/s/1/2/|d", registry);
    expect(parts.map((p) => [p.entry?.name, p.args])).toEqual([
      ["substitute", "/a/b/"],
      ["substitute", "/c|d/e/"],
      ["global", "/x/s/1/2/|d"],
    ]);
    expect(parts.map((p) => [p.start, p.end])).toEqual([
      [0, 6],
      [7, 16],
      [17, 29],
    ]);
    // a command with no argument always ends at |
    expect(parseExLine("noh|3", registry).map((p) => p.entry?.name)).toEqual([
      "nohlsearch",
      "",
    ]);
    expect(
      parseExLine("normal! dd|x", registry).map((p) => [p.bang, p.args]),
    ).toEqual([[true, "dd|x"]]);
  });

  it("the offsets of a command's parts, for completion", () => {
    const [, second] = parseExLine("noh| 3,4w! foo", registry);
    expect(second).toMatchObject({
      start: 4,
      nameStart: 8,
      name: "w",
      argStart: 11,
      args: "foo",
      bang: true,
    });
  });

  it("a register and a count after the name", () => {
    expect(brief(one("d x 3"))).toMatchObject({ register: "x", count: 3 });
    expect(brief(one("d3"))).toMatchObject({ count: 3 });
    expect(brief(one("y a"))).toMatchObject({ register: "a" });
    expect(brief(one("y+"))).toMatchObject({ register: "+" });
    expect(one("d 0").error).toEqual(
      coded("E939", "回数には正の数を指定してください"),
    );
    expect(one("d x y").error).toEqual(
      coded("E488", "余分な文字があります: y"),
    );
  });

  it("the blanks after an argument are dropped, but not one after a \\, nor a text's", () => {
    expect(one("w name \t").args).toBe("name");
    expect(one("w name\\ ").args).toBe("name\\ ");
    // Only a space and a tab are blanks, as in Vim.
    expect(one("w name\u3000 ").args).toBe("name\u3000");
    expect(one("normal A ").args).toBe("A ");
    expect(one("normal  ").args).toBe("");
  });

  it("Vim's errors: E477 E481 E488 E471 E14", () => {
    expect(one("noh!").error).toEqual(
      coded("E477", "このコマンドには ! を付けられません"),
    );
    expect(one("3noh").error).toEqual(
      coded("E481", "このコマンドには範囲を付けられません"),
    );
    expect(one("noh x").error).toEqual(
      coded("E488", "余分な文字があります: x"),
    );
    expect(one("norm").error).toEqual(coded("E471", "引数が必要です"));
    expect(one("norm  ").error).toEqual(coded("E471", "引数が必要です"));
    expect(one("'").error).toEqual(coded("E14", "行の指定が正しくありません"));
    expect(one("3 x").error).toEqual(
      coded("E492", "3 x というコマンドはありません"),
    );
    // an error ends the line: what follows is not read
    expect(parseExLine("noh x|noh", registry)).toHaveLength(1);
  });
});

describe("the line's start", () => {
  it("'<,'> in visual mode, .,.+N-1 after a count, nothing for / and ?", () => {
    expect(lineStart(":", true, undefined)).toBe("'<,'>");
    expect(lineStart(":", true, 3)).toBe("'<,'>");
    expect(lineStart(":", false, 3)).toBe(".,.+2");
    expect(lineStart(":", false, 1)).toBe(".");
    expect(lineStart(":", false, undefined)).toBe("");
    expect(lineStart("/", true, 3)).toBe("");
  });
});
