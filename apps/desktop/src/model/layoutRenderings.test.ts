import { aPageId, aPaneId } from "./ids.testKit.js";
import {
  aNewPane as t,
  paneIdsByTab,
  placeOnScreen,
  tabIn,
} from "./layout.testKit.js";
import { describe, expect, it } from "vitest";
import { takeRendering, drawnElsewhere } from "./layoutRenderings.js";
import { type NewPane, panesShowing } from "./layoutShape.js";
import {
  move,
  newTab,
  remove,
  show,
  selectTab,
  single,
  split,
} from "./layoutTree.js";

describe("a page's one live rendering", () => {
  const showing = (id: string, page: string): NewPane => ({
    id: aPaneId(id),
    pageId: aPageId(page),
  });
  const panesOf = (...args: Parameters<typeof panesShowing>) =>
    panesShowing(...args).map((one) => one.id);

  it("is at the pane given it last: a new pane of a page shown takes it; the others are placeholders saying where it is", () => {
    let layout = single(showing("a", "web1"));
    layout = split(layout, aPaneId("a"), "right", showing("b", "web1"), {
      focus: true,
    });
    layout = newTab(layout, showing("c", "web1"), true);
    expect([...drawnElsewhere(layout)]).toEqual([
      ["a", "c"],
      ["b", "c"],
    ]);
    // The newest pane closes.
    layout = remove(layout, aPaneId("c"))!;
    expect(drawnElsewhere(layout).get(aPaneId("b"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBe("b");
    // A placeholder taken back.
    layout = takeRendering(layout, aPaneId("a"));
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPaneId("b"))).toBe("a");
    expect(panesOf(layout, aPageId("web1"))).toEqual(["a", "b"]);
  });

  it("only the panes of the tab on screen compete for it: the tab that comes on screen draws it, whoever was given it last", () => {
    let layout = single(showing("a", "web1"));
    layout = newTab(layout, showing("b", "web1"), true);
    expect(drawnElsewhere(layout).get(aPaneId("b"))).toBeUndefined();
    // Back on the first tab.
    layout = selectTab(layout, tabIn(layout, 0));
    expect([...drawnElsewhere(layout)]).toEqual([["b", "a"]]);
    // Two panes of it in the tab on screen.
    layout = split(layout, aPaneId("a"), "right", showing("c", "web1"), {
      focus: true,
    });
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBe("c");
    layout = remove(layout, aPaneId("c"))!;
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBeUndefined();
  });

  it("a pane shown another page draws it", () => {
    let layout = split(
      single(showing("a", "web1")),
      aPaneId("a"),
      "right",
      showing("b", "web2"),
      {
        focus: false,
      },
    );
    layout = show(layout, aPaneId("a"), aPageId("web2"));
    expect(panesOf(layout, aPageId("web2"))).toEqual(["a", "b"]);
    expect(panesOf(layout, aPageId("web1"))).toEqual([]);
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBeUndefined();
    expect(drawnElsewhere(layout).get(aPaneId("b"))).toBe("a");
    expect(layout.tabs[0]!.focusedId).toBe("a");
  });

  it("a page shown in one pane is always live", () => {
    const layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
    });
    expect(drawnElsewhere(layout).size).toBe(0);
  });

  it("a node moves whole, its rendering with it", () => {
    let layout = split(
      single(showing("a", "web1")),
      aPaneId("a"),
      "right",
      t("b"),
      {
        focus: true,
      },
    );
    layout = split(layout, aPaneId("b"), "down", showing("c", "web1"), {
      focus: true,
    });
    expect(drawnElsewhere(layout).get(aPaneId("c"))).toBeUndefined();
    layout = move(layout, aPaneId("a"), { kind: "new-tab" });
    expect(paneIdsByTab(layout)).toEqual([["b", "c"], ["a"]]);
    expect(placeOnScreen(layout)).toBe(0);
    // The pane moved was the placeholder.
    expect(drawnElsewhere(layout).get(aPaneId("a"))).toBe("c");
  });
});
