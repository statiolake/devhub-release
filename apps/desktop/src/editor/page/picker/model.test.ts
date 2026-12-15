import { describe, expect, it } from "vitest";
import { currentWindow, type Session } from "../../session/model";
import { openPath } from "../../session/open";
import { oneWindow } from "../../core/testing/tree";
import { splitPath, type PickerItem } from "./model";
import { bufferItems, openIn, openItem } from "./pickers";

const file = (path: string): PickerItem => ({ kind: "file", path });

describe("the Editor's candidates", () => {
  it("splits a path into its base name and folder", () => {
    expect(splitPath("a/b/c.ts")).toEqual(["c.ts", "a/b"]);
    expect(splitPath("c.ts")).toEqual(["c.ts", ""]);
  });

  it("opens with Command in a split to the right, with Command and Shift in one below", () => {
    expect(openIn({ split: false, alternate: false })).toBe("window");
    expect(openIn({ split: false, alternate: true })).toBe("right");
    expect(openIn({ split: true, alternate: false })).toBe("below");
  });
});

const open = (s: Session, path: string): Session =>
  openPath(s, { path }).session;

describe("the buffers source", () => {
  it("lists the alternate buffer first and the current one last", () => {
    let s = oneWindow();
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
  it("opens a file in the current window, or in a split to the right or below", () => {
    const s = oneWindow();
    const here = openItem(s, file("src/x.ts"), "window").session;
    expect(here.buffers.get(currentWindow(here).buffer)?.path).toBe(
      "/work/src/x.ts",
    );
    expect(here.windows.size).toBe(1);
    const split = openItem(s, file("src/x.ts"), "right");
    // The tree makes the new place's window on the file's buffer.
    const buffer = [...split.session.buffers.values()].find(
      (one) => one.path === "/work/src/x.ts",
    )?.number;
    expect(split.effects).toContainEqual({
      type: "pane",
      words: [
        "split",
        "right",
        "--of",
        "editor:1",
        "--kind",
        "editor",
        "--buffer",
        String(buffer),
        "--focus",
      ],
    });
  });

  it("shows a buffer by its number; one that went is E86", () => {
    let s = oneWindow();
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
