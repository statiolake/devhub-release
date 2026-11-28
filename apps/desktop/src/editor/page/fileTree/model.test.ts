import { describe, expect, it } from "vitest";
import type { Key } from "../../core/types";
import {
  createTarget,
  cursorIndex,
  initialTree,
  renamed,
  reveal,
  shownDirectories,
  sortEntries,
  treeKey,
  treeRows,
  withListing,
  type TreeEntry,
  type TreeState,
  type TreeStep,
} from "./model";

const dir = (name: string): TreeEntry => ({ name, directory: true });
const file = (name: string): TreeEntry => ({ name, directory: false });

/** A tree on /w with: src/ (a.ts, lib/ (x.ts)), docs/, .env, README.md, b10.txt, b9.txt */
function tree(): TreeState {
  let s = initialTree("/w");
  s = withListing(s, "/w", {
    kind: "entries",
    entries: [
      file("README.md"),
      dir("src"),
      file(".env"),
      file("b10.txt"),
      dir("docs"),
      file("b9.txt"),
    ],
  });
  s = withListing(s, "/w/src", {
    kind: "entries",
    entries: [file("a.ts"), dir("lib")],
  });
  s = withListing(s, "/w/src/lib", {
    kind: "entries",
    entries: [file("x.ts")],
  });
  return s;
}

/** Feed keys; the effects of every step, in order. */
function keys(
  start: TreeState,
  ...typed: Key[]
): TreeStep & { all: TreeStep["effects"] } {
  let s = start;
  const all: TreeStep["effects"][number][] = [];
  let last: TreeStep = { state: s, effects: [] };
  for (const key of typed) {
    last = treeKey(s, key);
    s = last.state;
    all.push(...last.effects);
  }
  return { ...last, all };
}

const shown = (s: TreeState) =>
  treeRows(s).map(
    (row) => `${"  ".repeat(row.depth)}${row.name}${row.directory ? "/" : ""}`,
  );
const cursorName = (s: TreeState) => {
  const rows = treeRows(s);
  return rows[cursorIndex(s, rows)]?.path;
};

describe("the file tree's rows", () => {
  it("puts directories first, then files, by name with numbers by value, dot files shown", () => {
    expect(shown(tree())).toEqual([
      "docs/",
      "src/",
      ".env",
      "b9.txt",
      "b10.txt",
      "README.md",
    ]);
    expect(
      sortEntries([file("B"), file("a"), dir("z")]).map((e) => e.name),
    ).toEqual(["z", "a", "B"]);
  });

  it("shows an expanded directory's entries under it, with the directories it is in", () => {
    const s = { ...tree(), expanded: new Set(["/w/src", "/w/src/lib"]) };
    expect(shown(s)).toEqual([
      "docs/",
      "src/",
      "  lib/",
      "    x.ts",
      "  a.ts",
      ".env",
      "b9.txt",
      "b10.txt",
      "README.md",
    ]);
    const x = treeRows(s).find((row) => row.name === "x.ts");
    expect(x?.ancestors).toEqual(["/w/src", "/w/src/lib"]);
    expect(shownDirectories(s)).toEqual(["/w", "/w/src", "/w/src/lib"]);
  });

  it("filters files by name, case aside, and keeps the directories", () => {
    const s = { ...tree(), filter: "B1" };
    expect(shown(s)).toEqual(["docs/", "src/", "b10.txt"]);
  });
});

