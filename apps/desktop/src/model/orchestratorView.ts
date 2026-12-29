/**
 * What the Orchestrator screen's left pane shows, as part of a place in Back
 * and Forward.
 *
 * The Orchestrator row is one selection, but the pane on it is a small stack
 * of its own — the plan's diagram, a task's full page pushed over it, or
 * the Terminal tab beside them — and opening one is going somewhere, the
 * way following a link is. So a history entry on the Orchestrator row is
 * the selection *and* this view (`AppModel`), and Back from a task's page
 * is the diagram it was opened from. A node's popover over the diagram is
 * in the entry, as its state, but not in the place (`placeView`).
 *
 * Only identity is here: which task, or the Terminal tab. How the place
 * looked —
 * the page's scroll, the tab — is per entry and kept by
 * the page (`shell/agents/orchestratorHistory.ts`), as a browser keeps scroll
 * per entry rather than in the URL.
 *
 * Pure: no DOM, no Node.
 */
import { isRecord } from "./record.js";
import { type TaskId, isNumbered, taskId } from "./orchestrationIds.js";
import { isNodeRef } from "./plan.js";

export type OrchestratorView =
  /**
   * The グラフ tab: the plan drawn as a diagram, with a node's popover open
   * over it (`popover`: its ref, `t12` or `g3`) or none.
   */
  | { readonly kind: "graph"; readonly popover?: string }
  /** A task's full page, over the diagram (開く, a `devhub:` link). */
  | { readonly kind: "task"; readonly id: TaskId };

export const GRAPH_VIEW: OrchestratorView = { kind: "graph" };

/** The ref of the node whose popover is open over the diagram. */
export function popoverOf(
  view: OrchestratorView | undefined,
): string | undefined {
  return view?.kind === "graph" ? view.popover : undefined;
}

export function sameOrchestratorView(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  switch (left.kind) {
    case "graph":
      return right.kind === "graph" && right.popover === left.popover;
    case "task":
      return right.kind === "task" && right.id === left.id;
  }
}

/**
 * The page under a view pushed over one: the diagram under a task's page
 * and under a popover. A page under (the diagram, the Terminal and Editor
 * tabs) is its own parent.
 */
export function parentView(view: OrchestratorView): OrchestratorView {
  if (view.kind === "graph")
    return view.popover === undefined ? view : GRAPH_VIEW;
  return view.kind === "task" ? GRAPH_VIEW : view;
}

/**
 * The same page, whatever is open over it: the diagram with or without a
 * popover is one page. What an "up to the page" is Back to
 * (`AppModel.leaveOrchestratorView`).
 */
export function samePage(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  return left.kind === "graph"
    ? right.kind === "graph"
    : sameOrchestratorView(left, right);
}

/**
 * The view as a place in Back and Forward: what makes two entries the same
 * place (`samePlace`). A node's popover over the diagram is not part of it —
 * it is the state of the entry, kept with it as a browser keeps an entry's
 * scroll (`NavigationHistory.keep`). So opening, moving or closing one
 * writes the entry on screen and is never a visit that cuts Forward off,
 * and Back and Forward bring the entry back
 * with the popover it was left with.
 */
export function placeView(view: OrchestratorView): OrchestratorView {
  return view.kind === "graph" && view.popover !== undefined
    ? GRAPH_VIEW
    : view;
}

/** A node's popover over the diagram, as a view. */
export function popoverView(ref: string | undefined): OrchestratorView {
  return ref === undefined ? GRAPH_VIEW : { kind: "graph", popover: ref };
}

/** A page's word for a view, checked; anything else is nothing. */
export function orchestratorPlace(
  value: unknown,
): OrchestratorView | undefined {
  if (!isRecord(value)) return undefined;
  const view = value as Record<string, unknown>;
  switch (view["kind"]) {
    case "graph":
      return typeof view["popover"] === "string" && isNodeRef(view["popover"])
        ? { kind: "graph", popover: view["popover"] }
        : GRAPH_VIEW;
    case "task":
      return isNumbered(view["id"])
        ? { kind: "task", id: taskId(view["id"]) }
        : undefined;
    default:
      return undefined;
  }
}

/** Where a link or an address goes back to `view`: a task's own page, else the screen. */
export const placeOfView = (view: OrchestratorView) =>
  view.kind === "task"
    ? ({ kind: "task", id: view.id } as const)
    : ({ kind: "orchestrator" } as const);
