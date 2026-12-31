// @vitest-environment jsdom

/** A pane in the air: what is said beside the pointer is what is done. */

import {
  aPaneId,
  aSplitId,
  aTabId,
  aWorkspaceId,
  anAgentId,
} from "../../model/ids.testKit";
import { laidWith, pageOfPane } from "../../model/layout.testKit";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayoutTab, WorkspaceLayout } from "../../model/layoutShape";
import type { PageFaces } from "../../model/tabNames";
import {
  declarePageDrop,
  resetPageDrops,
  type PageDrop,
  type PageOver,
} from "../pageDrops/registry";
import { usePaneDrag } from "./usePaneDrag";
import { pointerDoes, pressAt } from "../pointer.testKit.js";

afterEach(() => {
  cleanup();
  resetPageDrops();
});

const agent = (id: string) =>
  ({
    kind: "pane",
    id: aPaneId(id),
    pageId: pageOfPane(id),
    coveredIds: [],
  }) as const;
const showsAgent = (id: string) =>
  ({ kind: "agent", agentId: anAgentId(`agent-${id}`) }) as const;
const pagesOf = (layout: WorkspaceLayout) =>
  laidWith(layout, {
    [pageOfPane("a")]: showsAgent("a"),
    [pageOfPane("b")]: showsAgent("b"),
  });
const FACES: PageFaces = {
  [pageOfPane("a")]: { label: "writer", glyph: "agent" },
  [pageOfPane("b")]: { label: "reviewer", glyph: "agent" },
};
/** Two Agents side by side, 300 by 300 each. */
const TAB: LayoutTab = {
  id: aTabId("t"),
  root: {
    kind: "split",
    id: aSplitId("s"),
    axis: "row",
    children: [
      { node: agent("a"), weight: 1 },
      { node: agent("b"), weight: 1 },
    ],
  },
  focusedId: aPaneId("a"),
};
const LAYOUT: WorkspaceLayout = { tabs: [TAB], activeId: TAB.id };
const BOXES = new Map([
  [aPaneId("a"), { x: 0, y: 0, width: 300, height: 300 }],
  [aPaneId("b"), { x: 308, y: 0, width: 300, height: 300 }],
]);
const MIDDLE_OF_B = { clientX: 458, clientY: 150 };

function dragged(onB?: PageDrop["page"]) {
  const acted: (readonly string[])[] = [];
  function Tree() {
    const { drag, startPane } = usePaneDrag({
      workspaceId: aWorkspaceId("w1"),
      layout: LAYOUT,
      boxes: BOXES,
      tree: pagesOf(LAYOUT),
      faces: FACES,
      root: () => document.body,
      act: (words) => acted.push(words),
    });
    return (
      <>
        <span
          data-testid="grip"
          onPointerDown={(event) => {
            startPane(aPaneId("a"), event);
          }}
        />
        <div
          className="pane-page"
          data-pane="b"
          data-drop-page="page:w1:agent:b"
        />
        <output>{[...(drag?.paneIds ?? [])].join()}</output>
      </>
    );
  }
  if (onB !== undefined) declarePageDrop("page:w1:agent:b", { page: onB });
  const { getByTestId, container } = render(<Tree />);
  pressAt(getByTestId("grip"), 280, 20);
  const at = (type: string, more: PointerEventInit) => {
    pointerDoes(window, [type, more]);
  };
  const key = (type: string, init: KeyboardEventInit) => {
    act(() => {
      window.dispatchEvent(new KeyboardEvent(type, init));
    });
  };
  return {
    acted,
    at,
    key,
    said: () => document.querySelector(".drag-words")?.textContent,
    inTheAir: () => container.querySelector("output")?.textContent,
  };
}

function taking() {
  const take = vi.fn((_drop: PageOver) => Promise.resolve());
  return {
    take,
    page: {
      over: () =>
        ({ kind: "lands", effect: "move", says: "グループにする" }) as const,
      take,
    },
  };
}

