/**
 * The Agents of a task, on its record: bound to it, succeeded, let go, which
 * is its member, and what is kept of each to bring it back. Where an Agent
 * of a record stands now, off the open ones, is `taskPresence.ts`.
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import { sameJson } from "./jsonValue.js";
import { refuse } from "./escalationChecks.js";
import { taskMark } from "./orchestrationIds.js";
import { onlyNamed, shortId } from "./idNames.js";
import { folderKey } from "./location.js";
import {
  type MachineFolder,
  type MachineId,
  THIS_MACHINE,
} from "./machineId.js";
import type { AgentPresentation } from "./agentProfile.js";
import type { Agent } from "./agent.js";
import type { SessionId, AgentId, AgentProfileId } from "./ids.js";
import type { SessionRuns } from "./conversation.js";
import type { FolderObstacle } from "./resumeObstacle.js";
import { type Task } from "./tasks.js";
import { HOUR_MS } from "./clock.js";

/**
 * An agent bound to the task, and what it takes to bring it back: kept
 * after it stops and across restarts. The same conversation is the same
 * agent: one that goes on with a recorded session takes its entry's place.
 */
export interface TaskAgent {
  readonly agentId: AgentId;
  readonly name: string;
  /** The name was given by a person or the orchestrator (`--name`). */
  readonly named?: boolean;
  readonly profileId?: AgentProfileId;
  /** The CLI: only Claude's and Codex's sessions are resumed. */
  readonly kind?: string;
  /** The model it ran on over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  /**
   * The model and effort its session last said it runs on
   * (`sessionRuns`): what its pill says of it, kept once it has stopped.
   */
  readonly runs?: SessionRuns;
  readonly presentation?: AgentPresentation;
  /** `local`, or `ssh:<host>`. */
  readonly machine?: MachineId;
  /** The Workspace's folder it ran in. */
  readonly folder?: string;
  readonly branch?: string;
  /** The CLI sessions it ran, oldest first: the last is the one to resume. */
  readonly sessions: readonly SessionId[];
  /**
   * The ids it ran under before `agentId`, oldest first: each resume gives
   * it a new one. What still runs under one of them is ended before it goes
   * on (`earlierRuns`). Absent: none.
   */
  readonly ranAs?: readonly AgentId[];
  readonly boundAt: number;
  readonly seenAt?: number;
  /** Gone from the window (stopped, closed, its CLI ended) since. */
  readonly stoppedAt?: number;
  /**
   * The session (the last of `sessions`) its CLI was found no longer to
   * keep: asked of the CLI's store once when it stopped, and again only
   * when a resume of it is asked for (`sessionPresent`). The board reads
   * this record, never the CLI's store (`resumeObstacle.ts`). Dropped when
   * it runs again.
   */
  readonly sessionGone?: SessionId;
  /**
   * Its folder (`folder`), found a file or gone with no one clone to make
   * it again: asked once when it stopped, and again only when a resume of
   * it is asked for, which writes what it found (or drops this when the
   * folder serves). The board reads this record, never the filesystem
   * (`resumeObstacle.ts`). Dropped when it runs again.
   */
  readonly folderGone?: FolderObstacle;
  /**
   * When it last started or ended a turn of work (not upkeep): what the
   * leader is shown of each agent when it chooses the one to go on.
   */
  readonly workedAt?: number;
  /**
   * The person talks with it directly, since then (`docs/orchestrator.md`,
   * "What is on the task"): set when they start (its pane's switch, or
   * writing to it), cleared when they end it. Meanwhile the loop delivers
   * nothing to it and runs no leader turn about its task; its end raises
   * `direct_talk` to the leader.
   */
  readonly directTalk?: number;
}

export const TASK_AGENTS_MAX = 8;
export const TASK_SESSIONS_MAX = 10;

/**
 * A task's agents, at most `TASK_AGENTS_MAX`, the oldest dropped first —
 * never its member (`member`), which stays while it is the member.
 */
function keptAgents(
  agents: readonly TaskAgent[],
  member: AgentId | undefined,
): readonly TaskAgent[] {
  let over = agents.length - TASK_AGENTS_MAX;
  if (over <= 0) return agents;
  return agents.filter((one) => {
    if (over <= 0 || one.agentId === member) return true;
    over -= 1;
    return false;
  });
}

