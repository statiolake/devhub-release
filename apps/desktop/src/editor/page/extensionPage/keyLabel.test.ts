import { describe, expect, it } from "vitest";
import { keyLabels } from "./keyLabel";

describe("keyLabels", () => {
  it("reads the Editor's notation as keycaps", () => {
    expect(keyLabels("<C-d>")).toEqual(["Ctrl+D"]);
    expect(keyLabels("<S-F10>")).toEqual(["Shift+F10"]);
    expect(keyLabels("<CR>")).toEqual(["Enter"]);
    expect(keyLabels("<C-S-Tab>")).toEqual(["Ctrl+Shift+Tab"]);
    expect(keyLabels("]c")).toEqual(["]", "c"]);
    expect(keyLabels("g?")).toEqual(["g", "?"]);
    expect(keyLabels("R")).toEqual(["R"]);
  });
});
