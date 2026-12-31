/**
 * Which open Agent is a task's: its records (`taskAgents.ts`) held against
 * the Agents open now, the one rule (`recordTakes`) read each way — a
 * record's Agent, an Agent's task, and who holds a task.
 */

import type { Agent } from "./agent.js";
import { turnReadable } from "./turns.js";
import { FOLLOWED_KINDS, isFollowedKind } from "./agentProfile.js";
import type { MachineFolder } from "./machineId.js";
import { beingClosed } from "./close.js";
import type { AgentId, TaskId, WorkspaceId } from "./ids.js";
import {
  type TaskAgent,
  lastSession,
  memberAgentOf,
  agentOfTask,
  placeRan,
} from "./taskAgents.js";
import type { ResumeObstacle } from "./resumeObstacle.js";
import type { Moment } from "./taskMoment.js";
import type { Task } from "./tasks.js";
import type { Addressee } from "./row.js";
import type { WorkRecord } from "./workAgents.js";
import type { GoingOn } from "./stoppedAgent.js";

/**
 * Whether the task's agent record `entry` takes `agent` now, the one rule for
 * who a record is: `named`, the agent it names; `continues`, while that one is
 * not open (`isOpen`), one going on with the session the record resumes (its
 * last), never with one of its earlier sessions.
 */
export function recordTakes(
  entry: WorkRecord,
  agent: { readonly id: AgentId | undefined } & Pick<Agent, "session">,
  isOpen: (agentId: AgentId) => boolean,
): "named" | "continues" | undefined {
  if (entry.agentId === agent.id) return "named";
  if (
    agent.session !== undefined &&
    !isOpen(entry.agentId) &&
    lastSession(entry) === agent.session
  )
    return "continues";
  return undefined;
}

/**
 * How the orchestrator follows an open agent. Nothing of a terminal's turns is
 * read (`turnReadable`).
 */
export type Follow = "followed" | "terminal" | "unfollowed";

export function followOf(
  agent: Agent,
  orchestratorId: AgentId | undefined,
): Follow {
  if (!turnReadable(agent)) return "terminal";
  return agent.managed &&
    FOLLOWED_KINDS.has(agent.profile.kind) &&
    agent.id !== orchestratorId
    ? "followed"
    : "unfollowed";
}

/**
 * Where a task's agent record stands now, read off the roster alone
 * (`recordTakes`).
 */
export type Presence =
  | { readonly kind: "closed" }
  | { readonly kind: "open"; readonly agent: Agent; readonly follow: Follow };

export function presenceOf(
  record: WorkRecord,
  roster: readonly Agent[],
  orchestratorId: AgentId | undefined,
): Presence {
  const isOpen = (id: AgentId) => roster.some((one) => one.id === id);
  let continuing: Agent | undefined;
  for (const agent of roster) {
    const takes = recordTakes(record, agent, isOpen);
    if (takes === "named")
      return { kind: "open", agent, follow: followOf(agent, orchestratorId) };
    if (takes === "continues") continuing ??= agent;
  }
  return continuing === undefined
    ? { kind: "closed" }
    : {
        kind: "open",
        agent: continuing,
        follow: followOf(continuing, orchestratorId),
      };
}

function goesOnAs(
  record: Parameters<typeof presenceOf>[0],
  agentId: AgentId,
  roster: readonly Agent[],
): boolean {
  const presence = presenceOf(record, roster, undefined);
  return presence.kind === "open" && presence.agent.id === agentId;
}

/**
 * The open task whose agent record takes the agent `agentId` now, the one
 * answer to "which task is this agent's". A name, of an agent open or not,
 * beats a continuation, in whichever task either is.
 */
export function taskTaking<
  T extends {
    readonly agents: readonly WorkRecord[];
  },
>(
  tasks: readonly T[],
  agentId: AgentId,
  roster: readonly Agent[],
): T | undefined {
  return (
    tasks.find((task) => agentOfTask(task, agentId) !== undefined) ??
    tasks.find((task) =>
      task.agents.some((record) => goesOnAs(record, agentId, roster)),
    )
  );
}

export function takesAgent<T extends WorkedTask>(
  task: Pick<T, "id">,
  tasks: readonly T[],
  agentId: AgentId,
  roster: readonly Agent[],
): boolean {
  return taskTaking(tasks, agentId, roster)?.id === task.id;
}

/**
 * The agent record of `task` that takes the agent `agentId` now, by
 * `taskTaking`'s rule: what a write keyed by the record (direct talk) goes to,
 * before a save's observe takes the record to the agent.
 */
export function recordTaking<R extends WorkRecord>(
  task: { readonly agents: readonly R[] },
  agentId: AgentId,
  roster: readonly Agent[],
): R | undefined {
  return (
    agentOfTask(task, agentId) ??
    task.agents.find((record) => goesOnAs(record, agentId, roster))
  );
}

interface WorkedTask {
  readonly id: TaskId;
  readonly agents: readonly WorkRecord[];
}

/** `agentsTaken` of every task, read once for a whole moment. */
export function agentsByTask<T extends WorkedTask>(
  tasks: readonly T[],
  roster: readonly Agent[],
): ReadonlyMap<TaskId, Agent[]> {
  const out = new Map<TaskId, Agent[]>();
  for (const agent of roster) {
    const task = taskTaking(tasks, agent.id, roster);
    if (task === undefined) continue;
    const list = out.get(task.id);
    if (list === undefined) out.set(task.id, [agent]);
    else list.push(agent);
  }
  return out;
}

/**
 * The open agents of `roster` that open task `task` takes now
 * (`taskTaking`, so an agent is never two tasks'): what a task's turns,
 * questions and work are read off.
 */
