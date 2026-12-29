import { describe, expect, it } from "vitest";
import {
  initialPage,
  pageKey,
  renderPage,
  visibleRows,
  type ExtensionPageState,
} from "./extensionPage/model";
import { focusKept } from "./rowKeys";
import {
  cursorIndex,
  initialTree,
  treeKey,
  treeRows,
  withListing,
  type TreeState,
} from "./fileTree/model";

const CLOSED = "adfgh";

/** Typed keys, the cursor's row after them, and the rows shown. */
const CASES: readonly (readonly [string, string, string])[] = [
  ["j", "d", CLOSED],
  ["k", "a", CLOSED],
  ["G", "h", CLOSED],
  ["Ggg", "a", CLOSED],
  ["2j", "f", CLOSED],
  ["9j", "h", CLOSED],
  ["10j", "h", CLOSED],
  ["G2k", "f", CLOSED],
  ["G9k", "a", CLOSED],
  ["3G", "f", CLOSED],
  ["9G", "h", CLOSED],
  ["G2gg", "d", CLOSED],
  ["<C-d>", "f", CLOSED],
  ["3<C-d>", "g", CLOSED],
  ["G<C-u>", "f", CLOSED],
  ["G3<C-u>", "d", CLOSED],
  ["2<Down>", "f", CLOSED],
  ["jl", "d", "adxyfgh"],
  ["jll", "x", "adxyfgh"],
  ["jlh", "d", CLOSED],
  ["jza", "d", "adxyfgh"],
  ["jzaza", "d", CLOSED],
  ["j<CR>", "d", "adxyfgh"],
  ["joo", "d", CLOSED],
  // A count is the next key's alone, and a key that is none ends it.
  ["3xj", "d", CLOSED],
  ["3gxj", "d", CLOSED],
];
const keysOf = (typed: string) => typed.match(/<[^>]+>|./gu) ?? [];
const NAMES = ["a", "d", "f", "g", "h"];

describe("the keys of rows, the same in every list", () => {
  it.each([...CASES])("%s in the file tree", (typed, at, shown) => {
    let s: TreeState = withListing(initialTree("/w"), "/w", {
      kind: "entries",
      entries: NAMES.map((name) => ({ name, directory: name < "f" })),
    });
    s = withListing(s, "/w/d", {
      kind: "entries",
      entries: ["x", "y"].map((name) => ({ name, directory: false })),
    });
    for (const key of keysOf(typed)) s = treeKey(s, key, 2).state;
    const rows = treeRows(s);
    expect(rows[cursorIndex(s, rows)]?.name).toBe(at);
    expect(rows.map((row) => row.name).join("")).toBe(shown);
  });

  it.each([...CASES])("%s in a page's list", (typed, at, shown) => {
    const row = (id: string) => ({ id, label: id });
    const node = {
      type: "list" as const,
      id: "n",
      rows: NAMES.map((id) =>
        id === "d"
          ? { ...row(id), collapsed: true, children: [row("x"), row("y")] }
          : row(id),
      ),
    };
    let s: ExtensionPageState = {
      ...renderPage(initialPage(), [node]),
      halfPage: 2,
    };
    for (const key of keysOf(typed)) s = pageKey(s, key).state;
    const list = s.lists.get("n")!;
    expect(list.focus).toBe(at);
    expect(
      visibleRows(node, list)
        .map((one) => one.row.id)
        .join(""),
    ).toBe(shown);
  });

  it.each(CASES.filter(([, , shown]) => shown === CLOSED))(
    "%s in a page's table",
    (typed, at) => {
      const node = {
        type: "table" as const,
        id: "n",
        columns: [{ id: "c", label: "c" }],
        rows: NAMES.map((id) => ({ id, cells: { c: id } })),
      };
      let s: ExtensionPageState = {
        ...renderPage(initialPage(), [node]),
        halfPage: 2,
      };
      for (const key of keysOf(typed)) s = pageKey(s, key).state;
      expect(s.tables.get("n")?.focus).toBe(at);
    },
  );
});

describe("the focused row once the rows changed", () => {
  it("is the same one, else the one now in its place, else the first", () => {
    expect(focusKept("b", ["a", "b"], ["c", "a", "b"])).toBe("b");
    expect(focusKept("b", ["a", "b", "c"], ["a", "c"])).toBe("c");
    expect(focusKept("c", ["a", "b", "c"], ["a", "b"])).toBe("b");
    expect(focusKept(undefined, ["a"], ["b", "c"])).toBe("b");
    expect(focusKept("x", ["a"], ["b", "c"])).toBe("b");
    expect(focusKept("a", ["a"], [])).toBeUndefined();
  });
});
