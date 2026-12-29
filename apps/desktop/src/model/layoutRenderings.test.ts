import { aPageId, anAgentId, aBrowserTabId } from "./ids.testKit.js";
import type { PageId } from "./pageId.js";
import { describe, expect, it } from "vitest";
import { readLayout, layoutWritten } from "./layoutRead.js";
import { takeRendering, drawnElsewhere } from "./layoutRenderings.js";
import { panesIn, panesShowing } from "./layoutShape.js";
import {
  move,
  newTab,
  remove,
  showInView,
  selectTab,
  single,
  split,
} from "./layoutTree.js";
import { OWNED } from "./pageKinds.js";

/** A terminal page of this id. */
const t = (id: PageId) => ({ id, of: "terminal" as const });

describe("a page's one live rendering", () => {
  const page = (id: PageId, page: number) => ({
    id,
    of: "browser" as const,
    page: aBrowserTabId(page),
  });

  it("is at the pane given it last: a new pane of a page shown takes it; the others are placeholders saying where it is", () => {
    let layout = single(page(aPageId("a"), 1));
    layout = split(layout, aPageId("a"), "right", page(aPageId("b"), 1), {
      focus: true,
    });
    layout = newTab(layout, page(aPageId("c"), 1), true);
    expect([...drawnElsewhere(layout)]).toEqual([
      ["a", "c"],
      ["b", "c"],
    ]);
    // The newest pane closes: the rendering returns to the one before.
    layout = remove(layout, aPageId("c"))!;
    expect(drawnElsewhere(layout).get(aPageId("b"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBe("b");
    // A placeholder taken back is given it last.
    layout = takeRendering(layout, aPageId("a"));
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPageId("b"))).toBe("a");
    expect(panesShowing(layout, "browser", aBrowserTabId(1))).toEqual([
      "a",
      "b",
    ]);
  });

  it("only the panes of the tab on screen compete for it: the tab that comes on screen draws it, whoever was given it last", () => {
    let layout = single(page(aPageId("a"), 1));
    layout = newTab(layout, page(aPageId("b"), 1), true);
    expect(drawnElsewhere(layout).get(aPageId("b"))).toBeUndefined();
    // Back on the first tab: its pane draws it, with nothing taken back.
    layout = selectTab(layout, 0);
    expect([...drawnElsewhere(layout)]).toEqual([["b", "a"]]);
    // Two panes of it in the tab on screen: the one given it last, the
    // other dimmed; the last closing returns it to the one remaining.
    layout = split(layout, aPageId("a"), "right", page(aPageId("c"), 1), {
      focus: true,
    });
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBe("c");
    layout = remove(layout, aPageId("c"))!;
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBeUndefined();
  });

  it("a view shows another page of its kind and draws it; no other pane's page is ever replaced", () => {
    let layout = split(
      single(page(aPageId("a"), 1)),
      aPageId("a"),
      "right",
      page(aPageId("b"), 2),
      {
        focus: false,
      },
    );
    layout = showInView(layout, aPageId("a"), aBrowserTabId(2));
    expect(panesShowing(layout, "browser", aBrowserTabId(2))).toEqual([
      "a",
      "b",
    ]);
    expect(panesShowing(layout, "browser", aBrowserTabId(1))).toEqual([]);
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPageId("b"))).toBe("a");
    expect(layout.tabs[0]!.focused).toBe("a");
    expect(() =>
      showInView(single(t(aPageId("x"))), aPageId("x"), "y"),
    ).toThrow(/替えられません/u);
    // A shared page that is not a view keeps its page too.
    for (const of of ["page", "group", "board"] as const)
      expect(() =>
        showInView(
          single({ id: aPageId("s"), of, page: "one" }),
          aPageId("s"),
          "two",
        ),
      ).toThrow(/替えられません/u);
  });

  it("is one per kind's page: two kinds' pages of one name are two pages", () => {
    const layout = split(
      single(page(aPageId("a"), 7)),
      aPageId("a"),
      "right",
      { id: aPageId("b"), of: "page", page: "x" },
      { focus: true },
    );
    expect(drawnElsewhere(layout).size).toBe(0);
  });

  it("an owned page (a terminal, an Agent, an Editor window) is never shown twice", () => {
    const layout = single({
      id: aPageId("a"),
      of: "agent",
      page: anAgentId("ag1"),
    });
    expect(() =>
      split(
        layout,
        aPageId("a"),
        "right",
        { id: aPageId("b"), of: "agent", page: anAgentId("ag1") },
        {
          focus: true,
        },
      ),
    ).toThrow(/2 か所には表示しません/u);
    expect(() =>
      newTab(layout, { id: aPageId("a"), of: "terminal" }, true),
    ).toThrow(/すでにあります/u);
    // Nor read back shown twice from a state file.
    const twice = {
      tabs: [
        {
          root: { kind: "pane", id: "a", of: "agent", page: anAgentId("ag1") },
          focused: "a",
        },
        {
          root: { kind: "pane", id: "b", of: "agent", page: anAgentId("ag1") },
          focused: "b",
        },
      ],
      active: 0,
    };
    expect(readLayout(twice)).toBeUndefined();
    expect(OWNED).toEqual({
      terminal: true,
      agent: true,
      editor: true,
      browser: false,
      page: false,
      group: false,
      board: false,
    });
  });

  it("a terminal is its own page: always live", () => {
    const layout = split(
      single(t(aPageId("a"))),
      aPageId("a"),
      "right",
      t(aPageId("b")),
      {
        focus: true,
      },
    );
    expect(drawnElsewhere(layout).size).toBe(0);
  });

  it("is kept through the state file, and a node moves whole, its rendering with it", () => {
    let layout = split(
      single(page(aPageId("a"), 1)),
      aPageId("a"),
      "right",
      t(aPageId("b")),
      {
        focus: true,
      },
    );
    layout = split(layout, aPageId("b"), "down", page(aPageId("c"), 1), {
      focus: true,
    });
    expect(drawnElsewhere(layout).get(aPageId("c"))).toBeUndefined();
    layout = move(layout, aPageId("a"), "new-tab");
    expect(
      readLayout(JSON.parse(JSON.stringify(layoutWritten(layout)))),
    ).toEqual(layout);
    expect(panesIn(layout)).toEqual([
      { id: "b", tab: 0 },
      { id: "c", tab: 0 },
      { id: "a", tab: 1 },
    ]);
    // Moving the placeholder did not give it the rendering.
    expect(drawnElsewhere(layout).get(aPageId("a"))).toBe("c");
  });
});
