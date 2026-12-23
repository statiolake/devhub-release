import type { AgentId, WorkspaceId } from "./ids.js";

/**
 * The left-pane Navigation Context, and the whole of the selection.
 *
 * Scratch is not a kind of its own. It is a Workspace — today's daily folder —
 * and selecting it is selecting that Workspace; `AppModel.scratchWorkspaceId`
 * says which one it is.
 */
export type NavigationContext =
  | { readonly kind: "workspace"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "agent"; readonly agentId: AgentId }
  /**
   * The Orchestrator row, above Scratch: the board, and the orchestrator
   * agent beside it when one is assigned (`docs/orchestrator.md`). One of it,
   * so it carries nothing; which agent it shows is the model's
   * `orchestratorAgentId`.
   */
  | { readonly kind: "orchestrator" };

export function sameContext(
  left: NavigationContext,
  right: NavigationContext,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "workspace" && right.kind === "workspace") {
    return left.workspaceId === right.workspaceId;
  }
  if (left.kind === "agent" && right.kind === "agent") {
    return left.agentId === right.agentId;
  }
  return left.kind === "orchestrator" && right.kind === "orchestrator";
}
