import { describe, expect, it } from "vitest";
import { aNewPane, pageOfPane } from "./layout.testKit.js";
import { readTmuxLayout } from "./tmuxWindowLayout.js";

const paneOf = (pane: number) =>
  pane < 10 ? aNewPane(`rpane000${String(pane)}`) : undefined;

const leaf = (id: string) => ({
  kind: "pane",
  id,
  pageId: pageOfPane(id),
  coveredIds: [],
});

describe("a tmux window's layout read as a tree", () => {
  it("reads one pane", () => {
    expect(readTmuxLayout("cc00,160x48,0,0,3", paneOf)).toEqual(
      leaf("rpane0003"),
    );
  });

  it("reads splits both ways, each child weighted by its cells", () => {
    // As tmux 3.x prints a window split left|right, the right one top/bottom.
    const tree = readTmuxLayout(
      "7f31,160x48,0,0{80x48,0,0,0,79x48,81,0[79x24,81,0,1,79x23,81,25,2]}",
      paneOf,
    );
    expect(tree).toEqual({
      kind: "split",
      id: expect.any(String),
      axis: "row",
      children: [
        {
          node: leaf("rpane0000"),
          weight: 80,
        },
        {
          node: {
            kind: "split",
            id: expect.any(String),
            axis: "column",
            children: [
              {
                node: leaf("rpane0001"),
                weight: 24,
              },
              {
                node: leaf("rpane0002"),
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
    expect(readTmuxLayout("", paneOf)).toBeUndefined();
    expect(
      readTmuxLayout("7f31,160x48,0,0{80x48,0,0,0", paneOf),
    ).toBeUndefined();
    expect(readTmuxLayout("cc00,160x48,0,0,42", paneOf)).toBeUndefined();
    expect(readTmuxLayout("cc00,160x48,0,0,3trailing", paneOf)).toBeUndefined();
  });
});