describe("the file tree's keys", () => {
  it("j k move, gg G go to the ends, and a move past an end beeps", () => {
    let s = tree();
    expect(cursorName(s)).toBe("/w/docs");
    s = keys(s, "j", "j").state;
    expect(cursorName(s)).toBe("/w/.env");
    s = keys(s, "G").state;
    expect(cursorName(s)).toBe("/w/README.md");
    expect(treeKey(s, "j").beep).toBe(true);
    s = keys(s, "g", "g").state;
    expect(cursorName(s)).toBe("/w/docs");
    expect(treeKey(s, "k").beep).toBe(true);
  });

  it("l opens a closed folder (listing it the first time), goes into an open one, opens a file", () => {
    let s = tree();
    // docs/ was never listed: it is, and shows nothing until it answers.
    let r = keys(s, "l");
    expect(r.effects).toEqual([{ type: "list", directories: ["/w/docs"] }]);
    expect(treeRows(r.state)[0]?.status).toBe("loading");
    s = keys(tree(), "j", "l").state;
    expect(shown(s).slice(0, 5)).toEqual([
      "docs/",
      "src/",
      "  lib/",
      "  a.ts",
      ".env",
    ]);
    s = keys(s, "l").state;
    expect(cursorName(s)).toBe("/w/src/lib");
    r = keys(s, "j", "l");
    expect(r.effects).toEqual([{ type: "open", path: "/w/src/a.ts" }]);
  });

  it("h closes an open folder, else goes to the parent and closes it", () => {
    let s = keys(tree(), "j", "l", "l", "l").state; // src/ open, lib/ open, on lib
    expect(cursorName(s)).toBe("/w/src/lib");
    s = keys(s, "j").state; // x.ts
    s = keys(s, "h").state;
    expect(cursorName(s)).toBe("/w/src/lib");
    expect(s.expanded.has("/w/src/lib")).toBe(false);
    s = keys(s, "h").state;
    expect(cursorName(s)).toBe("/w/src");
    expect(s.expanded.has("/w/src")).toBe(false);
    expect(treeKey(s, "h").beep).toBe(true);
  });

  it("<CR> and o open a file and open or close a folder", () => {
    let s = keys(tree(), "j", "<CR>").state;
    expect(s.expanded.has("/w/src")).toBe(true);
    s = keys(s, "o").state;
    expect(s.expanded.has("/w/src")).toBe(false);
    expect(keys(s, "j", "o").effects).toEqual([
      { type: "open", path: "/w/.env" },
    ]);
  });

  it("; + <C-CR> make the node (a file's folder) the root, and - goes up", () => {
    for (const key of [";", "+", "<C-CR>"] as const) {
      const s = keys(tree(), "j", key).state;
      expect(s.root).toBe("/w/src");
      expect(shown(s)).toEqual(["lib/", "a.ts"]);
    }
    let s = keys(tree(), "j", "l", "j", "j", ";").state; // on a.ts
    expect(s.root).toBe("/w/src");
    const up = keys(s, "-");
    s = up.state;
    expect(s.root).toBe("/w");
    // Where it was stays open, and the cursor on the same entry.
    expect(s.expanded.has("/w/src")).toBe(true);
    expect(cursorName(s)).toBe("/w/src/a.ts");
    const top = keys(tree(), "-");
    expect(top.state.root).toBe("/");
    expect(top.effects).toEqual([{ type: "list", directories: ["/"] }]);
  });

  it("a r d R / q ask the page, each about the cursor's row", () => {
    const s = keys(tree(), "j", "l").state; // on src/
    expect(keys(s, "a").effects).toEqual([
      { type: "create", directory: "/w/src" },
    ]);
    const onFile = keys(s, "j", "j").state; // a.ts
    expect(createTarget(onFile)).toBe("/w/src");
    expect(keys(onFile, "r").effects).toEqual([
      { type: "rename", path: "/w/src/a.ts" },
    ]);
    expect(keys(onFile, "d").effects).toEqual([
      { type: "delete", path: "/w/src/a.ts" },
    ]);
    expect(keys(s, "R").effects).toEqual([
      { type: "list", directories: ["/w", "/w/src"] },
    ]);
    expect(keys(s, "/").effects).toEqual([{ type: "filter" }]);
    expect(keys(s, "q").effects).toEqual([{ type: "close" }]);
    expect(keys(s, "<C-b>").effects).toEqual([{ type: "close" }]);
    expect(keys({ ...s, filter: "x" }, "<Esc>").state.filter).toBe("");
  });

  it("<C-w>l goes back to the editor, <C-w>< and <C-w>> resize, anything else beeps", () => {
    const s = tree();
    expect(keys(s, "<C-w>", "l").effects).toEqual([{ type: "focusEditor" }]);
    expect(keys(s, "<C-w>", "<C-l>").effects).toEqual([
      { type: "focusEditor" },
    ]);
    expect(keys(s, "<C-w>", "<lt>").effects).toEqual([
      { type: "resize", by: -16 },
    ]);
    expect(keys(s, "<C-w>", ">").effects).toEqual([{ type: "resize", by: 16 }]);
    const other = keys(s, "<C-w>", "j");
    expect(other.beep).toBe(true);
    expect(other.state.pending).toBeUndefined();
    expect(treeKey(s, "x").beep).toBe(true);
  });
});

describe("the file tree after a change", () => {
  it("keeps the cursor on its entry when a listing changes, and on the row where it was when it is gone", () => {
    let s = keys(tree(), "j", "j", "j").state; // b9.txt
    expect(cursorName(s)).toBe("/w/b9.txt");
    s = withListing(s, "/w", {
      kind: "entries",
      entries: [dir("src"), file("b9.txt"), file("new.txt")],
    });
    expect(cursorName(s)).toBe("/w/b9.txt");
    s = withListing(s, "/w", {
      kind: "entries",
      entries: [dir("src"), file("new.txt")],
    });
    expect(cursorName(s)).toBe("/w/new.txt");
  });

  it("a rename moves the expanded folders and the cursor; reveal opens the way to a path", () => {
    let s = keys(tree(), "j", "l", "l", "l").state; // src/ and lib/ open, on lib
    s = renamed(s, "/w/src", "/w/source");
    expect([...s.expanded].sort()).toEqual(["/w/source", "/w/source/lib"]);
    expect(s.cursor).toBe("/w/source/lib");
    const r = reveal(initialTree("/w"), "/w/a/b/c.txt");
    expect([...r.state.expanded].sort()).toEqual(["/w/a", "/w/a/b"]);
    expect(r.state.cursor).toBe("/w/a/b/c.txt");
    expect(r.effects).toEqual([
      { type: "list", directories: ["/w/a/b", "/w/a"] },
    ]);
  });
});
