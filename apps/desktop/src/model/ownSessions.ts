/**
 * Which Agents are DevHub's own sessions: the GUI Agents that live as long as
 * the call that started them. DevHub starts them for itself on behalf of the
 * orchestrator agent — a delivery's fork of it, a gate check, a `quick_text`
 * step, the screener (`main/orchestrator/ownSessions.ts` has their
 * lifecycle) — and for any Agent that asks for a child of its own (`agent
 * child`, `main/shell/childAgents.ts`).
 *
 * One fact says so, `purpose=<role>` among the Agent's own pairs
 * (`agentMeta.ts`), there from the Agent's first moment (`create_agent`'s
 * `meta`) and kept in `state.json`. Everything that treats such an Agent
 * apart reads it here: its conversation is shown inside its parent's, as a
 * vendor's own subagent is (`AppModel.parentOf`), and one no call holds is
 * closed (`ownSessionsToClose`).
 */

import { PURPOSES } from "./orchestratorPurposes.js";
import { isOneOf } from "./oneOf.js";
import type { AgentId } from "./ids.js";
import { withMeta, type AgentMeta } from "./agentMeta.js";

/** The meta key that marks a session as DevHub's own, with its role. */
export const OWN_SESSION_KEY = "purpose";

/** The meta key naming the Agent another was started for. */
export const PARENT_KEY = "parent";

/** What it holds, and by whom. */
export const PARENT_IS = "始めたエージェントの id で、DevHub だけが付ける";
/** What it holds for an Agent of the leader's side. */
export const LEADERS_PARENT = "リーダーの側が始めたものにはメインリーダーの id";

/** What DevHub starts sessions of its own for: each purpose the person sets a model for, and two more. */
export const OWN_SESSION_ROLES = [...PURPOSES, "delivery", "child"] as const;
export type OwnSessionRole = (typeof OWN_SESSION_ROLES)[number];

/** Whether an Agent's meta marks it as one of DevHub's own sessions. */
export function isOwnSession(
  meta: Readonly<Record<string, string>> | undefined,
): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return role !== undefined && isOneOf(OWN_SESSION_ROLES, role);
}

/** Whether an Agent's meta marks it as another Agent's child (`agent child`). */
export function isChildAgent(meta: AgentMeta): boolean {
  return meta[OWN_SESSION_KEY] === "child";
}

/** Whether an Agent's meta marks it as a leader's turn on a delivery: a fork, or a gate check. */
export function isDeliverySession(meta: AgentMeta | undefined): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return role === "delivery" || role === "gate_checker";
}

/**
 * The pairs one of DevHub's own sessions is started with: its role, and the
 * Agent it is started for (absent while no orchestrator agent is assigned).
 */
export function ownSessionMeta(
  role: OwnSessionRole,
  parent: AgentId | undefined,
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
