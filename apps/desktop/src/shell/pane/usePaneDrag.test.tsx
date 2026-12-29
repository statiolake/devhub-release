// @vitest-environment jsdom

/**
 * A pane in the air (`usePaneDrag.ts`): what letting go does is said beside
 * the pointer and is what is done; the middle of a pane is its page's when
 * the page takes what is dragged, and the layout's under the modifier.
 */

import { aPageId, aWorkspaceId } from "../../model/ids.testKit";
import type { PageId } from "../../model/pageId";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { LayoutTab, WorkspaceLayout } from "../../model/layoutShape";
import {
  declarePageDrop,
  resetPageDrops,
  type PageDrop,
  type PageOver,
} from "../pageDrops/registry";
import { usePaneDrag } from "./usePaneDrag";

beforeAll(() => {
  // jsdom has no pointer capture; a drag only asks for it.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  // Nor pointer events: one is a mouse event with a pointer's id.
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
});
afterEach(() => {
  cleanup();
  resetPageDrops();
});

const agent = (id: PageId) =>
  ({ kind: "pane", id, of: "agent", page: `agent-${id}` }) as const;
/** Two Agents side by side, 300 by 300 each. */
const TAB: LayoutTab = {
  root: {
    kind: "split",
    axis: "row",
    children: [
      { node: agent(aPageId("a")), weight: 1 },
      { node: agent(aPageId("b")), weight: 1 },
    ],
  },
  focused: aPageId("a"),
};
const LAYOUT: WorkspaceLayout = { tabs: [TAB], active: 0 };
const BOXES = new Map([
  [aPageId("a"), { x: 0, y: 0, width: 300, height: 300 }],
  [aPageId("b"), { x: 308, y: 0, width: 300, height: 300 }],
]);
const MIDDLE_OF_B = { clientX: 458, clientY: 150 };

function dragged(onB?: PageDrop["page"]) {
  const acted: (readonly string[])[] = [];
  function Tree() {
    const { drag, startPane } = usePaneDrag({
      workspaceId: aWorkspaceId("w1"),
      layout: LAYOUT,
      boxes: BOXES,
      labels: { [aPageId("a")]: "writer", [aPageId("b")]: "reviewer" },
      root: () => document.body,
      act: (words) => acted.push(words),
    });
    return (
      <>
        <span
          data-testid="grip"
          onPointerDown={(event) => {
            startPane(aPageId("a"), event);
          }}
        />
        <div
          className="pane-page"
          data-pane="b"
          data-drop-page="page:w1:agent:b"
        />
        <output>{[...(drag?.panes ?? [])].join()}</output>
      </>
    );
  }
  if (onB !== undefined) declarePageDrop("page:w1:agent:b", { page: onB });
  const { getByTestId, container } = render(<Tree />);
  fireEvent.pointerDown(getByTestId("grip"), {
    button: 0,
    pointerId: 1,
    clientX: 280,
    clientY: 20,
  });
  const at = (type: string, more: MouseEventInit) => {
    act(() => {
      window.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          buttons: type === "pointermove" ? 1 : 0,
          ...more,
        }),
      );
    });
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
      over: () => ({ effect: "move", says: "グループにする" }) as const,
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

  it("is the page's in the middle where the page takes it, and names what the modifier does", () => {
    const { page, take } = taking();
    const { acted, at, said } = dragged(page);
    at("pointermove", MIDDLE_OF_B);
    expect(said()).toBe("writerグループにするCtrl を押すと入れ替え");
    at("pointerup", MIDDLE_OF_B);
    expect(take.mock.calls[0]?.[0].dragged).toEqual({
      by: "pane",
      workspaceId: "w1",
      of: "agent",
      page: "agent-a",
    });
    expect(acted).toEqual([]);
  });

  it("swaps under the modifier, pressed with the pointer at rest", () => {
    const { page, take } = taking();
    const { acted, at, key, said } = dragged(page);
    at("pointermove", MIDDLE_OF_B);
    key("keydown", { key: "Control", ctrlKey: true });
    expect(said()).toBe("writer入れ替える");
    key("keyup", { key: "Control", ctrlKey: false });
    expect(said()).toContain("グループにする");
    key("keydown", { key: "Control", ctrlKey: true });
    at("pointerup", { ...MIDDLE_OF_B, ctrlKey: true });
    expect(acted).toEqual([["swap", "a", "--with", "b"]]);
    expect(take).not.toHaveBeenCalled();
  });

  it("does nothing where it is refused, and says why", () => {
    const take = vi.fn(() => Promise.resolve());
    const { acted, at, said } = dragged({
      over: () => ({ refused: "グループにできません", reason: "もういます。" }),
      take,
    });
    at("pointermove", MIDDLE_OF_B);
    expect(said()).toContain("グループにできませんもういます。");
    at("pointerup", MIDDLE_OF_B);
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
  const alone = (id: PageId): LayoutTab => ({ root: agent(id), focused: id });
  function tabs(count: number) {
    const acted: (readonly string[])[] = [];
    const held: { drag?: ReturnType<typeof usePaneDrag> } = {};
    function Tree() {
      const [active, setActive] = useState(0);
      held.drag = usePaneDrag({
        workspaceId: aWorkspaceId("w1"),
        layout: {
          tabs: ["a", "b"].slice(0, count).map((id) => alone(aPageId(id))),
          active,
        },
        boxes: new Map([
          [
            active === 0 ? aPageId("a") : aPageId("b"),
            { x: 0, y: 0, width: 300, height: 300 },
          ],
        ]),
        labels: { [aPageId("a")]: "writer", [aPageId("b")]: "reviewer" },
        root: () => document.body,
        act: (words) => {
          acted.push(words);
          if (words.length === 2) setActive(Number(words[1]) - 1);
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
          held.drag!.tabOut(0, at);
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
