import { describe, expect, it } from "vitest";
import type {
  ListNode,
  ListRow,
  PageNode,
} from "../../../../../../packages/extension-api/devhub";
import { sortedRows } from "./tableModel";
import {
  activateRow,
  clickRow,
  clickStrip,
  clickTableHeading,
  tellWritten,
  typeIntoField,
  clickFormField,
  endFilter,
  initialPage,
  helpQuestion,
  pageKey,
  refusedActions,
  renderPage,
  revealRow,
  setFilter,
  visibleRows,
  type ExtensionPageState,
  type PageStep,
} from "./model";

const row = (id: string, more: Partial<ListRow> = {}): ListRow => ({
  id,
  label: id,
  ...more,
});

const files = (rows: readonly ListRow[], more: Partial<ListNode> = {}) =>
  ({ type: "list", id: "files", rows, ...more }) as const;

function keys(state: ExtensionPageState, typed: readonly string[]): PageStep {
  let last: PageStep = { state, effects: [] };
  const effects = [];
  for (const key of typed) {
    last = pageKey(last.state, key);
    effects.push(...last.effects);
  }
  return { ...last, effects };
}

const focus = (state: ExtensionPageState, list = "files") =>
  state.lists.get(list)?.focus;

const tree = [
  row("a"),
  row("dir", { children: [row("dir/x"), row("dir/y")] }),
  row("b"),
  row("c"),
];

function page(regions: readonly PageNode[] = [files(tree)]) {
  return renderPage(initialPage(), regions);
}

