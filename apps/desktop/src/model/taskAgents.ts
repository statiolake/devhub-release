/**
 * The Agents of a task, on its record: bound to it, succeeded, let go, which
 * is its main one, and what is kept of each to bring it back. Where an Agent
 * of a record stands now, off the open ones, is `taskPresence.ts`.
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import { taskMark } from "./orchestrationIds.js";
import { Refusal } from "./refusal.js";
import { shortId } from "./idNames.js";
import { folderKey } from "./location.js";
import { type MachineId, THIS_MACHINE } from "./machineId.js";
import type { AgentPresentation } from "./agentProfile.js";
import type { Agent } from "./agent.js";
import type { SessionId, AgentId } from "./ids.js";
import type { SessionRuns } from "./conversation.js";
import type { FolderObstacle } from "./resumeObstacle.js";
import { type Task, openOnly, refuse } from "./tasks.js";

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
  readonly profileId?: string;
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
   * leader is shown of each agent when it chooses the primary.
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
 * never its primary (`primary`), which stays while it is the primary.
 */
function keptAgents(
  agents: readonly TaskAgent[],
  primary: AgentId | undefined,
): readonly TaskAgent[] {
  let over = agents.length - TASK_AGENTS_MAX;
  if (over <= 0) return agents;
  return agents.filter((one) => {
    if (over <= 0 || one.agentId === primary) return true;
    over -= 1;
    return false;
  });
}

/** How an agent is bound to a task: its primary member, or a secondary one. */
export type TaskRole = "primary" | "secondary";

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
      (entry) => entry.agentId === agentId || entry.sessions.at(-1) === session,
    )
    .flatMap((entry) => [...(entry.ranAs ?? []), entry.agentId]);
  return [...new Set(ids)].filter((id) => id !== agentId);
}

/** Refused: more than one agent bound as a task's primary at once (`Task.primary`). */
export function onePrimary(agents: readonly unknown[], role: TaskRole): void {
  if (role === "primary" && agents.length !== 1)
    throw new Refusal(
      "task bind --primary に付けるエージェントは 1 体です (タスクの主担当は 1 体)。ほかは --secondary で付けてください。",
    );
}

/**
 * An agent bound (or bound again: its entry is brought to the end) as
 * `role`: `primary` makes it the task's primary (`Task.primary`; the one
 * before stays, secondary), `secondary` leaves the primary as it is —
 * none included. Never chosen for the caller (the CLI requires the role).
 */
export function bindAgent(
  task: Task,
  agent: { readonly agentId: AgentId; readonly name: string },
  now: number,
  role: TaskRole,
): Task {
  openOnly(task);
  const earlier = task.agents.find((one) => one.agentId === agent.agentId);
  const entry: TaskAgent = earlier ?? {
    agentId: agent.agentId,
    name: agent.name,
    sessions: [],
    boundAt: now,
  };
  const {
    stoppedAt: _stopped,
    sessionGone: _gone,
    folderGone: _folder,
    ...live
  } = entry;
  const { primary: was, ...open } = task;
  const primary = role === "primary" ? agent.agentId : was;
  return {
    ...open,
    agents: keptAgents(
      [...task.agents.filter((one) => one.agentId !== agent.agentId), live],
      primary,
    ),
    ...(primary === undefined ? {} : { primary }),
    updatedAt: now,
  };
}

/**
 * The agent `agentId` going on with the conversation of the task's entry
 * `was` (`agent resume`, a switch of model or profile): the same agent
 * under a new id — the entry takes the new id in its place, its sessions,
 * its history and its role kept (the primary stays the primary), never
 * an entry beside the old one. The same as `bindAgent` (secondary) when
 * `was` is no entry of the task.
 */
export function succeedAgent(
  task: Task,
  was: string,
  agent: { readonly agentId: AgentId; readonly name: string },
  now: number,
): Task {
  openOnly(task);
  const old = task.agents.find((one) => one.agentId === was);
  if (old === undefined) return bindAgent(task, agent, now, "secondary");
  const {
    stoppedAt: _stopped,
    sessionGone: _gone,
    folderGone: _folder,
    ...kept
  } = old;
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
    ...(task.primary === was ? { primary: agent.agentId } : {}),
    updatedAt: now,
  };
}

/**
 * `task primary T <agent>`: `agentId`, one of its agents, made its primary
 * (the one before stays, secondary). Refused for one not bound to it,
 * saying which are.
 */
