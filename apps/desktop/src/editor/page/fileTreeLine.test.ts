/**
 * The file tree's commands on the command line (`docs/editor.md` "Files:
 * what the tree does with them"): each named `files:<id>` with its keys,
 * refused on a line not opened over the tree.
 */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../core/builtins";
import { FILE_TREE_COMMANDS } from "../../model/fileTreeCommands";
import {
  editorCommandNames,
  fileTreeLine,
  NOT_OVER_THE_TREE,
} from "./lineCompletion";

describe("the file tree's commands on the line", () => {
  const names = (overTree: boolean) =>
    editorCommandNames(builtinRegistry("mac"), "normal", overTree).filter(
      (one) => one.name.startsWith("files:"),
    );

  it("names every one, with its keys", () => {
    expect(names(true).map((one) => one.name)).toEqual(
      FILE_TREE_COMMANDS.map((one) => `files:${one.id}`),
    );
    expect(names(true).find((one) => one.name === "files:copy")?.keys).toEqual(
      expect.arrayContaining(["c"]),
    );
    expect(names(true).every((one) => one.refused === undefined)).toBe(true);
  });

  it("refuses each on a line not opened over the tree", () => {
    expect(names(false).map((one) => one.refused)).toEqual(
      FILE_TREE_COMMANDS.map(() => NOT_OVER_THE_TREE),
    );
  });

  it("reads a line naming one, and no other", () => {
    expect(fileTreeLine("files:copy")).toEqual({ id: "copy", rest: "" });
    expect(fileTreeLine(" files:trash now")).toEqual({
      id: "trash",
      rest: "now",
    });
    expect(fileTreeLine("files:nothing")).toBeUndefined();
    expect(fileTreeLine("substitute")).toBeUndefined();
  });
});