describe("the page's keys", () => {
  it("moves the focused row with j k gg G and counts", () => {
    const s = page();
    expect(focus(s)).toBe("a");
    expect(focus(keys(s, ["j", "j"]).state)).toBe("dir/x");
    expect(focus(keys(s, ["3", "j"]).state)).toBe("dir/y");
    expect(focus(keys(s, ["G"]).state)).toBe("c");
    expect(focus(keys(s, ["G", "g", "g"]).state)).toBe("a");
    expect(focus(keys(s, ["2", "G"]).state)).toBe("dir");
    expect(keys(s, ["k"]).beep).toBe(true);
  });

  it("moves half a page with <C-d> and <C-u>", () => {
    const many = page([
      files(Array.from({ length: 30 }, (_, i) => row(`r${String(i)}`))),
    ]);
    const down = keys(many, ["<C-d>"]).state;
    expect(focus(down)).toBe("r10");
    expect(focus(keys(down, ["<C-u>"]).state)).toBe("r0");
  });

  it("opens and closes rows with l h za and <CR>", () => {
    const s = page();
    const onDir = keys(s, ["j"]).state;
    const closed = keys(onDir, ["h"]).state;
    expect(visibleRows(files(tree), closed.lists.get("files")!)).toHaveLength(
      4,
    );
    expect(focus(keys(closed, ["l"]).state)).toBe("dir");
    expect(focus(keys(onDir, ["l"]).state)).toBe("dir/x");
    expect(focus(keys(onDir, ["l", "h"]).state)).toBe("dir");
    const toggled = keys(onDir, ["z", "a"]).state;
    expect(
      visibleRows(files(tree), toggled.lists.get("files")!).map(
        (one) => one.row.id,
      ),
    ).toEqual(["a", "dir", "b", "c"]);
    expect(
      visibleRows(
        files(tree),
        keys(toggled, ["<CR>"]).state.lists.get("files")!,
      ),
    ).toHaveLength(6);
  });

  it("activates a row and takes a row's and the list's actions by their keys", () => {
    const s = page([
      files(
        [
          row("a", {
            actions: [{ name: "stage", label: "Stage", key: "s" }],
          }),
        ],
        { actions: [{ name: "next", label: "Next change", key: "]c" }] },
      ),
    ]);
    expect(keys(s, ["<CR>"]).effects).toEqual([
      { type: "action", name: "activate", item: { node: "files", row: "a" } },
    ]);
    expect(keys(s, ["s"]).effects).toEqual([
      { type: "action", name: "stage", item: { node: "files", row: "a" } },
    ]);
    expect(keys(s, ["]", "c"]).effects).toEqual([
      { type: "action", name: "next", item: { node: "files", row: "a" } },
    ]);
  });

  it("reads an action's key in the Editor's notation (<Space> is the space typed), and refuses one that is no key", () => {
    const s = page([
      files([row("a")], {
        actions: [
          { name: "viewed", label: "Viewed", key: "<Space>" },
          { name: "typo", label: "Typo", key: "<Ecs>" },
        ],
      }),
    ]);
    expect(keys(s, [" "]).effects).toEqual([
      { type: "action", name: "viewed", item: { node: "files", row: "a" } },
    ]);
    expect(refusedActions(s)).toEqual(["typo（<Ecs>）"]);
    // A toolbar's button is pressed by the space typed too.
    const bar = page([
      {
        type: "toolbar",
        id: "bar",
        items: [{ kind: "button", action: "go", label: "Go" }],
      },
    ]);
    expect(keys(bar, [" "]).effects).toEqual([
      { type: "action", name: "go", item: { node: "bar" } },
    ]);
  });

  it("gives CTRL-W, : and q to the page: the panes' keys are DevHub's chords", () => {
    const actions = [
      { name: "quit", label: "Quit", key: "q" },
      { name: "split", label: "Split", key: "<C-w>" },
      { name: "colon", label: "Colon", key: ":" },
      { name: "leave", label: "Leave", key: "<Esc>" },
    ];
    const s = page([files([row("a")], { actions })]);
    for (const [key, name] of [
      ["q", "quit"],
      ["<C-w>", "split"],
      [":", "colon"],
    ] as const)
      expect(keys(s, [key]).effects).toEqual([
        { type: "action", name, item: { node: "files", row: "a" } },
      ]);
    // `<Esc>` alone is refused: it leaves a field and a filter.
    expect(keys(s, ["<Esc>"]).effects).toEqual([]);
    expect(refusedActions(s)).toEqual(["leave（<Esc>）"]);
    const plain = page();
    expect(keys(plain, ["q"]).beep).toBe(true);
    expect(keys(plain, [":"]).effects).toEqual([]);
    expect(keys(plain, ["<C-w>"]).effects).toEqual([]);
  });

  it("filters with /, keeping the rows a match is under", () => {
    const s = keys(page(), ["/"]);
    expect(s.effects).toEqual([{ type: "filter" }]);
    const filtered = setFilter(s.state, "y");
    expect(
      visibleRows(files(tree), filtered.lists.get("files")!).map(
        (one) => one.row.id,
      ),
    ).toEqual(["dir", "dir/y"]);
    expect(focus(filtered)).toBe("dir");
    expect(endFilter(filtered, false).lists.get("files")!.filter).toBe("");
    expect(endFilter(filtered, true).lists.get("files")!.filter).toBe("y");
  });

  it("goes between the regions with <Tab> and <S-Tab>", () => {
    const s = page([
      { type: "text", text: "Title" },
      files(tree),
      { type: "list", id: "other", rows: [row("o")] },
    ]);
    expect(s.region).toBe("files");
    expect(keys(s, ["<Tab>"]).state.region).toBe("other");
    expect(keys(s, ["<Tab>", "<Tab>"]).state.region).toBe("files");
    expect(keys(s, ["<S-Tab>"]).state.region).toBe("other");
    // A region that is gone leaves the keys to the one in its place.
    const later = keys(s, ["<Tab>"]).state;
    const bar = (id: string): PageNode => ({
      type: "toolbar",
      id,
      items: [{ kind: "button", action: "again", label: "Again" }],
    });
    expect(renderPage(later, [files([row("a")]), bar("failed")]).region).toBe(
      "failed",
    );
    expect(renderPage(later, [files([row("a")])]).region).toBe("files");
  });
});

