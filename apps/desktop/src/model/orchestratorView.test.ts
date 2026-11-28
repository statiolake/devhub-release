import { describe, expect, it } from "vitest";
import {
  GRAPH_VIEW,
  orchestratorPlace,
  parentView,
  sameOrchestratorView,
} from "./orchestratorView.js";

describe("the Orchestrator pane's places", () => {
  it("puts a task's page and a popover over the diagram", () => {
    expect(parentView({ kind: "task", id: 3 })).toEqual(GRAPH_VIEW);
    expect(parentView({ kind: "graph", popover: "g3" })).toEqual(GRAPH_VIEW);
    expect(parentView(GRAPH_VIEW)).toEqual(GRAPH_VIEW);
  });

  it("tells one task's page from another's, and a popover from the bare diagram", () => {
    expect(
      sameOrchestratorView({ kind: "task", id: 3 }, { kind: "task", id: 3 }),
    ).toBe(true);
    expect(
      sameOrchestratorView({ kind: "task", id: 3 }, { kind: "task", id: 4 }),
    ).toBe(false);
    expect(sameOrchestratorView(GRAPH_VIEW, { kind: "graph" })).toBe(true);
    expect(
      sameOrchestratorView(GRAPH_VIEW, { kind: "graph", popover: "g3" }),
    ).toBe(false);
  });

  it("reads a page's word for the diagram, its popover and a task's page; the questions are no place", () => {
    expect(orchestratorPlace({ kind: "graph" })).toEqual(GRAPH_VIEW);
    expect(orchestratorPlace({ kind: "graph", popover: "t12" })).toEqual({
      kind: "graph",
      popover: "t12",
    });
    expect(orchestratorPlace({ kind: "graph", popover: "x" })).toEqual(
      GRAPH_VIEW,
    );
    expect(orchestratorPlace({ kind: "task", id: 4 })).toEqual({
      kind: "task",
      id: 4,
    });
    expect(orchestratorPlace({ kind: "board" })).toBeUndefined();
  });

  it("has the Terminal and Editor tabs as places of their own, each its own parent", () => {
    expect(orchestratorPlace({ kind: "editor" })).toEqual({ kind: "editor" });
    expect(orchestratorPlace({ kind: "terminal" })).toEqual({
      kind: "terminal",
    });
    expect(parentView({ kind: "editor" })).toEqual({ kind: "editor" });
    expect(sameOrchestratorView({ kind: "editor" }, { kind: "terminal" })).toBe(
      false,
    );
    expect(sameOrchestratorView({ kind: "editor" }, { kind: "editor" })).toBe(
      true,
    );
  });
});
