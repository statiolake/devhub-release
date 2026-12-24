/**
 * Which open Agents are a task's work, and so the orchestrator's to manage
 * (`OrchestratorFeed.adoptTaskAgents`, `releaseTerminalAgents`): pure, over
 * what the model and the task store say, so the choice is tested apart from
 * the controller. A terminal is never managed (`turnReadable`).
 */
import type { Agent } from "./agent.js";
import type { AgentId } from "./ids.js";
import { recordTakes } from "./taskPresence.js";

/** An open task's agent record (`TaskAgent`): who, and the sessions it ran. */
export interface WorkRecord {
  readonly agentId: AgentId;
  /** Oldest first. */
  readonly sessions: readonly string[];
}

/** The agent records of the open tasks of `tasks`. */
export function openWorkRecords(
  tasks: readonly {
    readonly done?: unknown;
    readonly agents: readonly WorkRecord[];
  }[],
): WorkRecord[] {
  return tasks
    .filter((task) => task.done === undefined)
    .flatMap((task) => task.agents);
}

/**
 * How `agent` is an open task's, by the one rule (`recordTakes`): `bound`
 * (a record names it), `continues` (it goes on with the session a record
 * resumes, the agent that record names not open), or not at all (undefined). `open`: every Agent open.
 */
export function workTie(
  agent: Agent,
  records: readonly WorkRecord[],
  open: ReadonlySet<string>,
): "bound" | "continues" | undefined {
  let tie: "bound" | "continues" | undefined;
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
  open: ReadonlySet<string>,
): boolean {
  return workTie(agent, records, open) !== undefined;
}

/**
 * Which Agents not managed to put under the orchestrator's management — on
 * every save: a GUI agent an open task's record takes (`workTie`: one it names, or one going
 * on with the session it resumes while the agent it names is not open). A
 * task's member is the orchestrator's: nothing takes one out again, so a
 * member not followed would only stand still.
 */
export function adoption(
  agents: readonly Agent[],
  records: readonly WorkRecord[],
  orchestrator: string | undefined,
): Agent[] {
  const adopt: Agent[] = [];
  const open = new Set<string>(agents.map((one) => one.id));
  for (const agent of agents) {
    if (agent.managed || agent.id === orchestrator) continue;
    const tie = workTie(agent, records, open);
    // A terminal never: its task waits (`turnReadable`).
    if (tie !== undefined && agent.presentation === "gui") adopt.push(agent);
  }
  return adopt;
}

/**
 * The terminals kept managed from before a terminal was refused the
 * orchestrator: those no open task holds, to take out of its management;
 * those one holds (`isWorkAgent`), left as they are — the task waits.
 */
export function terminalRelease(
  agents: readonly Agent[],
  records: readonly WorkRecord[],
): { readonly release: Agent[]; readonly held: Agent[] } {
  const release: Agent[] = [];
  const held: Agent[] = [];
  const open = new Set<string>(agents.map((one) => one.id));
  for (const agent of agents) {
    if (!agent.managed || agent.presentation === "gui") continue;
    (isWorkAgent(agent, records, open) ? held : release).push(agent);
  }
  return { release, held };
}
