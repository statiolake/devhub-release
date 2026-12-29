// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { GraphPopover } from "./GraphPopover";
import { taskId } from "../../model/orchestrationIds";

type Props = ComponentProps<typeof GraphPopover>;

const NODE: Props["node"] = {
  ref: "t1",
  kind: "task",
  taskId: taskId(1),
  label: "%1",
  title: "文言を直す",
  state: "answer",
  stalled: false,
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
