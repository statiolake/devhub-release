/**
 * What the Orchestrator screen's left pane shows, as part of a place in Back
 * and Forward.
 *
 * The Orchestrator row is one selection, but the pane on it is a small stack
 * of its own — the questions or the plan's diagram with a task pushed over
 * either, or the Terminal tab beside them — and opening a task is going
 * somewhere, the
 * way following a link is. So a history entry on the Orchestrator row is the
 * selection *and* this view (`AppModel`), and Back from a task is the page
 * it was opened from.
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

export const BOARD_VIEW: OrchestratorView = { kind: "board" };

export const TERMINAL_VIEW: OrchestratorView = { kind: "terminal" };

export const GRAPH_VIEW: OrchestratorView = { kind: "graph" };

export function sameOrchestratorView(
  left: OrchestratorView,
  right: OrchestratorView,
): boolean {
  switch (left.kind) {
    case "board":
    case "terminal":
      return right.kind === left.kind;
    case "graph":
      return right.kind === "graph" && right.popover === left.popover;
    case "task":
      return (
        right.kind === "task" &&
        right.id === left.id &&
        right.from === left.from
      );
  }
}

/**
 * The page under a view pushed over one: the questions under a task, or the
 * diagram under one opened from it. A page under (the questions, the
 * diagram, the Terminal tab) is its own parent.
 */
export function parentView(view: OrchestratorView): OrchestratorView {
  if (view.kind === "graph")
    return view.popover === undefined ? view : GRAPH_VIEW;
  if (view.kind !== "task") return view;
  return view.from === "graph" ? GRAPH_VIEW : BOARD_VIEW;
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
    case "board":
      return BOARD_VIEW;
    case "terminal":
      return TERMINAL_VIEW;
    case "graph":
      return typeof view["popover"] === "string" &&
        /^[tg][1-9]\d{0,8}$/u.test(view["popover"])
        ? { kind: "graph", popover: view["popover"] }
        : GRAPH_VIEW;
    case "task":
      return typeof view["id"] === "number" &&
        Number.isSafeInteger(view["id"]) &&
        view["id"] > 0
        ? {
            kind: "task",
            id: view["id"],
            ...(view["from"] === "graph" ? { from: "graph" as const } : {}),
          }
        : undefined;
    default:
      return undefined;
  }
}