/** `entry`'s `ranAs` once it goes by `agentId`, `ids` among its earlier ones. */
function ranAs(
  entry: Pick<TaskAgent, "agentId" | "ranAs">,
  agentId: AgentId,
  ids: readonly AgentId[] = [],
): Pick<TaskAgent, "ranAs"> {
  const earlier = [
    ...new Set([...(entry.ranAs ?? []), ...ids, entry.agentId]),
  ].filter((id) => id !== agentId);
  return earlier.length === 0
    ? {}
    : { ranAs: earlier.slice(-TASK_SESSIONS_MAX) };
}

/**
 * The other ids the agent `agentId` ran under, now that it goes on with
 * `session`: of the `records` that name it, and of those whose conversation
 * that session is (their last), which take it only once it is seen
 * (`recordTakes`). What still runs under one is the same agent's.
 */
export function earlierRuns(
  records: readonly TaskAgent[],
  agentId: AgentId,
  session: SessionId,
): readonly AgentId[] {
  const ids = records
    .filter(
      (entry) => entry.agentId === agentId || lastSession(entry) === session,
    )
    .flatMap((entry) => [...(entry.ranAs ?? []), entry.agentId]);
  return [...new Set(ids)].filter((id) => id !== agentId);
}

/** What `task` keeps of the agent `agentId`. */
export function agentOfTask<R extends { readonly agentId: AgentId }>(
  task: { readonly agents: readonly R[] },
  agentId: AgentId | undefined,
): R | undefined {
  return task.agents.find((one) => one.agentId === agentId);
}

/**
 * Each id an agent of `tasks` went by before (`ranAs`), and the one it goes by
 * now. An id that an agent goes by now is that agent's alone.
 */
export function earlierIds(
  tasks: readonly Pick<Task, "agents">[],
): ReadonlyMap<AgentId, AgentId> {
  const ids = new Map<AgentId, AgentId>();
  const agents = tasks.flatMap((one) => one.agents);
  for (const { agentId, ranAs = [] } of agents)
    for (const id of ranAs) ids.set(id, agentId);
  if (ids.size > 0) for (const { agentId } of agents) ids.delete(agentId);
  return ids;
}

/**
 * The id that the agent `typed` named before a resume gave it another goes by
 * now, `typed` one of its earlier ids or the first characters of one
 * (`onlyNamed`): asked where `typed` names nobody by an id of now.
 */
export function agentNow(
  tasks: readonly Pick<Task, "agents">[],
  typed: string,
): AgentId | undefined {
  return onlyNamed([...earlierIds(tasks)], typed, ([was]) => was)?.[1];
}

/** Whether the agent `agentId` is `task`'s member. */
export function isMember(task: Task, agentId: AgentId): boolean {
  return agentId === task.member;
}

/** The CLI session `agent resume` goes on with: the last its record names. */
export function lastSession<S extends string>(record: {
  readonly sessions: readonly S[];
}): S | undefined {
  return record.sessions.at(-1);
}

/** The agents of `task` the person is talking with now (`TaskAgent.directTalk`). */
export function talkedWith(task: Pick<Task, "agents">): readonly TaskAgent[] {
  return task.agents.filter((one) => one.directTalk !== undefined);
}

/**
 * An agent bound (or bound again: its entry is brought to the end) as the
 * task's member (`Task.member`). The one before stays on the record as
 * what worked on it; that it is not at work any more is the caller's to
 * see to (`memberInTheWay`).
 */
export function bindAgent(
  task: Task,
  agent: Pick<TaskAgent, "agentId" | "name">,
  now: number,
): Task {
  const earlier = agentOfTask(task, agent.agentId);
  const entry: TaskAgent = earlier ?? {
    agentId: agent.agentId,
    name: agent.name,
    sessions: [],
    boundAt: now,
  };
  const live = goingAgain(entry);
  return {
    ...task,
    agents: keptAgents(
      [...task.agents.filter((one) => one.agentId !== agent.agentId), live],
      agent.agentId,
    ),
    member: agent.agentId,
    updatedAt: now,
  };
}

/** When a task's Agent asks a child agent, since the task holds no second one. */
export const WANTS_MORE_HANDS =
  "別の目や手 (レビュー、調査、並行の作業) が要るなら";

/** The rule of a task's Agents, as each refusal and guide says it. */
export const ONE_AGENT_PER_TASK = "1 つのタスクのエージェントは 1 体";

/**
 * Why `agentId` (none: an agent not started yet) cannot be `task`'s member
 * now: it has one, and that one is open. A task has one Agent; what another
 * is wanted for is the member's to ask of a child of its own, and another in
 * its place comes once it is stopped. Undefined: nothing is in the way.
 */
