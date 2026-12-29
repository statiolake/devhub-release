import { aPageId } from "../../model/ids.testKit";
import { describe, expect, it } from "vitest";
import { tabKeys } from "./tabKeys";

const keys = (...layouts: readonly (readonly (readonly string[])[])[]) =>
  layouts
    .reduce(
      (before, panes) =>
        tabKeys(
          before,
          panes.map((tab) => tab.map(aPageId)),
        ),
      [] as ReturnType<typeof tabKeys>,
    )
    .map((one) => one.key);

describe("which tab is which", () => {
  it("is its first pane when it arrives", () => {
    expect(keys([["a", "b"], ["c"]])).toEqual(["a", "c"]);
  });

  it("stays while a pane it had is in it, whichever comes first", () => {
    expect(keys([["a", "b"], ["c"]], [["b", "a"], ["c"]])).toEqual(["a", "c"]);
    expect(keys([["a", "b"], ["c"]], [["b"], ["c"]])).toEqual(["a", "c"]);
    expect(keys([["a"], ["c"]], [["c"], ["a"]])).toEqual(["c", "a"]);
  });

  it("is not the tab a pane of another's was dropped in", () => {
    expect(keys([["a"], ["b", "c"]], [["c", "a"], ["b"]])).toEqual(["a", "b"]);
  });

  it("gives a pane that left for a tab of its own a key no other tab has", () => {
    const after = keys([["a", "b"]], [["b"], ["a"]]);
    expect(after[0]).toBe("a");
    expect(new Set(after).size).toBe(2);
  });

  it("does not give a tab that is new the key of one that just went", () => {
    expect(keys([["a", "b"]], [["b"]], [["a"]])[0]).not.toBe("a");
  });
});
