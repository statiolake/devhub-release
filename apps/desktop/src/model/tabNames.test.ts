import { aPageId, aPaneId, aTabId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { LayoutTab } from "./layoutShape.js";
import { type PageFaces, tabName, toldApart } from "./tabNames.js";

const SHELL = aPageId("shell");
const faces: PageFaces = {
  [SHELL]: { label: "bash · api", glyph: "terminal" },
};
const tab = (over: Partial<LayoutTab> = {}): LayoutTab => ({
  id: aTabId("tab"),
  root: { kind: "pane", id: aPaneId("pane"), pageId: SHELL, coveredIds: [] },
  focusedId: aPaneId("pane"),
  ...over,
});

describe("what a tab is called", () => {
  it("is the name the person gave, whatever its panes are called", () => {
    expect(tabName(tab({ name: "サーバー" }), faces)).toBe("サーバー");
  });
  it("is its focused pane's, and nothing while that has none", () => {
    expect(tabName(tab(), faces)).toBe("bash · api");
    expect(tabName(tab(), {})).toBe("");
  });
});

/** `lead|tell#number` of each. */
const told = (...names: string[]) =>
  toldApart(names).map(
    ({ lead, tell, number }) =>
      `${lead}|${tell}${number === undefined ? "" : `#${String(number)}`}`,
  );

describe("tabs side by side", () => {
  it("are told by where their names part, at a word", () => {
    expect(told("bash · api", "bash · admin", "vim · api")).toEqual([
      "bash · |api",
      "bash · |admin",
      "|vim · api",
    ]);
    expect(told("notes", "notes 2")).toEqual(["|notes", "notes| 2"]);
  });
  it("numbers equal names in their order", () => {
    expect(told("bash · api", "vim", "bash · api")).toEqual([
      "|bash · api#1",
      "|vim",
      "|bash · api#2",
    ]);
  });
  it("tells a path by its file, and files of one name by where their paths part", () => {
    expect(told("src/shell/Picker.tsx", "README.md")).toEqual([
      "src/shell/|Picker.tsx",
      "|README.md",
    ]);
    expect(told("src/a/index.ts", "src/b/index.ts", "src/b/x.ts")).toEqual([
      "src/|a/index.ts",
      "src/|b/index.ts",
      "src/b/|x.ts",
    ]);
  });
  it("leaves a name alone in the strip whole", () => {
    expect(told("bash · api")).toEqual(["|bash · api"]);
    expect(told("", "")).toEqual(["|", "|"]);
  });
});