describe("the tree diff", () => {
  it("keeps the focus and what the person opened across a new tree", () => {
    const s = keys(page(), ["j", "h", "j"]).state;
    expect(focus(s)).toBe("b");
    const next = renderPage(s, [files([row("new"), ...tree])]);
    expect(focus(next)).toBe("b");
    expect(
      visibleRows(files(tree), next.lists.get("files")!).map(
        (one) => one.row.id,
      ),
    ).toEqual(["a", "dir", "b", "c"]);
  });

  it("gives a gone row's focus to the row now at its place", () => {
    const s = keys(page(), ["G", "k"]).state;
    expect(focus(s)).toBe("b");
    const next = renderPage(s, [
      files([row("a"), row("dir", { children: tree[1]!.children }), row("c")]),
    ]);
    expect(focus(next)).toBe("c");
  });

  it("lets the part move the focus and change a row's collapse", () => {
    const s = keys(page(), ["j", "h"]).state;
    const moved = renderPage(s, [files(tree, { focus: "c" })]);
    expect(focus(moved)).toBe("c");
    // The same focus again is not a move: the person's j stands.
    const walked = keys(moved, ["k"]).state;
    expect(focus(renderPage(walked, [files(tree, { focus: "c" })]))).toBe("b");
    const collapsedByPart = [
      row("a"),
      row("dir", { collapsed: true, children: tree[1]!.children }),
      row("b"),
      row("c"),
    ];
    const reopened = renderPage(renderPage(s, [files(collapsedByPart)]), [
      files(tree),
    ]);
    expect(visibleRows(files(tree), reopened.lists.get("files")!)).toHaveLength(
      6,
    );
  });

  it("reveals a row, opening what it is under, and focuses a clicked one", () => {
    const s = keys(page(), ["j", "h"]).state;
    const revealed = revealRow(s, "files", "dir/y");
    expect(focus(revealed)).toBe("dir/y");
    expect(focus(clickRow(s, "files", "c").state)).toBe("c");
  });
});

