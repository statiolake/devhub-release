/**
 * How a line begins is read once (`model/lineHead.ts`): the ex commands'
 * parser, which runs the line, and the command line's table, which
 * completes, helps and refuses it, find the same command at the same
 * place, whatever range stands before it. The ranges are stock Neovim's
 * (`:help cmdline-ranges`), each tried in one.
 */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../core/builtins";
import { parseExLine } from "../core/ex/parse";
import { vim } from "../core/vim.testKit";
import { complete, readHead, readLine } from "../../model/commandLine";
import type { LineAddress } from "../../model/lineHead";
import {
  commandLineEntries,
  commandLineTable,
} from "../../model/commandLineEntries";
import { editorCommands } from "./lineCompletion";

const registry = builtinRegistry("mac");
const table = commandLineTable(
  commandLineEntries({ bindings: [], available: () => true }),
  editorCommands(registry, { mode: "normal", overTree: false }),
);

/** The addresses as Vim would write them, one blank between two. */
const written = (one: LineAddress): string => {
  const { base } = one;
  const text = {
    current: () => ".",
    last: () => "$",
    line: () => String((base as { line: number }).line),
    mark: () => `'${(base as { name: string }).name}`,
    pattern: () => `/${(base as { pattern: string }).pattern}/`,
    lastPattern: () => "\\/",
  }[base.kind]();
  return `${one.semicolon ? ";" : ""}${one.from ? written(one.from) : ""}${text}${one.offsets.map((n) => (n < 0 ? String(n) : `+${String(n)}`)).join("")}`;
};

describe("a line's range and name", () => {
  it.each([
    // line, addresses, command, where its name starts
    ["d", "", "delete", 0],
    [" : 5d", "5", "delete", 4],
    ["5 d", "5", "delete", 2],
    ["3:d", "3", "delete", 2],
    ["5::d", "5", "delete", 3],
    ["3 +2d", "3+2", "delete", 4],
    ["$ -1d", "$-1", "delete", 4],
    [".5d", ".+5", "delete", 2],
    ["3 5d", "3+5", "delete", 3],
    ["'ad", "'a", "delete", 2],
    ["%d", "1 $", "delete", 1],
    ["% d", "1 $", "delete", 2],
    ["3,%d", "3 1 $", "delete", 3],
    ["%,3d", "1 $ 3", "delete", 3],
    ["*s/a/b/", "'< '>", "substitute", 1],
    [",5d", ". 5", "delete", 2],
    ["5,d", "5 .", "delete", 2],
    [",d", ". .", "delete", 1],
    ["3,,d", "3 . .", "delete", 3],
    ["3;+2d", "3 ;.+2", "delete", 4],
    ["5  ;  6d", "5 ;6", "delete", 7],
    ["/g7/+1d", "/g7/+1", "delete", 6],
    ["/c3//g7/d", "/c3//g7/", "delete", 8],
    ["/c3/+1/g7/d", "/c3/+1/g7/", "delete", 10],
    ["-2+1d", ".-2+1", "delete", 4],
    ["3!sort", "3", "!", 1],
    ["3>", "3", ">", 1],
    ["ka", "", "k", 0],
    ["machine !ls", "", "!", 8],
    ["w!", "", "write", 0],
  ])("%s", (line, addresses, command, nameStart) => {
    const [ex] = parseExLine(line, registry);
    expect({
      addresses: ex.range?.addresses.map(written).join(" ") ?? "",
      command: ex.entry?.name,
      nameStart: ex.nameStart,
      error: ex.error,
    }).toEqual({ addresses, command, nameStart, error: undefined });
    const head = readHead(table, line);
    expect([head.command?.name, head.nameStart]).toEqual([command, nameStart]);
  });

  // Vim drops what a range is run into and takes no part of (`3.d` deletes
  // line 3): here it is no command.
  it.each(["3.d", "3,*d", "%%d", "delx", "'", "\\x"])(
    "%s is no command in either",
    (line) => {
      expect(parseExLine(line, registry)[0].error?.code).toMatch(
        /^E(?:492|14|10)$/u,
      );
      expect(readHead(table, line).command).toBeUndefined();
      expect(readLine(table, line).kind).toBe("refused");
    },
  );

  it("a DevHub command takes no range and no :machine", () => {
    expect(readLine(table, "3add_workspace")).toMatchObject({
      message: "add_workspace は範囲を取りません",
    });
    expect(readHead(table, "machine add_workspace").command).toBeUndefined();
  });

  it("a name still being typed completes though :k reads it", () => {
    const names = complete(table, "key", 3, () => []).items.map(
      (one) => one.insert,
    );
    expect(names.length).toBeGreaterThan(0);
    expect(complete(table, "3 +2del", 7, () => []).from).toBe(4);
  });
});

it("a pattern right after a pattern is searched from its line", () => {
  vim("|b\na\nb\nc").keys(":/a//b/d<CR>").is("b\na\n|c");
});

it("a bare number after an address adds to it", () => {
  vim("|1\n2\n3\n4").keys(":1 2d<CR>").is("1\n2\n|4");
});
