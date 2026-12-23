/**
 * How an Agent is drawn, which it cannot say of itself: its status with what
 * the Agents shown in its conversation add to it, and whether the person owes
 * it a look. Under names of its own (`AgentWire.drawn`), never as the Agent's
 * `status` and `unread`: what is decided about an Agent asks the Agent.
 */

import {
  agentAtWork,
  type AgentStatus,
  type UnreadReason,
} from "./agentStatus.js";
import type { Agent } from "./agent.js";
import { unreadByPerson } from "./sidebarOrder.js";

export interface DrawnAgent {
  readonly status: AgentStatus;
  readonly unread: UnreadReason | undefined;
}

/**
 * An Agent's status as it is drawn: its own, with what the Agents shown in
 * its conversation (`children`, `AppModel.parentOf`) add to it, as a
 * vendor's own subagents add to theirs (`conversationStatus`). One that
 * needs the person is a question in this conversation, and one at work is
 * work this Agent has going in the background.
 */
export function drawnStatus(
  agent: Pick<Agent, "status">,
  children: readonly Pick<Agent, "status">[],
): AgentStatus {
  if (children.some((child) => child.status === "waiting")) return "waiting";
  return agent.status === "idle" &&
    children.some((child) => agentAtWork(child.status))
    ? "background"
    : agent.status;
}

/** `agent` as it is drawn; `direct`: the person is in direct talk with it. */
export function drawnAgent(
  agent: Pick<Agent, "status" | "managed" | "unread">,
  children: readonly Pick<Agent, "status">[],
  direct: boolean,
): DrawnAgent {
  return {
    status: drawnStatus(agent, children),
    unread: unreadByPerson(agent, direct),
  };
}