describe("sections, menus, toolbars and g?", () => {
  const sections = (more: Partial<ListNode> = {}): ListNode => ({
    type: "list",
    id: "files",
    sections: [
      { id: "s1", title: "Staged", badge: 2, rows: [row("a"), row("b")] },
      { id: "s2", title: "Changes", rows: [row("c")] },
    ],
    ...more,
  });
  const ids = (s: ExtensionPageState) =>
    visibleRows(sections(), s.lists.get("files")!).map(
      (one) => `${one.heading ? "#" : ""}${one.row.id}@${String(one.depth)}`,
    );

  it("draws a section's heading over its rows, which keep the heading's depth", () => {
    const s = page([sections()]);
    expect(ids(s)).toEqual(["#§s1@0", "a@0", "b@0", "#§s2@0", "c@0"]);
  });

  it("closes a section with <CR> and goes up to it with h", () => {
    let s = keys(page([sections()]), ["<CR>"]).state;
    expect(ids(s)).toEqual(["#§s1@0", "#§s2@0", "c@0"]);
    s = keys(s, ["<CR>", "j", "j", "h"]).state;
    expect(focus(s)).toBe("§s1");
    // A heading is never the `activate` action.
    expect(
      keys(
        page([sections({ sections: [{ id: "e", title: "E", rows: [] }] })]),
        ["<CR>"],
      ).beep,
    ).toBe(true);
  });

  it("hides a section none of whose rows match the filter", () => {
    const s = setFilter(keys(page([sections()]), ["/"]).state, "c");
    expect(ids(s)).toEqual(["#§s2@0", "c@0"]);
  });

  it("keeps a closed section closed across a new tree", () => {
    const s = keys(page([sections()]), ["<CR>"]).state;
    expect(ids(renderPage(s, [sections()]))).toEqual([
      "#§s1@0",
      "#§s2@0",
      "c@0",
    ]);
  });

  it("asks a row's menu with m and <S-F10>, a disabled entry unavailable", () => {
    const menu = [
      { action: "stage", label: "Stage" },
      { action: "drop", label: "Drop", disabled: "Nothing to drop" },
    ];
    const s = page([files([row("a", { menu })])]);
    for (const key of ["m", "<S-F10>"]) {
      const asked = keys(s, [key]).effects[0];
      expect(asked).toEqual({
        type: "ask",
        question: {
          question: "a",
          choices: [
            {
              label: "Stage",
              effect: {
                type: "action",
                name: "stage",
                item: { node: "files", row: "a" },
              },
            },
            { label: "Drop", unavailable: "Nothing to drop" },
          ],
        },
      });
    }
    expect(keys(page(), ["m"]).beep).toBe(true);
  });

  const toolbar: PageNode = {
    type: "toolbar",
    id: "bar",
    items: [
      { kind: "text", text: "3 files" },
      { kind: "button", action: "refresh", label: "Refresh", key: "R" },
      { kind: "button", action: "push", label: "Push", disabled: "No remote" },
      {
        kind: "select",
        id: "scope",
        label: "Scope",
        value: "all",
        key: "gs",
        options: [
          { value: "all", label: "All" },
          { value: "mine", label: "Mine" },
        ],
      },
    ],
  };

  it("binds a toolbar's keys wherever the page has the keys", () => {
    const s = page([toolbar, files(tree)]);
    expect(s.region).toBe("bar");
    expect(keys(page([files(tree), toolbar]), ["R"]).effects).toEqual([
      { type: "action", name: "refresh", item: { node: "bar" } },
    ]);
    const choose = keys(page([files(tree), toolbar]), ["g", "s"]).effects[0];
    expect(choose).toMatchObject({
      type: "ask",
      question: {
        question: "Scope",
        choices: [
          { label: "All", detail: "現在の値" },
          {
            label: "Mine",
            effect: {
              type: "action",
              name: "scope",
              item: { node: "bar", field: { id: "scope", value: "mine" } },
            },
          },
        ],
      },
    });
  });

  it("moves between a toolbar's buttons with h and l and presses with <CR>", () => {
    const s = page([toolbar]);
    expect(keys(s, ["<CR>"]).effects).toEqual([
      { type: "action", name: "refresh", item: { node: "bar" } },
    ]);
    const second = keys(s, ["l"]).state;
    // A disabled button does nothing.
    expect(keys(second, ["<CR>"]).beep).toBe(true);
    expect(keys(s, ["h"]).beep).toBe(true);
    expect(clickStrip(s, "bar", 0).effects).toHaveLength(1);
  });

  it("lists the keys with g?: the part's, then DevHub's", () => {
    const s = page([
      files([row("a", { actions: [{ name: "x", label: "Stage", key: "x" }] })]),
    ]);
    const asked = keys(s, ["g", "?"]).effects[0];
    expect(asked?.type).toBe("ask");
    if (asked?.type !== "ask") return;
    expect(asked.question.choices[0]).toMatchObject({
      label: "Stage",
      detail: "x",
    });
    expect(asked.question.choices.map((c) => c.label)).toContain("絞り込み");
    expect(asked.question.choices.map((c) => c.label)).not.toContain(
      "エディタのキー",
    );
  });

  it("gives a toolbar the keys an Editor kept, and refuses <Esc>", () => {
    const s = page([
      {
        type: "toolbar",
        items: [
          { kind: "button", action: "a", label: "A", key: ":" },
          { kind: "button", action: "b", label: "B", key: "<Esc>" },
        ],
      },
    ]);
    expect(refusedActions(s)).toEqual(["b（<Esc>）"]);
    expect(keys(s, [":"]).effects).toEqual([
      { type: "action", name: "a", item: { node: undefined } },
    ]);
  });

  it("an empty region's buttons take keys too", () => {
    const s = page([
      {
        type: "empty",
        message: "Nothing",
        buttons: [{ action: "init", label: "Init", key: "I" }],
      },
    ]);
    expect(keys(s, ["I"]).effects).toEqual([
      { type: "action", name: "init", item: {} },
    ]);
  });

  it("a wait's buttons are none, whatever it was given", () => {
    const s = page([
      {
        type: "empty",
        state: "waiting",
        message: "Reading",
        buttons: [{ action: "init", label: "Init", key: "I" }],
      },
    ]);
    expect(keys(s, ["I"]).effects).toEqual([]);
  });
});