export function memberInTheWay(
  task: Task,
  open: (agentId: AgentId) => boolean,
  agentId?: AgentId,
): string | undefined {
  const member = memberAgentOf(task)?.agent;
  if (
    member === undefined ||
    member.agentId === agentId ||
    !open(member.agentId)
  )
    return undefined;
  const id = shortId(member.agentId);
  return `${taskMark(task.id)} にはもうエージェントがいます (${member.name}、${id})。${ONE_AGENT_PER_TASK}です。続きや追加の作業は agent send ${id} --text "…" で頼み、${WANTS_MORE_HANDS}、子エージェント (agent child) に頼むようそのエージェントに伝えてください。別のエージェントに替えるときだけ、先に agent stop ${id} で止めます`;
}

/**
 * The agent `agentId` going on with the conversation of the task's entry
 * `was` (`agent resume`, a switch of model or profile): the same agent
 * under a new id — the entry takes the new id in its place, its sessions,
 * its history kept, never
 * an entry beside the old one — and it is the task's member. The same as
 * `bindAgent` when `was` is no entry of the task.
 */
export function succeedAgent(
  task: Task,
  was: AgentId,
  agent: Pick<TaskAgent, "agentId" | "name">,
  now: number,
): Task {
  const old = agentOfTask(task, was);
  if (old === undefined) return bindAgent(task, agent, now);
  const kept = goingAgain(old);
  const entry: TaskAgent = {
    ...kept,
    agentId: agent.agentId,
    ...ranAs(old, agent.agentId),
  };
  return {
    ...task,
    agents: [
      ...task.agents.filter(
        (one) => one.agentId !== was && one.agentId !== agent.agentId,
      ),
      entry,
    ],
    member: agent.agentId,
    updatedAt: now,
  };
}

/**
 * `task`'s entries that are provably an earlier copy of another: stopped,
 * and its conversation (its last session) one a later entry went on with
 * (that entry's sessions hold it) — the same agent superseded by a resume
 * under a new id that was bound beside it instead of in its place. Dropped,
 * its role and its ids (`ranAs`) going to the entry that took its
 * conversation. Anything else is the leader's to close (`task unbind`). The
 * same task when none is.
 */
export function withoutSuperseded(task: Task): Task {
  let member = task.member;
  const ids = new Map<AgentId, readonly AgentId[]>();
  const agents = task.agents.filter((one, at) => {
    const last = lastSession(one);
    if (one.stoppedAt === undefined || last === undefined) return true;
    const later = task.agents
      .slice(at + 1)
      .find(
        (other) =>
          other.agentId !== one.agentId && other.sessions.includes(last),
      );
    if (later === undefined) return true;
    if (member === one.agentId) member = later.agentId;
    ids.set(later.agentId, [
      ...(ids.get(later.agentId) ?? []),
      ...(one.ranAs ?? []),
      ...(ids.get(one.agentId) ?? []),
      one.agentId,
    ]);
    return false;
  });
  if (agents.length === task.agents.length) return task;
  const { member: _was, ...rest } = task;
  return {
    ...rest,
    agents: agents.map((one) => ({
      ...one,
      ...ranAs(one, one.agentId, ids.get(one.agentId)),
    })),
    ...(member === undefined ? {} : { member }),
  };
}

/** The machine `agent` ran on: this one, where its record names none. */
export function machineRanOn(agent: Pick<TaskAgent, "machine">): MachineId {
  return agent.machine ?? THIS_MACHINE;
}

/** Whether `agent` ran in that folder. */
export function ranIn(
  agent: TaskAgent,
  { machine, root }: MachineFolder,
): boolean {
  return (
    agent.folder !== undefined &&
    folderKey(machineRanOn(agent), agent.folder) === folderKey(machine, root)
  );
}

/** The task's member and the ones before it (`memberAgentOf`). */
export interface TaskAgentPick {
  readonly agent: TaskAgent;
  /** The task's other agents among those it chose from, latest first. */
  readonly others: readonly TaskAgent[];
}

/** An agent as a refusal points at it: the id a command takes, and its name. */
export function idAndName(agent: Pick<TaskAgent, "agentId" | "name">): string {
  return `${agent.agentId} (${agent.name})`;
}

