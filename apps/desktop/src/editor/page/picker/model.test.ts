import { describe, expect, it } from "vitest";
import { currentWindow, emptySession, type Session } from "../../session/model";
import { openPath } from "../../session/open";
import { tabWindows, currentTabPage } from "../../session/model";
import { splitPath, type PickerItem } from "./model";
import { bufferItems, openIn, openItem } from "./pickers";

const file = (path: string): PickerItem => ({ kind: "file", path });

describe("the Editor's candidates", () => {
  it("splits a path into its base name and folder", () => {
    expect(splitPath("a/b/c.ts")).toEqual(["c.ts", "a/b"]);
    expect(splitPath("c.ts")).toEqual(["c.ts", ""]);
  });

  it("opens to the side in a split to the left, the other way in one above", () => {
    expect(openIn({ split: false, alternate: false })).toBe("window");
    expect(openIn({ split: true, alternate: false })).toBe("left");
    expect(openIn({ split: false, alternate: true })).toBe("above");
  });
});

const open = (s: Session, path: string): Session =>
  openPath(s, { path }).session;

describe("the buffers source", () => {
  it("lists the alternate buffer first and the current one last", () => {
    let s = emptySession("/work").session;
    s = open(s, "a.ts");
    s = open(s, "b.ts");
    s = open(s, "c.ts");
    const items = bufferItems(s);
    expect(items.map((i) => (i.kind === "buffer" ? i.name : ""))).toEqual([
      "b.ts",
      "a.ts",
      "c.ts",
    ]);
  });
});

describe("opening an item", () => {
  it("opens a file in the current window, or in a split to the left or above", () => {
    const s = emptySession("/work").session;
    const here = openItem(s, file("src/x.ts"), "window").session;
    expect(here.buffers.get(currentWindow(here).buffer)?.path).toBe(
      "/work/src/x.ts",
    );
    expect(tabWindows(currentTabPage(here))).toHaveLength(1);
    const split = openItem(s, file("src/x.ts"), "left").session;
    expect(tabWindows(currentTabPage(split))).toHaveLength(2);
    expect(split.buffers.get(currentWindow(split).buffer)?.path).toBe(
      "/work/src/x.ts",
    );
  });

  it("shows a buffer by its number; one that went is E86", () => {
    let s = emptySession("/work").session;
    s = open(s, "a.ts");
    s = open(s, "b.ts");
    const [first] = bufferItems(s);
    const after = openItem(s, first, "window").session;
    expect(after.buffers.get(currentWindow(after).buffer)?.path).toBe(
      "/work/a.ts",
    );
    const gone: PickerItem = {
      kind: "buffer",
      number: 99,
      name: "x",
      modified: false,
    };
    expect(openItem(s, gone, "window").error).toBe(
      "E86: バッファ 99 はありません",
    );
  });
});