describe("forms, tables and splits", () => {
  const leave = (state: ExtensionPageState) => tellWritten(state, true);
  const form = (
    more: Partial<Extract<PageNode, { type: "form" }>> = {},
  ): PageNode => ({
    type: "form",
    id: "opts",
    change: "set",
    fields: [
      { kind: "text", id: "name", label: "Name", value: "x" },
      { kind: "number", id: "n", label: "N", value: 3, min: 1, max: 5 },
      { kind: "checkbox", id: "on", label: "On", value: false },
      {
        kind: "select",
        id: "mode",
        label: "Mode",
        value: "a",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      },
      { kind: "button", action: "run", label: "Run", key: "<C-r>" },
    ],
    ...more,
  });
  const change = (id: string, value: string | number | boolean) => ({
    type: "action",
    name: "set",
    item: { node: "opts", field: { id, value } },
  });

  it("enters a text field with i, types, and reports the change on <Esc>", () => {
    let s = page([form()]);
    const entered = keys(s, ["i"]);
    expect(entered.effects).toEqual([{ type: "field" }]);
    s = typeIntoField(entered.state, "xyz");
    const left = leave(s);
    expect(left.effects).toEqual([change("name", "xyz")]);
    expect(left.state.forms.get("opts")!.draft).toBeUndefined();
    // The part's word replaces the person's until then drawn value.
    expect(left.state.forms.get("opts")!.shown.get("name")).toBe("xyz");
    expect(renderPage(left.state, [form()]).forms.get("opts")!.shown.size).toBe(
      0,
    );
    // No change, no action.
    const same = leave(keys(page([form()]), ["i"]).state);
    expect(same.effects).toEqual([]);
  });

  it("brings a number inside its limits and drops one that is not a number", () => {
    const base = keys(page([form()]), ["j", "i"]).state;
    expect(leave(typeIntoField(base, "9")).effects).toEqual([change("n", 5)]);
    const bad = leave(typeIntoField(base, "abc"));
    expect(bad.beep).toBe(true);
    expect(bad.effects).toEqual([]);
    expect(bad.state.forms.get("opts")!.draft).toBeUndefined();
  });

  it("toggles a checkbox, asks a select's options, presses a button", () => {
    const s = page([form()]);
    expect(keys(s, ["j", "j", "<CR>"]).effects).toEqual([change("on", true)]);
    const asked = keys(s, ["G", "k", "<CR>"]).effects[0];
    expect(asked).toMatchObject({
      type: "ask",
      question: { question: "Mode", choices: [{ detail: "現在の値" }, {}] },
    });
    expect(keys(s, ["G", "<CR>"]).effects).toEqual([
      { type: "action", name: "run", item: { node: "opts" } },
    ]);
    // The button's key is the page's.
    expect(keys(s, ["<C-r>"]).effects).toHaveLength(1);
    expect(clickFormField(s, "opts", 2).effects).toEqual([change("on", true)]);
  });

  const table = (
    more: Partial<Extract<PageNode, { type: "table" }>> = {},
  ): PageNode => ({
    type: "table",
    id: "runs",
    columns: [
      { id: "seed", label: "Seed", sortable: true, align: "end" },
      { id: "score", label: "Score", sortable: true },
      { id: "note", label: "Note" },
    ],
    rows: [
      { id: "r1", cells: { seed: 10, score: 5, note: "a" } },
      {
        id: "r2",
        cells: { seed: 2, score: 9, note: "b" },
        actions: [{ name: "open", label: "Open", key: "x" }],
      },
      { id: "r3", cells: { seed: 33, score: 1, note: "c" } },
    ],
    ...more,
  });
  const order = (s: ExtensionPageState) => {
    const [runs] = s.regions;
    if (runs?.type !== "table") throw new Error("the page has no table");
    return sortedRows(runs, s.tables.get("runs")!).map((r) => r.id);
  };

  it("moves a table's rows and sorts by the column with s", () => {
    let s = page([table()]);
    expect(s.tables.get("runs")!.focus).toBe("r1");
    expect(keys(s, ["j", "j"]).state.tables.get("runs")!.focus).toBe("r3");
    expect(keys(s, ["x"]).effects).toEqual([]);
    expect(keys(s, ["j", "x"]).effects).toEqual([
      { type: "action", name: "open", item: { node: "runs", row: "r2" } },
    ]);
    expect(keys(s, ["<CR>"]).effects).toEqual([
      { type: "action", name: "activate", item: { node: "runs", row: "r1" } },
    ]);
    s = keys(s, ["s"]).state;
    expect(order(s)).toEqual(["r2", "r1", "r3"]);
    s = keys(s, ["s"]).state;
    expect(order(s)).toEqual(["r3", "r1", "r2"]);
    s = keys(s, ["s"]).state;
    expect(order(s)).toEqual(["r1", "r2", "r3"]);
    // Not sortable: the bell.
    expect(keys(s, ["l", "l", "s"]).beep).toBe(true);
    expect(order(keys(s, ["l", "s"]).state)).toEqual(["r3", "r1", "r2"]);
    expect(order(clickTableHeading(s, "runs", 1).state)).toEqual([
      "r3",
      "r1",
      "r2",
    ]);
  });

  it("keeps the person's sort across a new tree until the part changes its own", () => {
    let s = keys(page([table()]), ["s"]).state;
    s = renderPage(s, [table()]);
    expect(order(s)).toEqual(["r2", "r1", "r3"]);
    s = renderPage(s, [
      table({ sort: { column: "score", direction: "descending" } }),
    ]);
    expect(order(s)).toEqual(["r2", "r1", "r3"]);
    expect(s.tables.get("runs")!.sort?.column).toBe("score");
    expect(
      order(
        page([table({ sort: { column: "seed", direction: "descending" } })]),
      ),
    ).toEqual(["r3", "r1", "r2"]);
  });

  it("goes between a split's panes with <Tab>, and leaves the display nodes out", () => {
    const split: PageNode = {
      type: "split",
      direction: "horizontal",
      panes: [
        { type: "text", text: "plain" },
        { type: "split", direction: "vertical", panes: [files(tree), table()] },
      ],
    };
    const s = page([split]);
    expect(s.region).toBe("#0/#1/files");
    expect(keys(s, ["<Tab>"]).state.region).toBe("#0/#1/runs");
    expect(focus(s, "#0/#1/files")).toBe("a");
  });
});