export function choosePrimary(task: Task, agentId: AgentId, now: number): Task {
  openOnly(task);
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(
      `エージェント ${agentId} は ${taskMark(task.id)} に付いていません。タスクのエージェント: ${
        task.agents.length === 0
          ? "なし (agent new --task " +
            String(task.id) +
            " --primary … で始めてください)"
          : task.agents
              .map((one) => `${shortId(one.agentId)} (${one.name})`)
              .join(", ")
      }。`,
    );
  if (task.primary === agentId) return task;
  return { ...task, primary: agentId, updatedAt: now };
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
  let primary = task.primary;
  const ids = new Map<AgentId, readonly AgentId[]>();
  const agents = task.agents.filter((one, at) => {
    const last = one.sessions.at(-1);
    if (one.stoppedAt === undefined || last === undefined) return true;
    const later = task.agents
      .slice(at + 1)
      .find(
        (other) =>
          other.agentId !== one.agentId && other.sessions.includes(last),
      );
    if (later === undefined) return true;
    if (primary === one.agentId) primary = later.agentId;
    ids.set(later.agentId, [
      ...(ids.get(later.agentId) ?? []),
      ...(one.ranAs ?? []),
      ...(ids.get(one.agentId) ?? []),
      one.agentId,
    ]);
    return false;
  });
  if (agents.length === task.agents.length) return task;
  const { primary: _was, ...rest } = task;
  return {
    ...rest,
    agents: agents.map((one) => ({
      ...one,
      ...ranAs(one, one.agentId, ids.get(one.agentId)),
    })),
    ...(primary === undefined ? {} : { primary }),
  };
}

/** The machine `agent` ran on: this one, where its record names none. */
export function machineRanOn(agent: Pick<TaskAgent, "machine">): MachineId {
  return agent.machine ?? THIS_MACHINE;
}

/** Whether `agent` ran in the Workspace on `folder` of `machine`. */
export function ranIn(
  agent: TaskAgent,
  machine: MachineId,
  folder: string,
): boolean {
  return (
    agent.folder !== undefined &&
    folderKey(machineRanOn(agent), agent.folder) === folderKey(machine, folder)
  );
}

/** The task's primary member and the others bound to it (`primaryOf`). */
export interface TaskAgentPick {
  readonly agent: TaskAgent;
  /** The task's other agents among those it chose from, latest first. */
  readonly others: readonly TaskAgent[];
}

/**
 * The one agent a task names when its member is wanted (`agent resume %T`,
 * `agent send %T`, its events, the master's words, a stall's nudge): its
 * primary (`Task.primary`), never another — none recorded is none.
 * `among` narrows it (the ones open now, for a message): a primary it
 * does not allow is none. Undefined: no primary, or not allowed.
 */
export function primaryOf(
  task: Task,
  among: (agent: TaskAgent) => boolean = () => true,
): TaskAgentPick | undefined {
  const agent = task.agents.find((one) => one.agentId === task.primary);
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
  const entry = task.agents.find((one) => one.agentId === agentId);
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
  if (!task.agents.some((one) => one.agentId === agentId)) return task;
  return {
    ...task,
    agents: task.agents.map((one) =>
      one.agentId === agentId ? { ...one, workedAt: now } : one,
    ),
  };
}

/**
 * The agent taken off the task; the primary taken off leaves none (never
 * another chosen for the leader: `start_member` asks it).
 */
export function unbindAgent(task: Task, agentId: AgentId, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(
      `エージェント ${agentId} は ${taskMark(task.id)} に付いていません。`,
    );
  const { primary, ...rest } = task;
  return {
    ...rest,
    agents: task.agents.filter((one) => one.agentId !== agentId),
    ...(primary === undefined || primary === agentId ? {} : { primary }),
    updatedAt: now,
  };
}

/**
 * Where an open Agent runs, and on which model: what its record keeps of it
 * that the Agent itself does not hold.
 */
export interface TaskAgentPlace {
  /** The model it was given over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  readonly machine: MachineId;
  readonly folder: string;
  readonly branch?: string;
}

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
      entry.sessions.at(-1) !== session ||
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
      !ranIn(entry, machineRanOn(entry), folder) ||
      JSON.stringify(entry.folderGone) === JSON.stringify(gone)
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
    JSON.stringify({ ...entry, seenAt: 0 }) ===
      JSON.stringify({ ...next, seenAt: 0 }) &&
    entry.seenAt !== undefined &&
    now - entry.seenAt < 60 * 60_000;
  return same ? entry : { ...next, seenAt: now };
}
