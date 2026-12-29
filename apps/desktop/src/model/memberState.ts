/**
 * A task's member as one moment shows it: the one function (`memberStateOf`)
 * that every reader of "is it working", "does it wait on the person" and
 * "is its question queued" reads — the task's state (`taskStateOf`), the
 * `no_progress` exemption, the handover's "seen", the limiter's
 * busy tasks and the wire. Pure: it reads the task's Agents as they are now, nothing
 * kept from an earlier pass.
 */

import { limitStopOf } from "./agentReading.js";
import type { Agent } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";
import { beingClosed } from "./close.js";

/** An Agent's status in a word, as the orchestrator is told it. */
export type StatusTold = AgentStatus | "closing";

export function statusTold(agent: Agent): StatusTold {
  return beingClosed(agent) ? "closing" : agent.workStatus;
}

/**
 * Its conversation stands stopped, waiting on someone: by a failure
 * (`AgentStop`) or at a usage limit. Neither at work nor at its prompt:
 * words queued for it go nowhere until it gets going again, so they are
 * not work (`agentWorks`), and its task holds no slot.
 */
export function stoppedOn(agent: Agent): boolean {
  return agent.stop !== undefined || limitStopOf(agent.reading) !== undefined;
}

/**
 * How long words of DevHub's may wait for an Agent though nothing they wait
 * for goes on (`AgentInjection.silentSince`): 10 minutes — a CLI that says
 * nothing (no result, no echo) for longer is not working. A refused key ends
 * in about three minutes, well inside it.
 */
export const SILENT_TURN_MS = 10 * 60_000;

/** This computer's network, as whoever watches it last read it. */
export interface NetworkRead {
  readonly away: boolean;
  /** When it last came back; undefined: it has not been away. */
  readonly backAt: number | undefined;
}

/**
 * Since when, once words that have waited since `since` (undefined: none do)
 * have waited too long at `now` (`SILENT_TURN_MS`): the later of that and the
 * network's return, for while it is away a CLI can take nothing, and its
 * silence is nobody's.
 */
export function silentTooLong(
  since: number | undefined,
  { away, backAt }: NetworkRead,
  now: number,
): number | undefined {
  if (since === undefined || away) return undefined;
  const from = Math.max(since, backAt ?? since);
  return now - from >= SILENT_TURN_MS ? from : undefined;
}

/** Why a member reads as working: DevHub's run, a head read, a turn, or words queued for an agent. */
export type WorkingWhy = "run" | "head" | "turn" | "queued";

export interface MemberState {
  /** Every reason it works now; empty: none. */
  readonly working: ReadonlySet<WorkingWhy>;
  /** Whether an agent of it waits on the person. */
  readonly asks: { readonly prompt: boolean; readonly question: boolean };
  /**
   * What it asks is the person's to answer now: a permission prompt in every
   * mode, a question but in off, where it is queued.
   */
  readonly waits: boolean;
}

/** Its CLI waits on the person: a permission prompt, or a question. */
export function agentWaitsOnPerson(agent: Agent): boolean {
  return agent.permission !== undefined || agent.question !== undefined;
}

/**
 * Nothing of it can be work: stopped, on its way out, on upkeep, or before
 * its CLI's prompt or question.
 */
function cannotWork(agent: Agent): boolean {
  return (
    stoppedOn(agent) ||
    beingClosed(agent) ||
    agent.turnFor === "upkeep" ||
    agentWaitsOnPerson(agent)
  );
}

/**
 * A turn of work runs in it: `agentWorks`, less the words only queued for it.
 * By its status, not by where its conversation stands, for that says it of
 * more: of an Agent in a terminal, of one its machine was not asked about this
 * round (its status is the last one read), and of one DevHub is about to
 * speak to between two turns.
 */
export function agentTurnRuns(agent: Agent): boolean {
  return agent.status === "working" && !cannotWork(agent);
}

/**
 * An agent at work, as `is_working()` counts it: a turn running (or words
 * on their way to it), not being closed, not an upkeep turn, not stopped on
 * its CLI's prompt or question — even with words queued behind it.
 * Background tasks alone (a dev server left running) are not work
 * (`agentHoldsBackground`). The one per-agent definition.
 */
export function agentWorks(agent: Agent): boolean {
  return agentTurnRuns(agent) || (agent.sending && !cannotWork(agent));
}