describe("a code or diff view's keys", () => {
  const diff: PageNode = {
    type: "diffView",
    id: "file",
    layout: "inline",
    old: { text: "a\n" },
    new: { text: "b\n" },
    composer: {
      id: "c",
      line: 1,
      side: "new",
      value: "",
      change: "draft",
      submit: { name: "send", label: "Send" },
      cancel: { name: "drop", label: "Cancel" },
    },
  };
  const code: PageNode = {
    type: "codeView",
    id: "code",
    source: { text: "x" },
  };

  it("takes the keys by <Tab>; every other key goes to its engine, its copy too", () => {
    const s = page([files(tree), diff, code]);
    const inDiff = keys(s, ["<Tab>"]);
    expect(inDiff.state.region).toBe("file");
    // The Editor's copy is the engine's (`ViewPort.copy`), on its keys.
    expect(pageKey(inDiff.state, "<D-c>").effects).toEqual([
      { type: "view", region: "file", key: "<D-c>" },
    ]);
    expect(pageKey(inDiff.state, "i").effects).toEqual([
      { type: "view", region: "file", key: "i" },
    ]);
    // Counts and `g` are the engine's, not the page's.
    const counted = pageKey(inDiff.state, "2");
    expect(counted.state.count).toBe("");
    expect(counted.effects).toEqual([
      { type: "view", region: "file", key: "2" },
    ]);
    expect(pageKey(inDiff.state, "g").effects).toEqual([
      { type: "view", region: "file", key: "g" },
    ]);
    const inCode = keys(inDiff.state, ["<Tab>"]).state;
    expect(inCode.region).toBe("code");
    expect(pageKey(inCode, "j").effects).toEqual([
      { type: "view", region: "code", key: "j" },
    ]);
    expect(keys(inCode, ["<S-Tab>"]).state.region).toBe("file");
  });

  it("gives <Tab> to a side by side diff (its other side); <S-Tab> leaves it", () => {
    const twoSided: PageNode = { ...diff, layout: "sideBySide" };
    const inDiff = keys(page([files(tree), twoSided, code]), ["<Tab>"]).state;
    expect(inDiff.region).toBe("file");
    const step = pageKey(inDiff, "<Tab>");
    expect(step.state.region).toBe("file");
    expect(step.effects).toEqual([
      { type: "view", region: "file", key: "<Tab>" },
    ]);
    expect(keys(inDiff, ["<S-Tab>"]).state.region).toBe("files");
  });

  it("lists a view's own keys on g?, then the page's around it", () => {
    const s = keys(page([files(tree), diff]), ["<Tab>"]).state;
    const question = helpQuestion(s, [{ label: "Comment", detail: "c" }]);
    expect(question.choices.map((c) => c.detail)).toEqual([
      "c",
      "<Tab> <S-Tab>",
    ]);
  });
});

