import { describe, expect, it } from "vitest";
import {
  activeRow,
  addItems,
  headingAt,
  movedTo,
  moveSelection,
  openPicker,
  setItems,
  setQuery,
  type Candidate,
  type PickerState,
} from "./picker.js";

const row = (id: string, more: Partial<Candidate> = {}): Candidate => ({
  id,
  label: id,
  ...more,
});
const rows = (state: PickerState<Candidate>) =>
  state.rows.map((r) => r.item.id);

describe("the one picker's candidates", () => {
  it("ranks by the query, a basename match first", () => {
    let s = openPicker([
      row("src/main/editor.ts"),
      row("docs/editor.md"),
      row("src/editor/page/main.tsx"),
    ]);
    expect(rows(s)).toEqual([
      "src/main/editor.ts",
      "docs/editor.md",
      "src/editor/page/main.tsx",
    ]);
    s = setQuery(s, "main");
    expect(rows(s)).toEqual(["src/editor/page/main.tsx", "src/main/editor.ts"]);
    expect([...s.rows[0].positions.values()]).toEqual([[16, 17, 18, 19]]);
  });

  it("refines the last ranking when the query extends it, and ranks everything again when it does not", () => {
    let s = openPicker([row("abc"), row("abd"), row("xyz")]);
    s = setQuery(s, "ab");
    expect(rows(s)).toEqual(["abc", "abd"]);
    s = setQuery(s, "abc");
    expect(rows(s)).toEqual(["abc"]);
    s = setQuery(s, "x");
    expect(rows(s)).toEqual(["xyz"]);
    s = setQuery(s, "");
    expect(rows(s)).toEqual(["abc", "abd", "xyz"]);
  });

  it("merges candidates that come into the ranking", () => {
    let s = openPicker([row("lib/a/fuzzy-old.ts")]);
    s = setQuery(s, "fuzzy");
    s = addItems(s, [row("core/fuzzy.ts"), row("other.ts")]);
    expect(rows(s)).toEqual(["core/fuzzy.ts", "lib/a/fuzzy-old.ts"]);
    expect(s.items).toHaveLength(3);
    // Given as a longer list that starts with the same ones: the same merge.
    const more = [...s.items, row("fuzzy")];
    expect(rows(setItems(s, more))).toEqual([
      "fuzzy",
      "core/fuzzy.ts",
      "lib/a/fuzzy-old.ts",
    ]);
  });

  it("keeps the selection on the row moved to while candidates come; a new query starts at the top", () => {
    let s = openPicker([row("b1"), row("b2")]);
    s = setQuery(s, "b");
    s = moveSelection(s, 1);
    expect(activeRow(s)?.id).toBe("b2");
    s = addItems(s, [row("b")]);
    expect(rows(s)).toEqual(["b", "b1", "b2"]);
    expect(activeRow(s)?.id).toBe("b2");
    s = setQuery(s, "b2");
    expect(s.active).toBe(0);
  });

  it("wraps one row round either end, and stops a page at it", () => {
    let s = openPicker([row("a"), row("b"), row("c")]);
    s = moveSelection(s, -1);
    expect(s.active).toBe(2);
    s = moveSelection(s, 1);
    expect(s.active).toBe(0);
    s = moveSelection(s, 8);
    expect(s.active).toBe(2);
    s = moveSelection(s, -8);
    expect(s.active).toBe(0);
    expect(moveSelection(openPicker([]), 1).active).toBe(0);
  });

  it("draws a source that ranks in the order given, nothing filtered", () => {
    let s = openPicker([row("zz"), row("a")], { ordered: true });
    s = setQuery(s, "a");
    expect(rows(s)).toEqual(["zz", "a"]);
  });

  it("leads with the pinned rows while nothing is typed and trails with them once something is", () => {
    const pinned = [row("new"), row("typed", { needsQuery: true })];
    let s = openPicker([row("alpha"), row("beta")], { pinned });
    expect(rows(s)).toEqual(["new", "alpha", "beta"]);
    s = setQuery(s, "al");
    expect(rows(s)).toEqual(["alpha", "new", "typed"]);
    // Blanks ask for nothing: the list stands as it was opened.
    expect(rows(setQuery(s, "  "))).toEqual(["new", "alpha", "beta"]);
  });

  it("puts an open row first and a row that makes a branch last, whatever the query scores", () => {
    const s = setQuery(
      openPicker([
        row("feature/x", { creates: true }),
        row("feature/x-old"),
        row("/remote/feature-x", { open: true }),
      ]),
      "featx",
    );
    expect(rows(s)).toEqual([
      "/remote/feature-x",
      "feature/x-old",
      "feature/x",
    ]);
  });

  it("draws a source the list only adds beneath the rest, once something is typed", () => {
    const s = openPicker([
      row("new terminal"),
      row("term.ts", { below: true, needsQuery: true }),
      row("term-x", { creates: true }),
    ]);
    expect(rows(s)).toEqual(["new terminal", "term-x"]);
    const typed = setQuery(s, "term");
    expect(rows(typed)).toEqual(["new terminal", "term.ts", "term-x"]);
    expect(rows(setQuery(typed, ""))).toEqual(["new terminal", "term-x"]);
  });

  it("gathers what a query finds by where it is, the best row's gathering first", () => {
    const s = openPicker([
      row("alpha", { within: "alpha" }),
      row("beta", { within: "beta" }),
      row("build it", { within: "alpha", needsQuery: true }),
      row("build", { within: "beta", needsQuery: true }),
    ]);
    expect(rows(s)).toEqual(["alpha", "beta"]);
    expect(headingAt(s, 0)).toBeUndefined();
    const typed = setQuery(s, "b");
    expect(rows(typed)).toEqual(["beta", "build", "build it"]);
    expect([0, 1, 2].map((at) => headingAt(typed, at))).toEqual([
      "beta",
      undefined,
      "alpha",
    ]);
  });

  it("puts a place found by its own name above what is in it", () => {
    const s = openPicker([
      row("beta-service", { within: "beta-service", place: true }),
      row("beta", { within: "beta-service" }),
      row("x beta", { within: "beta-service" }),
    ]);
    expect(rows(setQuery(s, "be"))[0]).toBe("beta-service");
    // Found otherwise than by how its name begins, it is ranked as any row.
    expect(rows(setQuery(s, "eta"))[0]).toBe("beta");
  });

  it("orders rows the query scores the same: a worktree after, then the shorter, then as given", () => {
    const s = setQuery(
      openPicker([
        row("/w/devhub-wt", { names: ["/w/devhub"], worktree: true }),
        row("/x/devhub"),
        row("/w/devhub"),
      ]),
      "devhub",
    );
    expect(rows(s)).toEqual(["/x/devhub", "/w/devhub", "/w/devhub-wt"]);
    // An empty query keeps the order given.
    expect(rows(openPicker([row("zz/z"), row("y"), row("x")]))).toEqual([
      "zz/z",
      "y",
      "x",
    ]);
  });
});

describe("where the highlight goes", () => {
  it.each([
    // at, count, by, in a list alone, in one under a field of its own
    [0, 3, 1, 1, 1],
    [2, 3, 1, 0, 0],
    [0, 3, -1, 2, -1],
    [-1, 3, 1, 0, 0],
    [-1, 3, -1, 2, -1],
    [1, 20, 8, 9, 9],
    [15, 20, 8, 19, 19],
    [3, 20, -8, 0, 0],
    [-1, 0, 1, -1, -1],
  ])("from %i of %i by %i: %i, or %i", (at, count, by, alone, under) => {
    expect(movedTo(at, count, by)).toBe(alone);
    expect(movedTo(at, count, by, { field: true })).toBe(under);
  });
});
