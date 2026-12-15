// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { historyRows } from "./CommandLine";

describe("the command line's rows", () => {
  it("are the lines run before, newest first, each once", () => {
    expect(historyRows(["w", "pane list", "w", "tabnew"], "")).toEqual([
      "tabnew",
      "w",
      "pane list",
    ]);
  });

  it("are filtered fuzzily by what is typed, the best match first", () => {
    const rows = historyRows(
      ["pane list", "pane split right", "write", "tabnew"],
      "pl",
    );
    expect(rows[0]).toBe("pane list");
    expect(rows).not.toContain("tabnew");
    expect(rows).not.toContain("write");
  });
});
