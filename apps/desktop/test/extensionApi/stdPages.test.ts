/** `@devhub/api/std/pages`: the models of list, tree, table and form. */

import { describe, expect, it } from "vitest";
import type {
  EmptyNode,
  ListNode,
  ListRow,
} from "../../../../packages/extension-api/devhub.js";
import {
  formModel,
  listModel,
  tableModel,
  type TableRow,
  treeModel,
} from "../../../../packages/extension-api/std/pages/index.js";

function list(node: ListNode | EmptyNode): ListNode {
  if (node.type !== "list") throw new Error("expected a list");
  return node;
}
const topRows = (node: ListNode | EmptyNode): readonly ListRow[] =>
  list(node).rows ?? [];
const rowIds = (node: ListNode | EmptyNode) => topRows(node).map((r) => r.id);

describe("std/pages list", () => {
  const sections = [
    { id: "run", title: "Running" },
    { id: "stop", title: "Stopped", collapsed: true },
  ];
  it("groups into sections, counts, drops empty ones, says empty with nothing", () => {
    const m = listModel({ id: "l", sections, emptyMessage: "None" });
    expect(m.render()).toEqual({ type: "empty", id: "l", message: "None" });
    m.set([
      { id: "a", label: "a", section: "stop" },
      { id: "b", label: "b", section: "stop" },
    ]);
    const node = m.render();
    if (node.type !== "list") throw new Error("list");
    expect(node.sections?.map((s) => [s.id, s.badge, s.collapsed])).toEqual([
      ["stop", 2, true],
    ]);
    expect(m.focused).toBeUndefined();
  });

  it("refuses an undeclared section", () => {
    const m = listModel({ id: "l", sections });
    expect(() => m.set([{ id: "a", label: "a", section: "x" }])).toThrow(
      /does not declare/,
    );
    expect(() =>
      listModel({ id: "l" }).set([{ id: "a", label: "a", section: "x" }]),
    ).toThrow(/has none/);
  });

  it("keeps the focus across renders, moving to the next row when it goes", () => {
    const m = listModel({ id: "l" });
    const item = (id: string) => ({ id, label: id });
    m.set(["a", "b", "c", "d"].map(item));
    expect(m.focused).toBe("a");
    m.apply({ row: "c" });
    m.set(["a", "b", "c", "d", "e"].map(item));
    expect(m.focused).toBe("c");
    m.set(["a", "b", "d"].map(item));
    expect(m.focused).toBe("d");
    m.focus("d");
    m.set(["a", "b"].map(item));
    expect(m.focused).toBe("b");
    expect(() => m.focus("zz")).toThrow(/not a row/);
    const node = m.render();
    expect(node.type === "list" && node.focus).toBe("b");
  });

  it("keeps collapse, and moves the focus to a collapsed ancestor", () => {
    const m = listModel({ id: "l", sections });
    const items = [
      {
        id: "p",
        label: "p",
        section: "run",
        children: [{ id: "q", label: "q" }],
      },
    ];
    m.set(items);
    m.focus("p");
    m.toggle("p");
    m.set(items);
    const node = m.render();
    expect(node.type === "list" && node.sections?.[0]?.rows[0]?.collapsed).toBe(
      true,
    );
    m.toggle("p");
    m.focus("q");
    m.toggle("p");
    expect(m.focused).toBe("p");
    m.toggle("stop");
    expect(() => m.toggle("nope")).toThrow(/no row or section/);
  });

  it("refuses duplicate ids", () => {
    expect(() =>
      listModel({ id: "l" }).set([
        { id: "a", label: "a" },
        { id: "a", label: "b" },
      ]),
    ).toThrow(/duplicate/);
  });
});

describe("std/pages tree", () => {
  const files = [
    "src/main/a.ts",
    "src/main/b.ts",
    "src/util/deep/only/c.ts",
    "README.md",
    "src/x.ts",
  ].map((path) => ({ path }));

  it("folds single-child folders, folders first, sorted", () => {
    const m = treeModel({ id: "t" });
    m.set(files);
    const node = m.render();
    expect(rowIds(node)).toEqual(["src/", "README.md"]);
    const src = topRows(node)[0];
    expect(src?.label).toBe("src");
    expect(src?.children?.map((r) => [r.id, r.label])).toEqual([
      ["src/main/", "main"],
      ["src/util/deep/only/", "util/deep/only"],
      ["src/x.ts", "x.ts"],
    ]);
    const only = topRows(m.render())[0]?.children?.[1];
    expect(only?.children?.[0]).toMatchObject({
      id: "src/util/deep/only/c.ts",
      label: "c.ts",
    });
  });

  it("folds from the top: a lone folder chain is one row", () => {
    const m = treeModel({ id: "t" });
    m.set([{ path: "a/b/c.ts" }, { path: "a/b/d.ts" }]);
    expect(topRows(m.render())[0]).toMatchObject({
      id: "a/b/",
      label: "a/b",
    });
  });

  it("keeps collapse and focus; a hidden focus goes to the folder", () => {
    const m = treeModel({ id: "t" });
    m.set(files);
    m.focus("src/main/b.ts");
    m.set([...files, { path: "z.ts" }]);
    expect(m.focused).toBe("src/main/b.ts");
    m.toggle("src/main/");
    expect(m.focused).toBe("src/main/");
    m.collapseAll();
    expect(m.focused).toBe("src/");
    expect(topRows(m.render())[0]?.collapsed).toBe(true);
    m.expandAll();
    expect(topRows(m.render())[0]?.collapsed).toBe(false);
    expect(() => m.toggle("README.md")).toThrow(/no folder/);
  });

  it("shows paths flat, carries entry fields, and refuses bad paths", () => {
    const m = treeModel({ id: "t", mode: "paths" });
    m.set([
      { path: "b/z.ts", badge: 2, tone: "added" },
      { path: "a.ts", label: "A" },
    ]);
    const node = m.render();
    expect(
      node.type === "list" && node.rows?.map((r) => [r.id, r.label, r.badge]),
    ).toEqual([
      ["a.ts", "A", undefined],
      ["b/z.ts", "b/z.ts", 2],
    ]);
    m.mode = "tree";
    expect(topRows(m.render())[0].id).toBe("b/");
    expect(() => m.set([{ path: "a//b" }])).toThrow(/empty segment/);
    expect(() => m.set([{ path: "a" }, { path: "a/b" }])).toThrow(/file/);
    expect(() => m.set([{ path: "a/b" }, { path: "a" }])).toThrow(/folder/);
    expect(() => m.set([{ path: "a" }, { path: "a" }])).toThrow(/duplicate/);
  });
});

