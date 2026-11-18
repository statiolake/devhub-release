import { describe, expect, it } from "vitest";
import {
  BOARD_VIEW,
  GRAPH_VIEW,
  orchestratorPlace,
  parentView,
  sameOrchestratorView,
} from "./orchestratorView.js";

describe("the Orchestrator pane's places", () => {
  it("puts a task over the page it was opened from: the questions, or the diagram", () => {
    expect(parentView({ kind: "task", id: 3 })).toEqual(BOARD_VIEW);
    expect(parentView({ kind: "task", id: 3, from: "graph" })).toEqual(
      GRAPH_VIEW,
    );
    expect(parentView(GRAPH_VIEW)).toEqual(GRAPH_VIEW);
  });

  it("tells a task opened from the diagram from the same task opened from a question", () => {
    expect(
      sameOrchestratorView(
        { kind: "task", id: 3 },
        { kind: "task", id: 3, from: "graph" },
      ),
    ).toBe(false);
    expect(sameOrchestratorView(GRAPH_VIEW, { kind: "graph" })).toBe(true);
  });

  it("reads a page's word for the diagram and where a task came from", () => {
    expect(orchestratorPlace({ kind: "graph" })).toEqual(GRAPH_VIEW);
    expect(orchestratorPlace({ kind: "graph", popover: "t12" })).toEqual({
      kind: "graph",
      popover: "t12",
    });
    expect(orchestratorPlace({ kind: "graph", popover: "x" })).toEqual(
      GRAPH_VIEW,
    );
    expect(parentView({ kind: "graph", popover: "g3" })).toEqual(GRAPH_VIEW);
    expect(
      sameOrchestratorView(GRAPH_VIEW, { kind: "graph", popover: "g3" }),
    ).toBe(false);
    expect(orchestratorPlace({ kind: "task", id: 4, from: "graph" })).toEqual({
      kind: "task",
      id: 4,
      from: "graph",
    });
    expect(orchestratorPlace({ kind: "task", id: 4, from: "x" })).toEqual({
      kind: "task",
      id: 4,
    });
  });
});
