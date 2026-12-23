import { describe, expect, it } from "vitest";
import { aPageId } from "./ids.testKit.js";
import { readTmuxLayout } from "./tmuxWindowLayout.js";

const ids = (pane: number) =>
  pane < 10 ? aPageId(`rpane000${String(pane)}`) : undefined;

describe("a tmux window's layout read as a tree", () => {
  it("reads one pane", () => {
    expect(readTmuxLayout("cc00,160x48,0,0,3", ids)).toEqual({
      kind: "pane",
      id: "rpane0003",
      of: "terminal",
    });
  });

  it("reads splits both ways, each child weighted by its cells", () => {
    // As tmux 3.x prints a window split left|right, the right one top/bottom.
    const tree = readTmuxLayout(
      "7f31,160x48,0,0{80x48,0,0,0,79x48,81,0[79x24,81,0,1,79x23,81,25,2]}",
      ids,
    );
    expect(tree).toEqual({
      kind: "split",
      axis: "row",
      children: [
        {
          node: { kind: "pane", id: "rpane0000", of: "terminal" },
          weight: 80,
        },
        {
          node: {
            kind: "split",
            axis: "column",
            children: [
              {
                node: { kind: "pane", id: "rpane0001", of: "terminal" },
                weight: 24,
              },
              {
                node: { kind: "pane", id: "rpane0002", of: "terminal" },
                weight: 23,
              },
            ],
          },
          weight: 79,
        },
      ],
    });
  });

  it("refuses what is not a layout, and a pane it cannot name", () => {
    expect(readTmuxLayout("", ids)).toBeUndefined();
    expect(readTmuxLayout("7f31,160x48,0,0{80x48,0,0,0", ids)).toBeUndefined();
    expect(readTmuxLayout("cc00,160x48,0,0,42", ids)).toBeUndefined();
    expect(readTmuxLayout("cc00,160x48,0,0,3trailing", ids)).toBeUndefined();
  });
});
