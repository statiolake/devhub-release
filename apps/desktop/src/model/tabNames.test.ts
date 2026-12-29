/** What a Workspace's tabs are called, and what of it stays where there is no room. */

import { aPageId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { LayoutTab } from "./layoutShape.js";
import { tabName, toldApart } from "./tabNames.js";

const pane = (id: string): LayoutTab["root"] => ({
  kind: "pane",
  id: aPageId(id),
  of: "terminal",
});
const tab = (over: Partial<LayoutTab> = {}): LayoutTab => ({
  root: pane("r1"),
  focused: aPageId("r1"),
  ...over,
});

describe("what a tab is called", () => {
  it("is the name the person gave, whatever its panes are called", () => {
    expect(
      tabName(tab({ name: "サーバー" }), { [aPageId("r1")]: "bash · api" }),
    ).toBe("サーバー");
  });
  it("is its focused pane's, and nothing while that has none", () => {
    expect(tabName(tab(), { [aPageId("r1")]: "bash · api" })).toBe(
      "bash · api",
    );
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
