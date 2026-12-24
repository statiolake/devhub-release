/**
 * Which open Agent is a task's: its records (`taskAgents.ts`) held against
 * the Agents open now, the one rule (`recordTakes`) read each way — a
 * record's Agent, an Agent's task, and who holds a task.
 */

import type { Agent } from "./agent.js";
import { FOLLOWED_KINDS, isFollowedKind } from "./agentProfile.js";
import type { WorkspaceId } from "./ids.js";
import type { MachineId } from "./machineId.js";
import { beingClosed } from "./close.js";
import { type AgentId } from "./ids.js";
import { type TaskId } from "./orchestrationIds.js";
import { type TaskAgent, primaryOf } from "./taskAgents.js";
import type { ResumeObstacle } from "./resumeObstacle.js";
import type { Moment } from "./taskMoment.js";
import type { Task } from "./tasks.js";

/**
 * Whether the task's agent record `entry` takes `agent` now — the one rule
 * for who a record is, read by `TaskStore.observe`, the adoption of a GUI
 * agent (`workAgents.ts`) and the terminal that holds a task
 * (`terminalAgentOf`): `named`, the agent it names; `continues`, while the
 * agent it names is not open (`isOpen`), one going on with the session the
 * record resumes (its last) — never with one of its earlier sessions.
 */
export function recordTakes(
  entry: { readonly agentId: AgentId; readonly sessions: readonly string[] },
  agent: Pick<Agent, "id" | "session">,
  isOpen: (agentId: AgentId) => boolean,
): "named" | "continues" | undefined {
  if (entry.agentId === agent.id) return "named";
  if (
    agent.session !== undefined &&
    !isOpen(entry.agentId) &&
    entry.sessions.at(-1) === agent.session
  )
    return "continues";
  return undefined;
}

/**
 * How the orchestrator follows an open agent: `followed`, a managed GUI
 * agent of a followed kind (not the orchestrator itself); `terminal`, any
 * terminal (`turnReadable`: nothing of its turns is read); `unfollowed`,
 * the rest — a GUI agent not managed, or of a kind not followed.
 */
export type Follow = "followed" | "terminal" | "unfollowed";

export function followOf(
  agent: Agent,
  orchestrator: string | undefined,
): Follow {
  if (agent.presentation !== "gui") return "terminal";
  return agent.managed &&
    FOLLOWED_KINDS.has(agent.profile.kind) &&
    agent.id !== orchestrator
    ? "followed"
    : "unfollowed";
}

/**
 * Where a task's agent record stands now, read off the roster alone
 * (`recordTakes`): `closed`, no open agent is the record's; `open`, the
 * agent that is — the one it names, or one going on with the session it
 * resumes — and how it is followed. Derived every time, never kept: no
 * save, no observe, no restart changes it.
 */
export type Presence =
  | { readonly kind: "closed" }
  | { readonly kind: "open"; readonly agent: Agent; readonly follow: Follow };

export function presenceOf(
  record: { readonly agentId: AgentId; readonly sessions: readonly string[] },
  roster: readonly Agent[],
  orchestrator: string | undefined,
): Presence {
  const isOpen = (id: string) => roster.some((one) => one.id === id);
  let continuing: Agent | undefined;
  for (const agent of roster) {
    const takes = recordTakes(record, agent, isOpen);
    if (takes === "named")
      return { kind: "open", agent, follow: followOf(agent, orchestrator) };
    if (takes === "continues") continuing ??= agent;
  }
  return continuing === undefined
    ? { kind: "closed" }
    : {
        kind: "open",
        agent: continuing,
        follow: followOf(continuing, orchestrator),
      };
}

/**
 * The open task whose agent record takes the agent `agentId` now — the one
 * answer to "which task is this agent's", read by every reader of a task's
 * agents (`OrchestratorService`, `TaskStore.taskOfAgent`): a record that
 * names it (open or not), else one whose presence (`presenceOf`, over
 * `roster`) is it — an agent going on with the session the record resumes,
 * the agent the record names not open. A name beats a continuation, in
 * whichever task either is.
 */
export function taskTaking<
  T extends {
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: AgentId;
      readonly sessions: readonly string[];
    }[];
  },
>(
  tasks: readonly T[],
  agentId: AgentId,
  roster: readonly Agent[],
): T | undefined {
  const open = tasks.filter((task) => task.done === undefined);
  return (
    open.find((task) => task.agents.some((one) => one.agentId === agentId)) ??
    open.find((task) =>
      task.agents.some((record) => {
        const presence = presenceOf(record, roster, undefined);
        return presence.kind === "open" && presence.agent.id === agentId;
      }),
    )
  );
}

/**
 * The agent record of `task` that takes the agent `agentId` now
 * (`taskTaking`'s rule): the one naming it, else the one whose presence it
 * is. What a write keyed by the record (direct talk) goes to, before a
 * save's observe takes the record to the agent.
 */
export function recordTaking<
  R extends { readonly agentId: AgentId; readonly sessions: readonly string[] },
