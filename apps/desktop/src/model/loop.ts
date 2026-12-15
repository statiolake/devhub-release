/**
 * The loop's decision for one task (`docs/orchestrator.md`, "The loop"):
 * the task's facts in, what the pass does for it out. Pure: the service
 * reads the facts (`OrchestratorService.#pass`), asks `loopStep` for each
 * open task in the plan order, and carries the actions out — a member's
 * run or a leader turn through `run_background`, a send, a bug report.
 *
 * ```
 * for task in order_by_priority(tasks):
 *     if a terminal agent is bound: the person's answer to a leader turn, nothing else
 *     if task.instruction: send(task)       # the master's words: even while it works, gated, in off, and in direct talk (the person's)
 *     if task.escalation_answer and no leader turn: answer(task)   # a leader turn, in direct talk too
 *     if the person talks with its member directly: continue      # nothing else reaches anyone
 *     if its member's question is due, no leader turn and not off: ask(task)   # its own leader turn
 *     match judge(task):                    # the one task-level judgment
 *         active or off: continue           # someone works on it: nothing is told
 *         escalated: screen it if due; continue   # it waits for the master (an escalation, a bug report)
 *         quiescent:                        # nobody touches it
 *             tell(task.event_in_flight, its next rung)   # member, leader, or the master's bug report
 * ```
 *
 * The one judgment (`judge`, "Active and quiescent"): a task is **active**
 * while anyone works on it — its member's run, a leader delivery naming it
 * (running, waiting for a fork, or failed and held), the master's words
 * not yet carried — and nothing is told about it then, nor while the
 * person talks with its member (`direct`) or the mode leaves it alone
 * (`left`: off, a terminal bound). Quiescent, an escalation open on it or
 * a bug report (`escalated`) waits for the master; only then does
 * a standing condition reach anyone, one event at a time
 * (`model/standing.ts`, `eventInFlight`). No clock is part of it.
 *
 * The loop's own conditions (`loopConditions`) are read off the same
 * facts: a task with no member that needs one has `start_member`, a task
 * with a member nobody moves `no_progress`; the service records them on
 * the ledger like every event.
 */

import type { Rung } from "./standing.js";
import { leftAlone, type WaitReason } from "./taskState.js";

/** Who the task's member is, as the loop reaches it ("The task's member"). */
export type LoopMember =
  /** Its agent is open: a send reaches it (a sleeping CLI is woken). */
  | "live"
  /** Its agent is closed, and its session can be resumed (`agent resume`). */
  | "resumable"
  /** No member: none bound, or none that can be reached. */
  | "none"
  /**
   * Its agent is open and not followed (`holderOf`: a GUI agent not
   * managed, or of a kind not followed): nothing goes to it, and no member
   * is asked for, until it is followed, closed or unbound.
   */
  | "unfollowed"
  /**
   * Its agent is closed while the open agents' sessions are not read yet
   * (a launch, before the first save): whether one goes on with its session
   * is not known. Nothing goes to it, and nothing is resumed or asked for.
   */
  | "sessionsNotRead";

/** One open task's facts, read off one moment. */
export interface LoopTask {
  readonly id: number;
  /**
   * Why it is held: off (the mode, not pinned), or gated (a predecessor or
   * gate before it, its workflow state); absent when it is not.
   */
  readonly waitReason?: WaitReason | undefined;
  /**
   * The person talks with its member directly (`TaskAgent.directTalk`):
   * nothing reaches anyone about it but the person's own words — their
   * instruction to the member, their answer to the leader; every other
   * field stays until they are done.
   */
  readonly direct?: boolean;
  /** Words for the member wait on it (the person's, the leader's, or DevHub's). */
  readonly instruction: boolean;
  /** The person's words are among them: they go even in direct talk. */
  readonly personWords?: boolean;
  /** The person's answer to its escalation waits for the leader. */
  readonly answer: boolean;
  /**
   * Its member's CLI waits on a question, and its `question` notice is
   * due (`model/notices.ts`): not with a leader now, not on the board.
   */
  readonly question?: boolean;
  /**
   * The next rung of its event in flight (`eventInFlight`): whom DevHub
   * tells now when it is quiescent; absent when nothing stands for it.
   */
  readonly event?: Rung | undefined;
  /**
   * An escalation of it waits for the leader's screening turn, and its
   * `screening` notice is due (`model/notices.ts`): given once, retried
   * once; still without a verdict, the master's bug report.
   */
  readonly screening: boolean;
  /**
   * An escalation is open on it — shown on the board, waiting for the
   * leader's screening (`screening` too), or a draft — or its member's
   * CLI waits on the person (a prompt or a question): whoever raised it,
   * DevHub included — or a bug report stands on it (`forMaster`:
   * blocking, its error state; separate, on its own task). The quiescent
   * task waits for the master then: nothing is told about it but the
   * escalation's own screening.
   */
  readonly escalated: boolean;
  readonly member: LoopMember;
  /** A member's run: its agent at work, or a run accepted for it. */
  readonly memberWorking: boolean;
  /** A leader turn about it: running, or accepted and waiting. */
  readonly leaderWorking: boolean;
}

