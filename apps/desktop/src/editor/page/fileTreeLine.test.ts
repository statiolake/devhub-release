/**
 * The file tree's commands on the command line (`docs/editor.md` "Files:
 * what the tree does with them"): each named `files:<id>` with its keys,
 * refused on a line not opened over the tree.
 */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../core/builtins";
import { whoRuns } from "../../model/commandLine";
import { commandLineTable } from "../../model/commandLineEntries";
import { FILE_TREE_COMMANDS } from "../../model/fileTreeCommands";
import { editorCommands, NOT_OVER_THE_TREE } from "./lineCompletion";

describe("the file tree's commands on the line", () => {
  const names = (overTree: boolean) =>
    editorCommands(builtinRegistry("mac"), { mode: "normal", overTree }).filter(
      (one) => one.name.startsWith("files:"),
    );

  it("names every one, with its keys", () => {
    expect(names(true).map((one) => one.name)).toEqual(
      FILE_TREE_COMMANDS.map((one) => `files:${one.id}`),
    );
    expect(names(true).find((one) => one.name === "files:copy")?.keys).toEqual(
      expect.arrayContaining(["c"]),
    );
    expect(names(true).every((one) => one.reason === undefined)).toBe(true);
  });

  it("refuses each on a line not opened over the tree", () => {
    expect(names(false).map((one) => one.reason)).toEqual(
      FILE_TREE_COMMANDS.map(() => NOT_OVER_THE_TREE),
    );
  });

  it("reads a line naming one, and no other", () => {
    const who = (line: string) => {
      const runner = whoRuns(commandLineTable([], names(true)), line, true);
      return runner.kind === "tree"
        ? [runner.command.name, runner.read.kind]
        : runner.kind;
    };
    expect(who("files:copy")).toEqual(["files:copy", "run"]);
    expect(who(" :files:copy")).toEqual(["files:copy", "run"]);
    expect(who("files:copy --help")).toEqual(["files:copy", "help"]);
    // It takes no argument and no range.
    expect(who("files:trash now")).toEqual(["files:trash", "refused"]);
    expect(who("3files:copy")).toEqual(["files:copy", "refused"]);
    expect(who("files:nothing")).toBe("editor");
    expect(who("substitute")).toBe("editor");
  });
});
