/**
 * Which Agents are DevHub's own sessions: the GUI Agents that live as long as
 * the call that started them (`main/orchestrator/ownSessions.ts` has their
 * lifecycle), for the orchestrator agent or for any Agent that asks for a child
 * of its own (`agent child`, `main/shell/childAgents.ts`).
 *
 * One fact says so, `purpose=<role>` among the Agent's own pairs
 * (`agentMeta.ts`), there from its first moment (`create_agent`'s `meta`) and
 * kept in `state.json`: everything that treats such an Agent apart reads it
 * here.
 */

import { PURPOSES } from "./orchestratorPurposes.js";
import { isOneOf } from "./oneOf.js";
import type { AgentId } from "./ids.js";
import { withMeta, type AgentMeta } from "./agentMeta.js";

export const OWN_SESSION_KEY = "purpose";

/** Its value is the Agent another was started for. */
export const PARENT_KEY = "parent";

/**
 * What an Agent may do without the person goes by these pairs
 * (`AppModel.agentIsOf`), so nobody but DevHub writes one or takes one off
 * (`checkGivenMeta`, `main/cli/tell/words/agent.ts`).
 */
export const DEVHUBS_META_KEYS = [PARENT_KEY, OWN_SESSION_KEY] as const;

export const PARENT_IS = "始めたエージェントの id で、DevHub だけが付ける";

/** Each purpose the person sets a model for, and three more. */
export const OWN_SESSION_ROLES = [
  ...PURPOSES,
  "delivery",
  "child",
  "side",
] as const;
export type OwnSessionRole = (typeof OWN_SESSION_ROLES)[number];

export function isOwnSession(
  meta: Readonly<Record<string, string>> | undefined,
): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return role !== undefined && isOneOf(OWN_SESSION_ROLES, role);
}

/** Marked as `agent child`'s. */
export function isChildAgent(meta: AgentMeta): boolean {
  return meta[OWN_SESSION_KEY] === "child";
}

/** The conversation `/btw` opened beside its parent's (`main/shell/sideConversations.ts`). */
export function isSideAgent(meta: AgentMeta | undefined): boolean {
  return meta?.[OWN_SESSION_KEY] === "side";
}

/** A leader's turn on a delivery: a fork, or a gate check. */
export function isDeliverySession(meta: AgentMeta | undefined): boolean {
  const role = meta?.[OWN_SESSION_KEY];
  return role === "delivery" || role === "gate_checker";
}

/**
 * `parent`: the Agent it is started for, absent while no orchestrator agent is
 * assigned.
 */
export function ownSessionMeta(
  role: OwnSessionRole,
  parentId: AgentId | undefined,
): AgentMeta {
  return withMeta(withMeta({}, OWN_SESSION_KEY, role), PARENT_KEY, parentId);
}

/**
 * For an Agent somebody started on the session: no call of DevHub's holds it,
 * so it is one of its own, whatever first ran the session.
 */
export function resumedMeta(meta: AgentMeta): AgentMeta {
  return isOwnSession(meta) ? withMeta(meta, OWN_SESSION_KEY, undefined) : meta;
}