/**
 * The one agent a task names when its member is wanted (`agent resume %T`,
 * `agent send %T`, its events, the master's words, a stall's nudge): its
 * member (`Task.member`), never another — none recorded is none.
 * `among` narrows it (the ones open now, for a message): a member it
 * does not allow is none. Undefined: no member, or not allowed.
 */
export function memberAgentOf(
  task: Task,
  among: (agent: TaskAgent) => boolean = () => true,
): TaskAgentPick | undefined {
  const agent = agentOfTask(task, task.member);
  if (agent === undefined || !among(agent)) return undefined;
  return {
    agent,
    others: [...task.agents].reverse().filter((one) => one !== agent),
  };
}

/**
 * The entry of `agentId` with the person's direct talk started at `since`,
 * or ended (undefined); the same task when it is not bound, or nothing
 * moved. Not a change of the task's substance: no `rev`, no `premiseRev`.
 */
export function withDirectTalk(
  task: Task,
  agentId: AgentId,
  since: number | undefined,
): Task {
  const entry = agentOfTask(task, agentId);
  if (entry === undefined || entry.directTalk === since) return task;
  return {
    ...task,
    agents: task.agents.map((one) => {
      if (one.agentId !== agentId) return one;
      const { directTalk: _gone, ...rest } = one;
      void _gone;
      return since === undefined ? rest : { ...rest, directTalk: since };
    }),
  };
}

/** The entry of `agentId`, with a turn of its work started or ended at `now`. */
export function markWorked(task: Task, agentId: AgentId, now: number): Task {
  if (agentOfTask(task, agentId) === undefined) return task;
  return {
    ...task,
    agents: task.agents.map((one) =>
      one.agentId === agentId ? { ...one, workedAt: now } : one,
    ),
  };
}

/**
 * The agent taken off the task; the member taken off leaves none (never
 * another chosen for the leader: `start_member` asks it).
 */
export function unbindAgent(task: Task, agentId: AgentId, now: number): Task {
  if (agentOfTask(task, agentId) === undefined)
    refuse(
      `エージェント ${agentId} は ${taskMark(task.id)} に付いていません。`,
    );
  const { member, ...rest } = task;
  return {
    ...rest,
    agents: task.agents.filter((one) => one.agentId !== agentId),
    ...(member === undefined || member === agentId ? {} : { member }),
    updatedAt: now,
  };
}

/**
 * `tasks` with the agents `ids` on `bound` alone: an agent works on one task
 * at a time, so each leaves every other open task, its member there with it.
 */
export function withAgentsOn(
  tasks: readonly Task[],
  bound: Task,
  ids: ReadonlySet<AgentId>,
  now: number,
): readonly Task[] {
  return tasks.map((one) =>
    one.id === bound.id
      ? bound
      : one.agents
          .filter(({ agentId }) => ids.has(agentId))
          .reduce((next, { agentId }) => unbindAgent(next, agentId, now), one),
  );
}

/**
 * Where an open Agent runs, and on which model: what its record keeps of it
 * that the Agent itself does not hold.
 */
export type TaskAgentPlace = Pick<TaskAgent, "model" | "branch"> &
  Required<Pick<TaskAgent, "machine" | "folder">>;

/**
 * `task` with its stopped agent `agentId` recorded as running `session`, a
 * session its CLI no longer keeps (`TaskAgent.sessionGone`). The same task
 * when no entry of it is that agent on that session, or it says so already.
 */
export function withSessionGone(
  task: Task,
  agentId: AgentId,
  session: SessionId,
): Task {
  let moved = false;
  const agents = task.agents.map((entry) => {
    if (
      entry.agentId !== agentId ||
      lastSession(entry) !== session ||
      entry.sessionGone === session
    )
      return entry;
    moved = true;
    return { ...entry, sessionGone: session };
  });
  return moved ? { ...task, agents } : task;
}

/**
 * `task` with its stopped agent `agentId`'s folder recorded as found
 * (`TaskAgent.folderGone`): `gone`, a folder that is a file or of no one
 * clone, or undefined, a folder that serves. Only an entry that ran in
 * that folder takes it. The same task when nothing moved.
 */
export function withFolderGone(
  task: Task,
  agentId: AgentId,
  folder: string,
  gone: FolderObstacle | undefined,
): Task {
  let moved = false;
  const agents = task.agents.map((entry) => {
    if (
      entry.agentId !== agentId ||
      !ranIn(entry, { machine: machineRanOn(entry), root: folder }) ||
      sameJson(entry.folderGone, gone)
    )
      return entry;
    moved = true;
    const { folderGone: _was, ...rest } = entry;
    return gone === undefined ? rest : { ...rest, folderGone: gone };
  });
  return moved ? { ...task, agents } : task;
}