>(
  task: { readonly agents: readonly R[] },
  agentId: AgentId,
  roster: readonly Agent[],
): R | undefined {
  return (
    task.agents.find((one) => one.agentId === agentId) ??
    task.agents.find((record) => {
      const presence = presenceOf(record, roster, undefined);
      return presence.kind === "open" && presence.agent.id === agentId;
    })
  );
}

/**
 * Every open agent of `roster` by the open task that takes it
 * (`taskTaking`), read once for a whole moment: what `agentsTaken` is for
 * one task.
 */
export function agentsByTask<
  T extends {
    readonly id: TaskId;
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: AgentId;
      readonly sessions: readonly string[];
    }[];
  },
>(tasks: readonly T[], roster: readonly Agent[]): ReadonlyMap<TaskId, Agent[]> {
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
export function agentsTaken<
  T extends {
    readonly id: TaskId;
    readonly done?: unknown;
    readonly agents: readonly {
      readonly agentId: AgentId;
      readonly sessions: readonly string[];
    }[];
  },
>(task: T, tasks: readonly T[], roster: readonly Agent[]): Agent[] {
  if (task.done !== undefined) return [];
  // Only what its own records hold now can be its: those alone are asked of
  // every task.
  const held = new Set<string>();
  for (const record of task.agents) {
    const presence = presenceOf(record, roster, undefined);
    if (presence.kind === "open") held.add(presence.agent.id);
  }
  if (held.size === 0) return [];
  return roster.filter(
    (agent) =>
      held.has(agent.id) && taskTaking(tasks, agent.id, roster)?.id === task.id,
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

/** An Agent of a task as it stands: its record, and the open Agent that is it now. */
export interface AgentOfTask {
  readonly record: TaskAgent;
  /** Named as it is now, by the id of the open Agent that is it: one going on with its session has another until the record takes it. */
  readonly id: AgentId;
  readonly name: string;
  readonly open: Agent | undefined;
  /** The Workspace it is in; closed, the one open at its folder. */
  readonly workspaceId: WorkspaceId | undefined;
  /** Closed, and its session can be gone on with: nothing known is in the way. */
  readonly resumable: boolean;
  /** Closed, and what is known to be in the way of going on with it. */
  readonly obstacle?: ResumeObstacle;
}

/** The Agents of `task` as they stand now, oldest bound first. */
export function agentsOfTask(
  task: Pick<Task, "agents">,
  roster: readonly Agent[],
  taken: readonly Agent[],
  obstacles: ReadonlyMap<string, ResumeObstacle>,
  workspaceAt: (machine: MachineId, folder: string) => WorkspaceId | undefined,
): readonly AgentOfTask[] {
  return task.agents.map((record) => {
    const open = openAgentOf(record, task, roster, taken);
    const goesOn = open === undefined && resumes(record);
    const obstacle = goesOn ? obstacles.get(record.agentId) : undefined;
    return {
      record,
      id: open?.id ?? record.agentId,
      name: open?.name ?? record.name,
      open,
      workspaceId:
        open?.workspaceId ??
        (record.machine === undefined || record.folder === undefined
          ? undefined
          : workspaceAt(record.machine, record.folder)),
      resumable: goesOn && obstacle === undefined,
      ...(obstacle === undefined ? {} : { obstacle }),
    };
  });
}

/**
 * Who holds a task now, by the presence of its records (`presenceOf`):
 * `terminal`, a terminal is one of its agents (any record, not only the
 * member: nothing of it is read, so nothing else is true of the task);
 * else its primary's record (`primaryOf`) — `live`, open, followed and
 * not stopping; `unfollowed`, open and not followed; `resumable`, closed
 * with a session of a kind that resumes; `sessionsNotRead`, closed while the
 * roster's sessions are not read yet (a launch, before the first save
 * reads them: an agent going on with its session would not be seen);
 * `none`, the rest, one whose resume is known to be refused (`obstacles`)
 * included: the task has no member the loop can reach, and the leader is
 * told so with what is in the way (`start_member`). `record` is the member's record, its `agentId` the
 * open agent's when one goes on with its session.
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

/** The record of the member that holds the task: none of a terminal's, nor of one nobody holds. */
export function recordOf(holder: TaskHolder): TaskAgent | undefined {
  return "record" in holder ? holder.record : undefined;
}

/** Whether an open Agent holds the task, whatever may be sent to it. */
export function holderOpen(holder: TaskHolder): boolean {
  return "agent" in holder;
}

export function holderOf(
  task: Task,
  {
    agents: roster,
    leader: orchestrator,
    sessionsRead,
    obstacles,
  }: Pick<Moment, "agents" | "leader" | "sessionsRead" | "obstacles">,
): TaskHolder {
  for (const record of task.agents) {
    const presence = presenceOf(record, roster, orchestrator);
    if (presence.kind === "open" && presence.follow === "terminal")
      return { kind: "terminal", agent: presence.agent };
  }
  const picked = primaryOf(task)?.agent;
  if (picked === undefined) return { kind: "none" };
  const presence = presenceOf(picked, roster, orchestrator);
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
