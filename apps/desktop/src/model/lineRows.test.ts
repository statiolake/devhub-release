/** The rows under a `:` line: the lines run before and the commands typed towards, in one ranking. */
import { describe, expect, it } from "vitest";
import {
  complete,
  lineRows,
  lineRowTo,
  type CommandTable,
} from "./commandLine.js";
import { commandLineEntries, commandLineTable } from "./commandLineEntries.js";

const none: CommandTable = { all: () => [] };
const table = commandLineTable(
  commandLineEntries({
    bindings: [],
    available: (id) => id !== "close_workspace",
  }),
);
const lines = (history: readonly string[], typed: string, from = none) =>
  lineRows(history, from, typed).map((one) => one.line);

describe("the command line's rows", () => {
  it("are the lines run before while nothing is typed, newest first, each once", () => {
    expect(lines(["w", "pane list", "w", "tabnew"], "", table)).toEqual([
      "tabnew",
      "w",
      "pane list",
    ]);
  });

  it("are filtered by what is typed, the best match first", () => {
    const rows = lines(
      ["pane list", "pane split right", "write", "tabnew"],
      "pl",
    );
    expect(rows[0]).toBe("pane list");
    expect(rows).not.toContain("tabnew");
    expect(rows).not.toContain("write");
  });

  it("offer the commands typed towards, by name or by what they do", () => {
    expect(lines([], "toggle_side", table)[0]).toBe("toggle_sidebar");
    const [first] = lineRows([], table, "ワークスペースを閉じる");
    expect(first).toMatchObject({ line: "close_workspace", disabled: true });
    expect(first?.title).toContain("ワークスペース");
  });

  it("put a run of letters before the same letters scattered", () => {
    const names = ["mark_agent_unread", "open_markdown", "bwipeout_mark_d"];
    const some: CommandTable = {
      all: () => names.map((name) => ({ name, needs: "nothing" as const })),
    };
    expect(lines([], "markd", some)[0]).toBe("open_markdown");
    expect(complete(some, "markd", 5, () => []).items[0]?.insert).toBe(
      "open_markdown",
    );
  });

  it("put the command a short name is first, over those it only starts", () => {
    const some: CommandTable = {
      all: () => [
        { name: "wq", needs: "nothing" as const },
        { name: "xit", title: "write and close", needs: "nothing" as const },
        { name: "wall", abbreviation: "wa", needs: "nothing" as const },
        { name: "write", abbreviation: "w", needs: "nothing" as const },
      ],
    };
    expect(lines([], "w", some)[0]).toBe("write");
    expect(lines(["wq"], "w", some)[0]).toBe("write");
    expect(complete(some, "w", 1, () => []).items[0]?.insert).toBe("write");
    expect(lines([], "wa", some)[0]).toBe("wall");
  });

  it("orders those that match alike: a line run before, the newer first, then the shorter command", () => {
    const some: CommandTable = {
      all: () =>
        ["pane_split_right", "pane_list"].map((name) => ({
          name,
          needs: "nothing" as const,
        })),
    };
    expect(lines(["pane list", "pane split right"], "pane", some)).toEqual([
      "pane split right",
      "pane list",
      "pane_list",
      "pane_split_right",
    ]);
    expect(
      complete(some, "pane", 4, () => []).items.map((one) => one.insert),
    ).toEqual(["pane_list", "pane_split_right"]);
  });

  it("give a line that was run its command's row, once, before others alike", () => {
    const rows = lines(["toggle_sidebar"], "toggle_sidebar", table);
    expect(rows[0]).toBe("toggle_sidebar");
    expect(rows.filter((one) => one === "toggle_sidebar")).toHaveLength(1);
  });
});

describe("the highlight of the command line's rows", () => {
  /** `-` is a row that does nothing here. */
  const rows = (drawn: string) =>
    [...drawn].map((one, at) => ({
      line: String(at),
      ...(one === "-" ? { disabled: true as const } : {}),
    }));

  it.each([
    ["x-x", 0, 1, 2],
    ["x-x", 2, 1, 0],
    ["-xx", 1, -1, -1],
    ["x--x-x", 0, 4, 3],
    ["x----x", 0, 3, 5],
    ["x----x", 5, -3, 0],
    ["x-x-xx", 5, -4, 2],
    ["x--", 0, 2, 0],
    ["xx", -1, -8, -1],
    ["--", -1, 1, -1],
  ])("in %s from %i by %i is %i", (drawn, at, by, to) => {
    expect(lineRowTo(rows(drawn), at, by)).toBe(to);
  });
});