/** How a member is reached: a send to its open agent, or its resume. */
export type MemberVia = "send" | "resume";

export type LoopAction =
  /** The instruction into the member's conversation (even while it works). */
  | {
      readonly kind: "instruct";
      readonly task: number;
      readonly via: MemberVia;
    }
  /** The person's answer to the leader: a leader turn about the task. */
  | { readonly kind: "answer"; readonly task: number }
  /**
   * Its event in flight told on `rung`: the member (a member's run;
   * `gated`: the task is not due yet, and its member is told so), the
   * leader (a leader turn), or the master (a blocking bug report).
   */
  | {
      readonly kind: "tell";
      readonly task: number;
      readonly rung: Rung;
      readonly via: MemberVia;
      readonly gated: boolean;
    }
  /** Its escalation to the leader's screening turn. */
  | { readonly kind: "screen"; readonly task: number }
  /** Its member's question to a leader turn of its own. */
  | { readonly kind: "question"; readonly task: number };

/**
 * The one task-level judgment ("Active and quiescent"): whether anything
 * about the task may be told to anyone now.
 *
 * - `direct`: the person talks with its member — nothing reaches anyone
 *   (#173) but the person's own words.
 * - `active`: anyone works on it — its member's run (a turn, words on
 *   their way, a start or resume in flight), a leader delivery naming it
 *   (running, waiting, failed and held), or the master's words not yet
 *   carried (an answer for the leader; an instruction for a member it
 *   reaches). From the master's answer to the moment nobody touches the
 *   task is one stretch: nothing cuts into it.
 * - `left`: the loop leaves it alone (off, not pinned; a terminal bound):
 *   observed and recorded, never told.
 * - `escalated`: quiescent, and an escalation is open on it (or its
 *   member's CLI waits on the person): it waits for the master.
 * - `quiescent`: nobody touches it — its standing conditions are told.
 *
 * No clock: an answer in flight is simply active.
 */
export type Judgment = "direct" | "active" | "left" | "escalated" | "quiescent";

/** The facts the judgment reads (`judge`). */
export type JudgmentFacts = Pick<
  LoopTask,
  | "waitReason"
  | "direct"
  | "instruction"
  | "answer"
  | "escalated"
  | "member"
  | "memberWorking"
  | "leaderWorking"
>;

/** The one task-level judgment (`Judgment`), for every telling there is. */
export function judge(task: JudgmentFacts): Judgment {
  if (task.direct === true) return "direct";
  if (
    task.memberWorking ||
    task.leaderWorking ||
    task.answer ||
    (task.instruction &&
      (task.member === "live" || task.member === "resumable"))
  )
    return "active";
  if (leftAlone(task.waitReason)) return "left";
  if (task.escalated) return "escalated";
  return "quiescent";
}

