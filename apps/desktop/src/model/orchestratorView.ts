/**
 * What the Orchestrator screen's left pane shows, as part of a place in Back
 * and Forward.
 *
 * The Orchestrator row is one selection, but opening something in its pane is
 * going somewhere, the way following a link is: so a history entry on the row
 * is the selection *and* this view (`AppModel`).
 *
 * Only identity is here. How the place looked is per entry
 * (`NavigationHistory`) and kept by the page
 * (`shell/agents/orchestratorHistory.ts`).
 *
 * Pure: no DOM, no Node.
 */
import { isRecord } from "./record.js";
import { type TaskId, readId } from "./ids.js";
import { type NodeRef, nodeKey, readNodeRef } from "./plan.js";

export type OrchestratorView =
  /** The グラフ tab. `popover`: the node whose popover is open over it. */
  | { readonly kind: "graph"; readonly popover?: NodeRef }
  /** A task's full page, over the diagram (開く, a `devhub:` link). */
  | { readonly kind: "task"; readonly id: TaskId };

export const GRAPH_VIEW: OrchestratorView = { kind: "graph" };

export function popoverOf(
  view: OrchestratorView | undefined,
): NodeRef | undefined {
  return view?.kind === "graph" ? view.popover : undefined;
}

export function sameOrchestratorView(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  switch (left.kind) {
    case "graph":
      return (
        right.kind === "graph" &&
        (left.popover && nodeKey(left.popover)) ===
          (right.popover && nodeKey(right.popover))
      );
    case "task":
      return right.kind === "task" && right.id === left.id;
  }
}

/** The page under a view: the diagram under a task's page and under a popover, itself under any other. */
export function parentView(view: OrchestratorView): OrchestratorView {
  return view.kind === "task" ? GRAPH_VIEW : placeView(view);
}

/** The same page, whatever is open over it: what an "up to the page" is Back to. */
export function samePage(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  return sameOrchestratorView(placeView(left), placeView(right));
}

/**
 * The view as a place in Back and Forward: a popover is how an entry was left,
 * not a place.
 */
export function placeView(view: OrchestratorView): OrchestratorView {
  return popoverOf(view) === undefined ? view : GRAPH_VIEW;
}

export function popoverView(ref: NodeRef | undefined): OrchestratorView {
  return ref === undefined ? GRAPH_VIEW : { kind: "graph", popover: ref };
}

/** Anything else than a view is nothing. */
export function orchestratorPlace(
  value: unknown,
): OrchestratorView | undefined {
  if (!isRecord(value)) return undefined;
  const view = value as Record<string, unknown>;
  switch (view["kind"]) {
    case "graph":
      return popoverView(readNodeRef(view["popover"]));
    case "task": {
      const id = readId<TaskId>(view["id"]);
      return id === undefined ? undefined : { kind: "task", id };
    }
    default:
      return undefined;
  }
}

/** Where a link or an address goes back to `view`: a task's own page, else the screen. */
export const placeOfView = (view: OrchestratorView) =>
  view.kind === "task"
    ? ({ kind: "task", id: view.id } as const)
    : ({ kind: "orchestrator" } as const);
