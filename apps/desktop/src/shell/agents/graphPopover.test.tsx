// @vitest-environment jsdom

import { nodeKey } from "../../model/plan";
import { aNode, aTaskId } from "../../model/ids.testKit";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { GraphPopover } from "./GraphPopover";

type Props = ComponentProps<typeof GraphPopover>;

const NODE: Props["node"] = {
  ref: aNode("t1"),
  key: nodeKey(aNode("t1")),
  taskId: aTaskId(1),
  label: "%1",
  title: "文言を直す",
  state: "answer",
  x: 0,
  y: 0,
  layer: 0,
  order: 0,
};
const GRAPH: Props["graph"] = {
  nodes: [NODE],
  edges: [],
  width: 200,
  height: 100,
};

const popover = (asked: boolean) => (
  <div className="orchestrator-graph">
    <div className="orchestrator-graph-canvas">
      <GraphPopover
        node={NODE}
        question={undefined}
        graph={GRAPH}
        fit={1}
        entry={undefined}
        onClose={() => undefined}
      >
        {asked ? <button type="button">閉じる</button> : null}
        <textarea aria-label="指示" />
      </GraphPopover>
    </div>
  </div>
);

afterEach(cleanup);

describe("the keys in a popover of the diagram", () => {
  it("go to its field when the button they were on goes with its answer", () => {
    const { rerender } = render(popover(true));
    const button = screen.getByRole("button", { name: "閉じる" });
    button.focus();
    fireEvent.click(button);
    rerender(popover(false));
    expect(screen.getByRole("textbox")).toHaveFocus();
  });
});

describe("the room a popover of the diagram asks for", () => {
  /** The pane shows `height` px, 8 of which are left free under the popover. */
  const drawnIn = (width: number, height: number) => {
    const spy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("orchestrator-graph")
          ? new DOMRect(0, 0, width, height)
          : new DOMRect();
      });
    try {
      render(popover(false));
    } finally {
      spy.mockRestore();
    }
    return screen.getByRole("dialog");
  };

  it("fills the pane once it would be lower than 160px", () => {
    const filling = drawnIn(800, 167);
    expect(filling).toHaveAttribute("data-full");
    expect(filling).toHaveStyle({ width: "800px", height: "167px" });
  });

  it("stands beside its node in one that leaves it 160px, however narrow", () => {
    const beside = drawnIn(200, 168);
    expect(beside).not.toHaveAttribute("data-full");
    expect(beside).toHaveStyle({ width: "184px", maxHeight: "160px" });
  });
});