export function agentsTaken<T extends WorkedTask>(
  task: T,
  tasks: readonly T[],
  roster: readonly Agent[],
): Agent[] {
  // Only what its own records hold now can be its: those alone are asked of
  // every task.
  const held = new Set<AgentId>();
  for (const record of task.agents) {
    const presence = presenceOf(record, roster, undefined);
    if (presence.kind === "open") held.add(presence.agent.id);
  }
  if (held.size === 0) return [];
  return roster.filter(
    (agent) => held.has(agent.id) && takesAgent(task, tasks, agent.id, roster),
  );
}

/**
 * Whether the agent of `record`, once closed, has a session to go on with:
 * its CLI's, of a kind that resumes one. What is in the way of it (no
 * folder, a session its CLI no longer keeps) is another fact
 * (`resumeObstacle.ts`).
 */
export function resumes(record: Pick<TaskAgent, "sessions" | "kind">): boolean {
  return record.sessions.length > 0 && isFollowedKind(record.kind);
}

/**
 * The open agent that is `record`'s of `task` now (`presenceOf`). One it
 * names always; one going on with its session where that agent is the task's
 * (`taken`, `agentsTaken`) and no other record of the task names it.
 */
export function openAgentOf(
  record: TaskAgent,
  task: Pick<Task, "agents">,
  roster: readonly Agent[],
  taken: readonly Agent[],
): Agent | undefined {
  const presence = presenceOf(record, roster, undefined);
  if (presence.kind === "closed") return undefined;
  const { agent } = presence;
  return agent.id === record.agentId ||
    (taken.includes(agent) && recordTaking(task, agent.id, roster) === record)
    ? agent
    : undefined;
}

export interface AgentOfTask extends GoingOn {
  readonly record: TaskAgent;
  /** Named as it is now, by the id of the open Agent that is it: one going on with its session has another until the record takes it. */
  readonly id: AgentId;
  readonly name: string;
  readonly open: Agent | undefined;
  /** The Workspace it is in; closed, the one open at its folder. */
  readonly workspaceId: WorkspaceId | undefined;
}

export function agentsOfTask(
  task: Pick<Task, "agents">,
  roster: readonly Agent[],
  taken: readonly Agent[],
  obstacles: ReadonlyMap<AgentId, ResumeObstacle>,
  workspaceAt: (place: MachineFolder) => WorkspaceId | undefined,
): readonly AgentOfTask[] {
  return task.agents.map((record) => {
    const open = openAgentOf(record, task, roster, taken);
    const goesOn = open === undefined && resumes(record);
    const obstacle = goesOn ? obstacles.get(record.agentId) : undefined;
    const ran = placeRan(record);
    return {
      record,
      id: open?.id ?? record.agentId,
      name: open?.name ?? record.name,
      open,
      workspaceId:
        open?.workspaceId ?? (ran === undefined ? undefined : workspaceAt(ran)),
      resumable: goesOn && obstacle === undefined,
      ...(obstacle === undefined ? {} : { obstacle }),
    };
  });
}

/**
 * Who holds a task now, by the presence of its records (`docs/orchestrator.md`,
 * "The task's member").
 *
 * `terminal`: any record's, not only the member's. `none`: one whose resume is
 * known to be refused (`obstacles`) included.
 *
 * `record` is the member's record, its `agentId` the open agent's when one goes
 * on with its session.
 */
export type TaskHolder =
  | { readonly kind: "terminal"; readonly agent: Agent }
  | { readonly kind: "live"; readonly agent: Agent; readonly record: TaskAgent }
  | {
      readonly kind: "unfollowed";
      readonly agent: Agent;
      readonly record: TaskAgent;
    }
  | { readonly kind: "resumable"; readonly record: TaskAgent }
  | { readonly kind: "sessionsNotRead"; readonly record: TaskAgent }
  | { readonly kind: "none" };

export function recordOf(holder: TaskHolder): TaskAgent | undefined {
  return "record" in holder ? holder.record : undefined;
}

export function holderOpen(holder: TaskHolder): boolean {
  return "agent" in holder;
}

/** `docs/orchestrator.md`, "The master's words go to whoever owns the task". */
export function receivesWords(holder: TaskHolder): Addressee {
  return holder.kind === "none" ? "leader" : "member";
}

export function holderOf(
  task: Task,
  {
    agents: roster,
    leaderId: orchestratorId,
    sessionsRead,
    obstacles,
  }: Pick<Moment, "agents" | "leaderId" | "sessionsRead" | "obstacles">,
): TaskHolder {
  for (const record of task.agents) {
    const presence = presenceOf(record, roster, orchestratorId);
    if (presence.kind === "open" && presence.follow === "terminal")
      return { kind: "terminal", agent: presence.agent };
  }
  const picked = memberAgentOf(task)?.agent;
  if (picked === undefined) return { kind: "none" };
  const presence = presenceOf(picked, roster, orchestratorId);
  if (presence.kind === "open") {
    const record =
      presence.agent.id === picked.agentId
        ? picked
        : { ...picked, agentId: presence.agent.id };
    if (presence.follow === "unfollowed")
      return { kind: "unfollowed", agent: presence.agent, record };
    return beingClosed(presence.agent)
      ? { kind: "none" }
      : { kind: "live", agent: presence.agent, record };
  }
  if (!sessionsRead) return { kind: "sessionsNotRead", record: picked };
  if (resumes(picked) && !obstacles.has(picked.agentId))
    return { kind: "resumable", record: picked };
  return { kind: "none" };
}
