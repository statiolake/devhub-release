/**
 * Which Agents are DevHub's own sessions: the GUI Agents it starts for
 * itself on behalf of the orchestrator agent, not for a person or a leader
 * — a delivery's fork of it, a gate check, a `quick_text` step, the
 * screener (`main/orchestrator/ownSessions.ts` has their lifecycle).
 *
 * One fact says so, `purpose=<role>` among the Agent's own pairs
 * (`agentMeta.ts`), there from the Agent's first moment (`create_agent`'s
 * `meta`) and kept in `state.json`. Everything that treats such an Agent
 * apart reads it here: its conversation is shown inside its parent's, as a
 * vendor's own subagent is (`AppModel.parentOf`), and one no call holds is
 * closed (`ownSessionsToClose`).
 */

import { withMeta, type AgentMeta } from "./agentMeta.js";

/** The meta key that marks a session as DevHub's own, with its role. */
export const OWN_SESSION_KEY = "purpose";

/** The meta key naming the Agent another was started for. */
export const PARENT_KEY = "parent";

/** What DevHub starts sessions of its own for. */
export const OWN_SESSION_ROLES = [
  "quick_text",
  "screener",
  "gate_checker",
  "delivery",
] as const;
export type OwnSessionRole = (typeof OWN_SESSION_ROLES)[number];

/** Whether an Agent's meta marks it as one of DevHub's own sessions. */
export function isOwnSession(
  meta: Readonly<Record<string, string>> | undefined,
): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return (
    role !== undefined &&
    (OWN_SESSION_ROLES as readonly string[]).includes(role)
  );
}

/** Whether an Agent's meta marks it as a leader's turn on a delivery: a fork, or a gate check. */
export function isDeliverySession(meta: AgentMeta | undefined): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return role === "delivery" || role === "gate_checker";
}

/**
 * The pairs one of DevHub's own sessions is started with: its role, and the
 * orchestrator agent it is started for (absent while none is assigned).
 */
export function ownSessionMeta(
  role: OwnSessionRole,
  parent: string | undefined,
): AgentMeta {
  return withMeta(withMeta({}, OWN_SESSION_KEY, role), PARENT_KEY, parent);
}

/**
 * The pairs a session kept, for an Agent somebody started on it: all but the
 * mark of a session of DevHub's own. No call of DevHub's holds this Agent, so
 * it is one of its own, whatever first ran the session.
 */
export function resumedMeta(meta: AgentMeta): AgentMeta {
  return isOwnSession(meta) ? withMeta(meta, OWN_SESSION_KEY, undefined) : meta;
}
