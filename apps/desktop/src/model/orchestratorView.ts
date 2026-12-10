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

import type { OrchestratorPlaceWire } from "../ipc/appShell.js";

export type OrchestratorView = OrchestratorPlaceWire;

export const TERMINAL_VIEW: OrchestratorView = { kind: "terminal" };

export const EDITOR_VIEW: OrchestratorView = { kind: "editor" };

export const GRAPH_VIEW: OrchestratorView = { kind: "graph" };

export function sameOrchestratorView(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  switch (left.kind) {
    case "terminal":
    case "editor":
      return right.kind === left.kind;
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
 * writes the entry on screen and is never a visit that cuts Forward off
 * (statiolake/project-items#166), and Back and Forward bring the entry back
 * with the popover it was left with (statiolake/project-items#188).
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
  if (typeof value !== "object" || value === null) return undefined;
  const view = value as Record<string, unknown>;
  switch (view["kind"]) {
    case "terminal":
      return TERMINAL_VIEW;
    case "editor":
      return EDITOR_VIEW;
    case "graph":
      return typeof view["popover"] === "string" &&
        /^[tg][1-9]\d{0,8}$/u.test(view["popover"])
        ? { kind: "graph", popover: view["popover"] }
        : GRAPH_VIEW;
    case "task":
      return typeof view["id"] === "number" &&
        Number.isSafeInteger(view["id"]) &&
        view["id"] > 0
        ? { kind: "task", id: view["id"] }
        : undefined;
    default:
      return undefined;
  }
}