describe("std/pages table", () => {
  const columns = [
    { id: "name", label: "Name", sortable: true },
    { id: "n", label: "N", sortable: true, align: "end" as const },
    { id: "free", label: "Free" },
  ];
  const rows: TableRow[] = [
    { id: "1", cells: { name: "b", n: 10 } },
    { id: "2", cells: { name: "a", n: 9 } },
    { id: "3", cells: { name: "c" } },
    { id: "4", cells: { name: "a", n: 100 } },
  ];
  const ids = (m: ReturnType<typeof tableModel>) =>
    m.render().rows.map((r) => r.id);

  it("sorts by number and text, toggling, missing cells last, stable", () => {
    const m = tableModel({ id: "t", columns });
    m.set(rows);
    expect(ids(m)).toEqual(["1", "2", "3", "4"]);
    m.sortBy("n");
    expect(ids(m)).toEqual(["2", "1", "4", "3"]);
    m.sortBy("n");
    expect(m.sort).toEqual({ column: "n", direction: "descending" });
    expect(ids(m)).toEqual(["4", "1", "2", "3"]);
    m.sortBy("name");
    expect(ids(m)).toEqual(["2", "4", "1", "3"]);
    m.clearSort();
    expect(m.render().sort).toBeUndefined();
  });

  it("refuses an unsortable or unknown column and duplicate ids", () => {
    const m = tableModel({ id: "t", columns });
    expect(() => m.sortBy("free")).toThrow(/not sortable/);
    expect(() => m.setSort("zz", "ascending")).toThrow(/no column/);
    expect(() => m.set([rows[0]!, rows[0]!])).toThrow(/duplicate/);
  });
});

describe("std/pages form", () => {
  const make = () =>
    formModel({
      id: "f",
      change: "edit",
      fields: [
        { kind: "text", id: "name", label: "Name", value: "", required: true },
        { kind: "number", id: "n", label: "Count", value: 1, min: 1, max: 5 },
        {
          kind: "select",
          id: "s",
          label: "Sort",
          value: "a",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
          validate: (v) => (v === "b" ? "no b" : undefined),
        },
        { kind: "checkbox", id: "c", label: "C", value: false },
        { kind: "button", action: "go", label: "Go" },
      ],
    });

  it("validates, drawing errors only once touched or submitted", () => {
    const m = make();
    expect(m.valid).toBe(false);
    expect(m.errors()).toEqual({ name: "Name is required" });
    const plain = m.render().fields;
    expect(plain.some((f) => "error" in f)).toBe(false);
    expect(plain[0]).not.toHaveProperty("required");
    m.apply({ field: { id: "n", value: 9 } });
    m.apply({ field: { id: "s", value: "b" } });
    expect(m.errors()).toEqual({
      name: "Name is required",
      n: "Count must be at most 5",
      s: "no b",
    });
    const drawn = m.render().fields;
    expect(drawn.map((f) => ("error" in f ? f.error : undefined))).toEqual([
      undefined,
      "Count must be at most 5",
      "no b",
      undefined,
      undefined,
    ]);
    const sub = m.submit();
    expect(sub.ok).toBe(false);
    expect(m.render().fields[0]).toMatchObject({ error: "Name is required" });
  });

  it("tracks dirty state, reset, markClean and load", () => {
    const m = make();
    expect(m.dirty).toBe(false);
    m.set("name", "x");
    m.set("c", true);
    expect(m.dirtyFields()).toEqual(["name", "c"]);
    expect(m.submit()).toEqual({
      ok: true,
      values: { name: "x", n: 1, s: "a", c: true },
    });
    m.set("c", false);
    expect(m.dirtyFields()).toEqual(["name"]);
    m.markClean();
    expect(m.dirty).toBe(false);
    m.set("name", "y");
    m.reset();
    expect(m.value("name")).toBe("x");
    m.load({ name: "z" });
    expect(m.dirty).toBe(false);
    expect(m.value("name")).toBe("z");
  });

  it("refuses wrong types, unknown fields, non-options and buttons", () => {
    const m = make();
    expect(() => m.set("n", "3")).toThrow(/takes a number/);
    expect(() => m.set("s", "q")).toThrow(/not an option/);
    expect(() => m.set("zz", 1)).toThrow(/no field/);
    expect(() => m.set("go", true)).toThrow(/no field/);
    expect(() => m.apply({ row: "x" })).toThrow(/no field change/);
    expect(() =>
      formModel({
        id: "f",
        change: "c",
        fields: [
          { kind: "checkbox", id: "a", label: "A", value: false },
          { kind: "checkbox", id: "a", label: "A", value: false },
        ],
      }),
    ).toThrow(/duplicate/);
  });
});
