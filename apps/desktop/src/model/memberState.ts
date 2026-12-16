/**
 * A task's member as one moment shows it: the one function (`memberStateOf`)
 * that every reader of "is it working", "does it wait on the person" and
 * "is its question queued" reads — the task's state (`taskStateOf`), the
 * `no_progress` exemption, the handover's "seen", the limiter's
 * busy tasks and the wire. Pure: its input is one moment's facts, nothing
 * kept from an earlier pass; the mode is read in one place (`off`).
 */

import { isMaintenanceTurn, type Transcript } from "./conversation.js";

/** An open GUI agent a record of the task takes, as the roster shows it. */
export interface MemberAgent {
  readonly status: string;
  /** Words queued for it, not taken by its CLI yet (`AgentInjection.queued`). */
  readonly sending?: boolean;
  readonly stopping: boolean;
  /** Its turn running is upkeep, not work. */
  readonly maintenance?: boolean;
  /** Its CLI waits on a permission prompt. */
  readonly permission?: unknown;
  /** Its CLI asks a question through its question tool. */
  readonly question?: unknown;
  /**
   * How long a message DevHub wrote has waited untaken with no turn open
   * and nothing new in the conversation (`writtenSilentSince`), as the
   * reader's clock reads it now; absent: none waits so.
   */
  readonly quietFor?: number;
  /** Its conversation stands stopped by a failure (`AgentStop`). */
  readonly stop?: unknown;
  /** Its conversation stands stopped at a usage limit (`AgentLimitStop`). */
  readonly limitStop?: unknown;
}

/**
 * Its conversation stands stopped, waiting on someone: by a failure
 * (`AgentStop`) or at a usage limit. Neither at work nor at its prompt:
 * words queued for it go nowhere until it gets going again, so they are
 * not work (`agentWorks`), and its task holds no slot.
 */
export function stoppedOn(agent: MemberAgent): boolean {
  return agent.stop !== undefined || agent.limitStop !== undefined;
}

/**
 * The clock of a written message (the note's I3, its written part), kept
 * by the conversation across its events: since when a message DevHub wrote
 * has waited untaken (`Transcript.sending`) while no turn is open
 * (`turnOpen`: a long tool call is a turn at work), no upkeep turn runs,
 * and the entries have not changed — reset to `now` whenever they do.
 * Undefined while nothing so waits. `previous` is the value before the
 * event that made `transcript`; `grew`, whether that event changed its
 * entries.
 */
export function writtenSilentSince(
  previous: number | undefined,
  transcript: Transcript,
  grew: boolean,
  now: number,
): number | undefined {
  if (
    transcript.sending.length === 0 ||
    transcript.turnOpen ||
    isMaintenanceTurn(transcript)
  )
    return undefined;
  return previous === undefined || grew ? now : previous;
}

/**
 * How long a message DevHub wrote may wait untaken, with no turn open and
 * nothing new in the conversation (`writtenSilentSince`), before its
 * member reads stuck (`silent`): the owner's decision, 10 minutes — a CLI
 * that says nothing (no result, no echo) for longer is not working. A
 * refused key ends in about three minutes, well inside it.
 */
export const SILENT_TURN_MS = 10 * 60_000;

/** One moment's facts of a task's member. */
export interface MemberFacts {
  /** Who holds the task (`holderOf`). */
  readonly holder:
    | "terminal"
    | "live"
    | "unfollowed"
    | "resumable"
    | "sessionsNotRead"
    | "none";
  /** Every open GUI agent a record of the task names (not only its member). */
  readonly agents: readonly MemberAgent[];
  /** A member's run DevHub decided: accepted, started or handed over (`MemberRuns`), or words on their way. */
  readonly runs: boolean;
  /** A turn's end is being read (its commits: `#readHead`). */
  readonly headRead: boolean;
  /** The mode is off and the task is not pinned (`Suppression` off). */
  readonly off: boolean;
  /**
   * The task waits on someone: its member stopped at a usage limit until
   * the reset, or stopped by a failure (`waitsOnPerson` in the service,
   * what the slots read). Nothing of it is work then: a run accepted for
   * it, words handed over or queued go nowhere until the member gets
   * going again, so the task is never 処理中 while it stands.
   */
  readonly stands?: boolean;
}

/** Why a member reads as working: DevHub's run, a head read, a turn, or words queued for an agent. */
export type WorkingWhy = "run" | "head" | "turn" | "queued";

