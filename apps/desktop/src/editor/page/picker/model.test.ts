import { describe, expect, it } from "vitest";
import { currentWindow, emptySession, type Session } from "../../session/model";
import { openPath } from "../../session/open";
import { tabWindows, currentTabPage } from "../../session/model";
import {
  addItems,
  itemKey,
  moveSelection,
  openPicker,
  selectedItem,
  setQuery,
  splitPath,
  type PickerItem,
  type PickerState,
} from "./model";
import { bufferItems, openItem } from "./pickers";

const file = (path: string): PickerItem => ({ kind: "file", path });
const rows = (state: PickerState) =>
  state.ranked.map((r) => itemKey(r.item).slice(2));

describe("the picker's state", () => {
  it("ranks files by the query, a basename match first", () => {
    let s = openPicker("files", [
      file("src/main/editor.ts"),
      file("docs/editor.md"),
      file("src/editor/page/main.tsx"),
    ]);
    expect(rows(s)).toEqual([
      "src/main/editor.ts",
      "docs/editor.md",
      "src/editor/page/main.tsx",
    ]);
    s = setQuery(s, "main");
    expect(rows(s)).toEqual(["src/editor/page/main.tsx", "src/main/editor.ts"]);
    expect(s.ranked[0].positions).toEqual([16, 17, 18, 19]);
  });

  it("refines the last ranking when the query extends it, and ranks everything again when it does not", () => {
    let s = openPicker("files", [file("abc"), file("abd"), file("xyz")]);
    s = setQuery(s, "ab");
    expect(rows(s)).toEqual(["abc", "abd"]);
    s = setQuery(s, "abc");
    expect(rows(s)).toEqual(["abc"]);
    s = setQuery(s, "x");
    expect(rows(s)).toEqual(["xyz"]);
    s = setQuery(s, "");
    expect(rows(s)).toEqual(["abc", "abd", "xyz"]);
  });

  it("merges a batch that comes into the ranking", () => {
    let s = openPicker("files", [file("lib/a/fuzzy-old.ts")], {
      loading: true,
    });
    s = setQuery(s, "fuzzy");
    s = addItems(s, [file("core/fuzzy.ts"), file("other.ts")]);
    expect(rows(s)).toEqual(["core/fuzzy.ts", "lib/a/fuzzy-old.ts"]);
    expect(s.items).toHaveLength(3);
  });

  it("keeps the selection on the item moved to while batches come; a new query starts at the top", () => {
    let s = openPicker("files", [file("b1"), file("b2")], { loading: true });
    s = setQuery(s, "b");
    s = moveSelection(s, 1);
    expect(selectedItem(s)).toEqual(file("b2"));
    s = addItems(s, [file("b")]);
    expect(rows(s)).toEqual(["b", "b1", "b2"]);
    expect(selectedItem(s)).toEqual(file("b2"));
    s = setQuery(s, "b2");
    expect(s.selected).toBe(0);
  });

  it("moves the selection, stopping at either end", () => {
    let s = openPicker("files", [file("a"), file("b"), file("c")]);
    s = moveSelection(s, -1);
    expect(s.selected).toBe(0);
    s = moveSelection(s, 5);
    expect(s.selected).toBe(2);
    expect(moveSelection(openPicker("files"), 1).selected).toBe(0);
  });

  it("splits a path into its base name and folder", () => {
    expect(splitPath("a/b/c.ts")).toEqual(["c.ts", "a/b"]);
    expect(splitPath("c.ts")).toEqual(["c.ts", ""]);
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
      "E86: Buffer 99 does not exist",
    );
  });
});