/**
 * `entry` brought up to date with what is seen of it now (`live`, under its
 * id or continuing one of its sessions, at `place`), or marked stopped when it
 * is not seen; the same entry when nothing moved.
 */
export function observedAgent(
  entry: TaskAgent,
  live: Agent | undefined,
  place: (agent: Agent) => TaskAgentPlace,
  now: number,
): TaskAgent {
  if (live === undefined)
    return entry.stoppedAt !== undefined ? entry : { ...entry, stoppedAt: now };
  const sessions =
    live.session === undefined
      ? entry.sessions
      : [
          ...entry.sessions.filter((one) => one !== live.session),
          live.session,
        ].slice(-TASK_SESSIONS_MAX);
  const { model, machine, folder, branch } = place(live);
  const runs = live.reading.runs ?? entry.runs;
  const next: TaskAgent = {
    agentId: live.id,
    name: live.name,
    ...(live.named ? { named: true } : {}),
    profileId: live.profile.id,
    kind: live.profile.kind,
    ...(model === undefined ? {} : { model }),
    // A session that has not said yet (just resumed) keeps what it last said.
    ...(runs === undefined ? {} : { runs }),
    presentation: live.presentation,
    machine,
    folder,
    ...(branch === undefined ? {} : { branch }),
    sessions,
    ...ranAs(entry, live.id),
    boundAt: entry.boundAt,
    seenAt: entry.seenAt ?? now,
    ...(entry.workedAt === undefined ? {} : { workedAt: entry.workedAt }),
    ...(entry.directTalk === undefined ? {} : { directTalk: entry.directTalk }),
  };
  const same =
    sameJson({ ...entry, seenAt: 0 }, { ...next, seenAt: 0 }) &&
    entry.seenAt !== undefined &&
    now - entry.seenAt < HOUR_MS;
  return same ? entry : { ...next, seenAt: now };
}

/**
 * `task` with each of its agents' records as seen now (`seenOf`: the open
 * Agent it is now, if any), and those that stopped with a session to ask
 * their CLI about. The same task when nothing moved.
 */
export function observedTask(
  task: Task,
  seenOf: (entry: TaskAgent) => Agent | undefined,
  place: (agent: Agent) => TaskAgentPlace,
  now: number,
): { readonly task: Task; readonly stopped: readonly TaskAgent[] } {
  const agents = task.agents.map((entry) =>
    observedAgent(entry, seenOf(entry), place, now),
  );
  if (agents.every((one, at) => one === task.agents[at]))
    return { task, stopped: [] };
  const stopped = agents.filter(
    (one, at) =>
      task.agents[at]!.stoppedAt === undefined &&
      one.stoppedAt !== undefined &&
      one.sessions.length > 0,
  );
  // The member follows its record to the agent going on with it.
  const at = task.agents.findIndex((one) => one.agentId === task.member);
  const member = at < 0 ? undefined : agents[at]!.agentId;
  // Resumed under a new id twice over: one entry per conversation.
  const unique = agents.filter(
    (one, index) =>
      agents.findIndex((other) => other.agentId === one.agentId) === index,
  );
  const { member: _was, ...rest } = task;
  return {
    task: withoutSuperseded({
      ...rest,
      agents: unique,
      ...(member === undefined ? {} : { member }),
    }),
    stopped,
  };
}

/** Why task `task` has no agent to bring back or speak to, and what gives it one: no member is recorded (`memberAgentOf`). */
export function noMemberText(task: Task): string {
  const mark = taskMark(task.id);
  const start = `始めてください (agent new --task ${String(task.id)} … / issue assign … --task ${String(task.id)})`;
  return task.agents.length === 0
    ? `${mark} にはエージェントがいません。${start}。`
    : `${mark} には担当がいません。前のエージェントを id で再開すると担当になります (agent resume <agent>: ${task.agents.map((one) => `${shortId(one.agentId)} ${one.name}`).join(", ")})。新しいエージェントに任せるなら、${start}。`;
}

/** The entry of one that goes on: nothing said of its having stopped. */
function goingAgain({
  stoppedAt: _stopped,
  sessionGone: _gone,
  folderGone: _folder,
  ...entry
}: TaskAgent): TaskAgent {
  return entry;
}