export interface MemberState {
  /**
   * First that holds: `stuck` (a terminal holds the task; a message
   * written to it has waited silent for `SILENT_TURN_MS`, so its work is
   * not believed; or its
   * member is not followed — waiting and work come before that one: nothing
   * of it is read or sent), `working`, `waiting` on
   * the person (a permission prompt, or a question while not off),
   * `queued` (a question asked while off: the owner's decision), `idle`.
   * A terminal comes before all; work comes before waiting on the person
   * (an agent that asks is not itself working; another agent of the
   * task may be).
   */
  readonly kind: "stuck" | "working" | "waiting" | "queued" | "idle";
  /** For `stuck`: what holds it. */
  readonly stuck?: "terminal" | "silent" | "unfollowed";
  /** Every reason it works now; empty: none. Read whatever `kind` is. */
  readonly working: ReadonlySet<WorkingWhy>;
  /**
   * An agent of it left background work behind an ended turn
   * (`agentHoldsBackground`): the watch's to judge, so not `no_progress`.
   * Read whatever `kind` is; it changes no `kind`.
   */
  readonly background: boolean;
  /** Whether an agent of it waits on the person; read whatever `kind` is. */
  readonly asks: { readonly prompt: boolean; readonly question: boolean };
  /**
   * A question asked while off waits queued (the owner's decision: given
   * to the leader once the mode is on), whatever `kind` is.
   */
  readonly questionQueued: boolean;
}

/** Its CLI waits on the person: a permission prompt, or a question. */
export function waitsOnPerson(agent: MemberAgent): boolean {
  return agent.permission !== undefined || agent.question !== undefined;
}

/**
 * An agent at work, as `is_working()` counts it: a turn running (or words
 * on their way to it), not stopping, not an upkeep turn, not stopped on
 * its CLI's prompt or question — even with words queued behind it.
 * Background tasks alone (a dev server left running) are not work
 * (`agentHoldsBackground`). The one per-agent definition.
 */
export function agentWorks(agent: MemberAgent): boolean {
  return (
    !stoppedOn(agent) &&
    (agent.status === "working" || agent.sending === true) &&
    !agent.stopping &&
    agent.maintenance !== true &&
    !waitsOnPerson(agent)
  );
}

/**
 * An agent whose turn has ended with something it started still listed (a
 * shell, a subagent, a watcher: the `background` status), not stopping,
 * not stopped and not waiting on the person. Not work (`agentWorks`), and
 * not nothing either: whether that background work moves the task cannot
 * be read off the status, so the loop does not say `no_progress` of it
 * and the illegal-waiting watch looks at it (`agentWatched`;
 * statiolake/devhub#261).
 */
export function agentHoldsBackground(agent: MemberAgent): boolean {
  return (
    agent.status === "background" &&
    !stoppedOn(agent) &&
    !agent.stopping &&
    agent.maintenance !== true &&
    !waitsOnPerson(agent)
  );
}

/**
 * The agents the illegal-waiting watch judges (`waitWatch.ts`): a turn in
 * progress, or an ended turn that left background work.
 */
export function agentWatched(agent: MemberAgent): boolean {
  return agentWorks(agent) || agentHoldsBackground(agent);
}

/**
 * An agent running, as an escalation on its task reads it
 * (docs/orchestrator.md, "An escalation and a running member"): a turn of
 * work (`agentWorks`; words merely queued are not one yet), not silent on
 * DevHub's words (a turn stuck so is a blocking bug report, `OrchestratorService`).
 */
export function agentRuns(
  agent: MemberAgent & { readonly silentSince?: number },
): boolean {
  return (
    agentWorks({ ...agent, sending: false }) && agent.silentSince === undefined
  );
}

/**
 * An agent stopped, as a draft escalation it raised reads it: no turn of
 * work, no words on their way to it, not on its CLI's prompt or question
 * (waiting on the person is not stopping), and read (`unknown`: not yet).
 */
export function agentStopped(agent: MemberAgent): boolean {
  return (
    !agentWorks(agent) && !waitsOnPerson(agent) && agent.status !== "unknown"
  );
}

export function memberStateOf(facts: MemberFacts): MemberState {
  const working = new Set<WorkingWhy>();
  if (facts.stands !== true) {
    if (facts.runs) working.add("run");
    if (facts.headRead) working.add("head");
    for (const agent of facts.agents) {
      if (agentWorks({ ...agent, sending: false })) working.add("turn");
      else if (agentWorks(agent)) working.add("queued");
    }
  }
  const asks = {
    prompt: facts.agents.some((one) => one.permission !== undefined),
    question: facts.agents.some((one) => one.question !== undefined),
  };
  const state = (
    kind: MemberState["kind"],
    stuck?: "terminal" | "silent" | "unfollowed",
  ): MemberState => ({
    kind,
    ...(stuck === undefined ? {} : { stuck }),
    working,
    background: facts.agents.some(agentHoldsBackground),
    asks,
    questionQueued: asks.question && facts.off,
  });
  if (facts.holder === "terminal") return state("stuck", "terminal");
  if (
    facts.agents.some(
      (one) => agentWorks(one) && (one.quietFor ?? 0) >= SILENT_TURN_MS,
    )
  )
    return state("stuck", "silent");
  if (working.size > 0) return state("working");
  if (asks.prompt || (asks.question && !facts.off)) return state("waiting");
  if (asks.question) return state("queued");
  if (facts.holder === "unfollowed") return state("stuck", "unfollowed");
  return state("idle");
}
