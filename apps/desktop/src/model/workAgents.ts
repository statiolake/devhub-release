/**
 * Which open Agents are a task's work, and so the orchestrator's to manage. A
 * terminal is never managed (`turnReadable`).
 */
import type { Agent } from "./agent.js";
import type { AgentId } from "./ids.js";
import { turnReadable } from "./turns.js";
import type { TaskAgent } from "./taskAgents.js";
import { recordTakes } from "./taskPresence.js";

export type WorkRecord = Pick<TaskAgent, "agentId" | "sessions">;

export function openWorkRecords(
  tasks: readonly { readonly agents: readonly WorkRecord[] }[],
): WorkRecord[] {
  return tasks.flatMap((task) => task.agents);
}

type WorkTie = "bound" | "continues";

/** By `recordTakes`; undefined: not at all. `open`: every Agent open. */
export function workTie(
  agent: Agent,
  records: readonly WorkRecord[],
  open: ReadonlySet<AgentId>,
): WorkTie | undefined {
  let tie: WorkTie | undefined;
  for (const record of records) {
    const takes = recordTakes(record, agent, (id) => open.has(id));
    if (takes === "named") return "bound";
    if (takes === "continues") tie = "continues";
  }
  return tie;
}

export function isWorkAgent(
  agent: Agent,
  records: readonly WorkRecord[],
  open: ReadonlySet<AgentId>,
): boolean {
  return workTie(agent, records, open) !== undefined;
}

/**
 * The Agents to put under the orchestrator's management. A task's member is the
 * orchestrator's: nothing takes one out again, so one not followed would only
 * stand still.
 */
export function adoption(
  agents: readonly Agent[],
  records: readonly WorkRecord[],
  orchestratorId: AgentId | undefined,
): Agent[] {
  const adopt: Agent[] = [];
  const open = new Set(agents.map((one) => one.id));
  for (const agent of agents) {
    if (agent.managed || agent.id === orchestratorId) continue;
    const tie = workTie(agent, records, open);
    if (tie !== undefined && turnReadable(agent)) adopt.push(agent);
  }
  return adopt;
}

/**
 * Of the terminals kept managed from before a terminal was refused the
 * orchestrator: `held`, by an open task, are left as they are, and the task
 * waits.
 */
export function terminalRelease(
  agents: readonly Agent[],
  records: readonly WorkRecord[],
): { readonly release: Agent[]; readonly held: Agent[] } {
  const release: Agent[] = [];
  const held: Agent[] = [];
  const open = new Set(agents.map((one) => one.id));
  for (const agent of agents) {
    if (!agent.managed || turnReadable(agent)) continue;
    (isWorkAgent(agent, records, open) ? held : release).push(agent);
  }
  return { release, held };
}