describe("the help of a region", () => {
  it("names every key the region answers, the ones without a letter too", () => {
    const bar: PageNode = {
      type: "toolbar",
      id: "bar",
      items: [{ kind: "button", action: "a", label: "A" }],
    };
    const details = (node: PageNode) =>
      helpQuestion(page([node])).choices.map((c) => c.detail);
    expect(details(bar)).toEqual([
      "h <Left> l <Right>",
      "<CR> <Space> o",
      "<Tab> <S-Tab>",
    ]);
    expect(keys(page([bar]), [" "]).effects).toHaveLength(1);
    expect(details(files(tree))).toContain("<Esc>");
    expect(details(files(tree))[0]).toBe("j <Down> k <Up> gg G <C-d> <C-u>");
  });

  it("a row is activated by a double click, one with rows under it only by its clicks", () => {
    expect(activateRow(page(), "files", "a").effects).toEqual([
      { type: "action", name: "activate", item: { node: "files", row: "a" } },
    ]);
    expect(activateRow(page(), "files", "dir").effects).toEqual([]);
  });
});

describe("a web frame's region", () => {
  const frame: PageNode = {
    type: "frame",
    id: "vis",
    source: { served: "f1", path: "index.html" },
  };

  it("is entered from inside the page by <CR>, not by <Tab> reaching it", () => {
    const s = keys(page([files(tree), frame]), ["<Tab>"]).state;
    expect(s.region).toBe("vis");
    expect(pageKey(s, "<CR>").effects).toEqual([
      { type: "frame", region: "vis" },
    ]);
    expect(pageKey(s, "j").beep).toBe(true);
    expect(keys(s, ["<Tab>"]).state.region).toBe("files");
  });
});