describe("a pane dragged by its grip", () => {
  it("goes beside, or in place of, the pane under it, as it says", () => {
    const { acted, at, said } = dragged();
    at("pointermove", { clientX: 330, clientY: 150 });
    expect(said()).toBe("writer左に並べる");
    at("pointermove", MIDDLE_OF_B);
    expect(said()).toBe("writer入れ替える");
    at("pointerup", MIDDLE_OF_B);
    expect(acted).toEqual([["swap", "a", "--with", "b"]]);
    expect(said()).toBeUndefined();
  });

  it("is the layout's, and names what Shift does where the page takes it", () => {
    const { page, take } = taking();
    const { acted, at, said } = dragged(page);
    at("pointermove", MIDDLE_OF_B);
    expect(said()).toBe("writer入れ替えるShift を押している間: グループにする");
    at("pointerup", MIDDLE_OF_B);
    expect(acted).toEqual([["swap", "a", "--with", "b"]]);
    expect(take).not.toHaveBeenCalled();
  });

  it("is the page's anywhere on it under Shift, pressed with the pointer at rest", () => {
    const { page, take } = taking();
    const { acted, at, key, said } = dragged(page);
    const side = { clientX: 330, clientY: 150 };
    at("pointermove", side);
    expect(said()).toContain("左に並べる");
    key("keydown", { key: "Shift", shiftKey: true });
    expect(said()).toBe("writerグループにする");
    key("keyup", { key: "Shift", shiftKey: false });
    expect(said()).toContain("左に並べる");
    key("keydown", { key: "Shift", shiftKey: true });
    at("pointerup", { ...side, shiftKey: true });
    expect(take.mock.calls[0]?.[0].dragged).toEqual({
      by: "pane",
      workspaceId: "w1",
      pageId: pageOfPane("a"),
      content: showsAgent("a"),
    });
    expect(acted).toEqual([]);
  });

  it("is the layout's under Shift too where the page takes nothing", () => {
    const { acted, at } = dragged();
    at("pointermove", { ...MIDDLE_OF_B, shiftKey: true });
    at("pointerup", { ...MIDDLE_OF_B, shiftKey: true });
    expect(acted).toEqual([["swap", "a", "--with", "b"]]);
  });

  it("does nothing where it is refused, and says why", () => {
    const take = vi.fn(() => Promise.resolve());
    const { acted, at, said } = dragged({
      over: () => ({
        kind: "refused",
        refused: "グループにできません",
        reason: "もういます。",
      }),
      take,
    });
    at("pointermove", { ...MIDDLE_OF_B, shiftKey: true });
    expect(said()).toContain("グループにできませんもういます。");
    at("pointerup", { ...MIDDLE_OF_B, shiftKey: true });
    expect(take).not.toHaveBeenCalled();
    expect(acted).toEqual([]);
  });

  it("is given up by Escape", () => {
    const { page, take } = taking();
    const { acted, at, key, said, inTheAir } = dragged(page);
    at("pointermove", MIDDLE_OF_B);
    expect(inTheAir()).toBe("a");
    key("keydown", { key: "Escape", cancelable: true });
    expect(said()).toBeUndefined();
    expect(inTheAir()).toBe("");
    at("pointerup", MIDDLE_OF_B);
    expect(take).not.toHaveBeenCalled();
    expect(acted).toEqual([]);
  });

  it("goes on when the window loses the focus with the button held", () => {
    const { acted, at, said, inTheAir } = dragged();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    at("pointermove", MIDDLE_OF_B);
    expect(inTheAir()).toBe("a");
    expect(document.body).toHaveClass("is-moving-pane");
    expect(said()).toBe("writer入れ替える");
    at("pointerup", MIDDLE_OF_B);
    expect(acted).toEqual([["swap", "a", "--with", "b"]]);
    expect(document.body).not.toHaveClass("is-moving-pane");
  });

  it("does nothing where its release was never heard: the next move holds no button", () => {
    const { acted, at, said, inTheAir } = dragged();
    at("pointermove", MIDDLE_OF_B);
    at("pointermove", { ...MIDDLE_OF_B, buttons: 0 });
    expect(said()).toBeUndefined();
    expect(inTheAir()).toBe("");
    at("pointerup", MIDDLE_OF_B);
    expect(acted).toEqual([]);
  });

  it("is no drag before it has moved: a press on the grip, on the card's edge, moves nothing", () => {
    const { acted, at, said } = dragged();
    at("pointermove", { clientX: 281, clientY: 20 });
    expect(said()).toBeUndefined();
    at("pointerup", { clientX: 281, clientY: 20 });
    expect(acted).toEqual([]);
  });
});

describe("the tab on screen dragged out of the strip", () => {
  const alone = (id: string): LayoutTab => ({
    id: aTabId(id),
    root: agent(id),
    focusedId: aPaneId(id),
  });
  const NAMES = ["a", "b"];
  function tabs(count: number) {
    const acted: (readonly string[])[] = [];
    const held: { drag?: ReturnType<typeof usePaneDrag> } = {};
    function Tree() {
      const [active, setActive] = useState("a");
      const layout: WorkspaceLayout = {
        tabs: NAMES.slice(0, count).map(alone),
        activeId: aTabId(active),
      };
      held.drag = usePaneDrag({
        workspaceId: aWorkspaceId("w1"),
        layout,
        boxes: new Map([
          [aPaneId(active), { x: 0, y: 0, width: 300, height: 300 }],
        ]),
        tree: pagesOf(layout),
        faces: FACES,
        root: () => document.body,
        act: (words) => {
          acted.push(words);
          if (words.length === 2) setActive(NAMES[Number(words[1]) - 1]!);
        },
      });
      return null;
    }
    render(<Tree />);
    return {
      acted,
      said: () => document.querySelector(".drag-words")?.textContent,
      over: (at: { x: number; y: number } | undefined) => {
        act(() => {
          held.drag!.tabOut(
            aTabId("a"),
            at === undefined ? undefined : { ...at, shiftKey: false },
          );
        });
      },
      letGo: () => {
        act(() => {
          held.drag!.tabLetGo();
        });
      },
    };
  }

  it("goes beside the tab next to it, which comes up under it", () => {
    const { acted, over, letGo, said } = tabs(2);
    over({ x: 250, y: 150 });
    expect(said()).toBe("writer右に並べる");
    letGo();
    expect(acted).toEqual([
      ["tab", "2"],
      ["tab", "join", "1", "right", "--of", "b"],
    ]);
  });

  it("is on screen again when it is put nowhere", () => {
    const { acted, over } = tabs(2);
    over({ x: 250, y: 150 });
    over(undefined);
    expect(acted).toEqual([
      ["tab", "2"],
      ["tab", "1"],
    ]);
  });

  it("says a tab alone has none to go beside", () => {
    const { over, said } = tabs(1);
    over({ x: 250, y: 150 });
    expect(said()).toContain("並べる先のタブがありません");
  });
});