/**
 * An agent whose turn has ended with something it started still listed (a
 * shell, a subagent, a watcher: the `background` status), not being closed,
 * not stopped and not waiting on the person. Not work (`agentWorks`), and
 * not nothing either: whether that background work moves the task cannot
 * be read off the status, so the loop does not say `no_progress` of it
 * and the illegal-waiting watch looks at it (`agentWatched`).
 */
export function agentHoldsBackground(agent: Agent): boolean {
  return agent.status === "background" && !cannotWork(agent);
}

/**
 * The agents the illegal-waiting watch judges (`waitWatch.ts`): a turn in
 * progress, or an ended turn that left background work.
 */
export function agentWatched(agent: Agent): boolean {
  return agentWorks(agent) || agentHoldsBackground(agent);
}

/**
 * An agent running, as an escalation on its task reads it
 * (docs/orchestrator.md, "Escalations and running members"): a turn of
 * work (`agentWorks`; words merely queued are not one yet), not silent on
 * DevHub's words (a turn stuck so is a blocking trouble, `OrchestratorService`).
 */
export function agentRuns(agent: Agent): boolean {
  return (
    agentTurnRuns(agent) && agent.reading.injection.silentSince === undefined
  );
}

/**
 * An agent about to run: words are on their way to it, and it is neither
 * silent on them (stuck, not about to run) nor stopped. One on upkeep, or
 * before its CLI's prompt, takes them after that, so it is more than
 * `agentWorks` counts, which is of now.
 */
export function agentToRun(agent: Agent): boolean {
  return (
    agent.sending &&
    agent.reading.injection.silentSince === undefined &&
    !stoppedOn(agent)
  );
}

/**
 * An agent stopped, as a draft escalation it raised reads it: no turn of
 * work, no words on their way to it, not on its CLI's prompt or question
 * (waiting on the person is not stopping), and read (`unknown`: not yet).
 */
export function agentStopped(agent: Agent): boolean {
  return (
    !agentWorks(agent) &&
    !agentWaitsOnPerson(agent) &&
    agent.workStatus !== "unknown"
  );
}

/** How an agent is at work: a turn, or words queued for one. */
type AtWork = Extract<WorkingWhy, "turn" | "queued">;

/** How `agents` are at work now: a turn, or words queued for one. */
export function workOf(agents: readonly Agent[]): Set<AtWork> {
  const work = new Set<AtWork>();
  for (const agent of agents) {
    if (agentTurnRuns(agent)) work.add("turn");
    else if (agentWorks(agent)) work.add("queued");
  }
  return work;
}

/** Whether one of `agents` waits on the person now: on a permission, on an answer. */
export function asksOf(agents: readonly Agent[]): MemberState["asks"] {
  return {
    prompt: agents.some((one) => one.permission !== undefined),
    question: agents.some((one) => one.question !== undefined),
  };
}

/**
 * The member of a task whose open GUI agents are `agents` (every one its
 * records name). `own`: what no Agent shows, DevHub's part in it.
 */
export function memberStateOf(
  agents: readonly Agent[],
  own: {
    /**
     * A member's run DevHub decided: accepted, started or handed over
     * (`MemberRuns`), or words on their way. No work while an agent of the
     * task waits on the person: the words are behind its prompt.
     */
    readonly runs: boolean;
    /** A turn's end is being read (its commits: `CardHeads.readHead`). */
    readonly headRead: boolean;
    /** The mode leaves the task alone (`isOff`). */
    readonly off: boolean;
    /**
     * The task waits on someone (`Members.waitsOnPerson`, what the slots
     * read). Nothing of it is work then: a run accepted for it, words handed
     * over or queued go nowhere until the member gets going again, so the
     * task is never 処理中 while it stands.
     */
    readonly stands: boolean;
  },
): MemberState {
  const asks = asksOf(agents);
  const waits = asks.prompt || (asks.question && !own.off);
  const working = new Set<WorkingWhy>();
  if (!own.stands) {
    // Words sent to it while it waits are behind its prompt: nothing takes
    // them until it is answered.
    if (own.runs && !waits) working.add("run");
    if (own.headRead) working.add("head");
    for (const how of workOf(agents)) working.add(how);
  }
  return { working, asks, waits };
}