/** What one pass does for one task. */
export function loopStep(task: LoopTask): readonly LoopAction[] {
  // Nothing goes to a terminal agent, not even words for it: what it does
  // with them, nobody reads. The person's answer about the task still goes
  // to a leader turn, as every answer does (the leader acts on it: the
  // person, a GUI agent, the plan).
  if (task.waitReason?.kind === "unreadable")
    return task.answer && !task.leaderWorking
      ? [{ kind: "answer", task: task.id }]
      : [];
  const off = task.waitReason?.kind === "off";
  const gated = task.waitReason !== undefined && !off;
  const id = task.id;
  const actions: LoopAction[] = [];
  let member = task.memberWorking;
  let leader = task.leaderWorking;
  // The words for the member go even while it works, gated, and in off —
  // in direct talk only with the person's among them: the master's words
  // are no event, and never held (the leader's and DevHub's alone wait for
  // the talk to end).
  if (task.instruction && (task.direct !== true || task.personWords === true)) {
    if (task.member === "live") {
      actions.push({ kind: "instruct", task: id, via: "send" });
      member = true;
    } else if (!member && !leader && task.member === "resumable") {
      actions.push({ kind: "instruct", task: id, via: "resume" });
      member = true;
    }
  }
  // The person's answer goes to the leader, even while the member works
  // and in direct talk.
  if (task.answer && !leader) {
    actions.push({ kind: "answer", task: id });
    leader = true;
  }
  // Its cards not read yet: only the person's words go (above). DevHub's
  // own — a question's turn, a notice, a screening, news for the member, a
  // nag — wait until they are read: what holds the task is not known, and
  // nothing may be said of it meanwhile.
  if (
    task.waitReason?.kind === "cards" &&
    task.waitReason.cards.kind === "unknown"
  )
    return actions;
  // Direct talk: nothing but the person's words reaches anyone (#173).
  if (task.direct === true) return actions;
  // Its member's question goes to the leader first, gated or not; not in
  // off. A request of the member's, not an event: a leader turn about the
  // task, and what else is for it waits.
  if (task.question === true && !leader && !off) {
    actions.push({ kind: "question", task: id });
    leader = true;
  }
  const now = judge({
    ...task,
    instruction: false,
    answer: false,
    memberWorking: member,
    leaderWorking: leader,
  });
  // Someone works on it, or the mode leaves it alone: nothing is told.
  if (now === "active" || now === "left") return actions;
  // An escalation open: it waits for the master, but for its own screening.
  if (task.screening) {
    actions.push({ kind: "screen", task: id });
    return actions;
  }
  if (now === "escalated") return actions;
  // Quiescent: its event in flight, on its next rung. A member's event
  // reaches a member it can (`eventInFlight` takes the leader's first
  // when it cannot).
  if (task.event === undefined) return actions;
  if (
    task.event === "member" &&
    task.member !== "live" &&
    task.member !== "resumable"
  )
    return actions;
  actions.push({
    kind: "tell",
    task: id,
    rung: task.event,
    via: task.member === "live" ? "send" : "resume",
    gated,
  });
  return actions;
}

/**
 * The facts the loop's own conditions are read off (`loopConditions`).
 * `held`: what holds the task past the mode (`WaitReason`, never `off`):
 * the mode, direct talk and an open escalation only stop the telling
 * (`judge`), never the condition.
 */
export type LoopNoticeFacts = Pick<LoopTask, "member" | "memberWorking"> & {
  /**
   * Its member's turn ended with background work still listed
   * (`MemberState.background`): the illegal-waiting watch's, every
   * `WAIT_CHECK_MS`, not `no_progress`.
   */
  readonly memberBackground?: boolean;
  readonly held?: Exclude<WaitReason, { kind: "off" }> | undefined;
};

/**
 * Whether the loop's own conditions can be read now: not while its member
 * is not read yet (`sessionsNotRead`) or its cards are not (`unknown`). A
 * row of them already standing is then kept as it is, neither cleared nor
 * told.
 */
export function loopReads(
  task: Pick<LoopNoticeFacts, "held" | "member">,
): boolean {
  return (
    task.member !== "sessionsNotRead" &&
    !(task.held?.kind === "cards" && task.held.cards.kind === "unknown")
  );
}

/**
 * The loop's own condition for a task (`docs/orchestrator.md`, "Who is
 * told first"): no member while one is needed (`start_member`, the
 * leader's), or a member nobody moves (`no_progress`, the member's: its
 * marks the task's fingerprint, so a move is another event; not while it
 * left background work running: the illegal-waiting watch judges that,
 * `memberBackground`). None with a
 * terminal agent, an unfollowed one, or held (a gate only stops
 * `no_progress`; a gated task with no member is not given one); none
 * known while it cannot be read (`loopReads`). Whether it is told is the
 * judgment's (`judge`).
 */
export function loopConditions(
  task: LoopNoticeFacts,
): "start_member" | "no_progress" | undefined {
  if (!loopReads(task) || task.held !== undefined) return undefined;
  if (task.member === "unfollowed") return undefined;
  if (task.memberWorking) return undefined;
  if (task.member !== "none" && task.memberBackground === true)
    return undefined;
  // A start already accepted or on its way is the member coming: asking
  // again starts a second one (`memberWorking`, above).
  return task.member === "none" ? "start_member" : "no_progress";
}
