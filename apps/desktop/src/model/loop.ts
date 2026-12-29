/**
 * The loop's decision for one task (`docs/orchestrator.md`, "The loop"):
 * the task as it stands in, what the pass does for it out. Pure: the service
 * reads the task as it stands (`TaskMoment`), asks `loopStep` for each
 * open task in the plan order, and carries the actions out — a member's
 * run or a leader turn through `run_background`, a send, a trouble.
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
 *         escalated: screen it if due; continue   # it waits for the master (an escalation, a trouble)
 *         quiescent:                        # nobody touches it
 *             tell(task.event_in_flight, its next rung)   # member, leader, or the master's trouble
 * ```
 *
 * The one judgment (`judge`, "Active and quiescent"): a task is **active**
 * while anyone works on it — its member's run, a leader delivery naming it
 * (running, waiting for a fork, or failed and held), the master's words
 * not yet carried, the person talking with its member directly — and
 * nothing is told about it then, nor while the mode leaves it alone
 * (`left`: off, a terminal bound). Quiescent, an escalation open on it or
 * a trouble (`escalated`) waits for the master; only then does
 * a standing condition reach anyone, one event at a time
 * (`model/row.ts`, `eventInFlight`). No clock is part of it.
 *
 * The loop's own condition (`loopCondition`) is read off the same
 * reading: a task with no member that needs one has `start_member`, a task
 * with a member nobody moves `no_progress`; the service records them on
 * the ledger like every event.
 */

import { hasPersonWords } from "./tasks.js";
import { holderOf } from "./taskPresence.js";
import { nextRung, ROW_RULES, type Rung } from "./row.js";
import {
  exhausted,
  requestsDue,
  escalated,
  heldPastMode,
  holdOf,
  inDirectTalk,
  leftAlone,
  memberReached,
  memberWorks,
  type TaskMoment,
  wordsDue,
  isOff,
  eventOf,
  backgroundWatched,
  loopReads,
  heldByNone,
} from "./taskMoment.js";
import type { Hold } from "./wait.js";
import type { TaskAct } from "./failedAct.js";

/** How a member is reached: a send to its open agent, or its resume. */
export type MemberVia = "send" | "resume";

export type LoopAction =
  /** The instruction into the member's conversation (even while it works). */
  | { readonly kind: "instruct"; readonly via: MemberVia }
  /** The person's answer to the leader: a leader turn about the task. */
  | { readonly kind: "answer" }
  /**
   * Its event in flight told on `rung`: the member (a member's run;
   * `hold`: the task is not due yet, and its member is told so), the
   * leader (a leader turn), or the master (a blocking trouble).
   */
  | {
      readonly kind: "tell";
      readonly rung: Rung;
      readonly via: MemberVia;
      readonly hold?: Hold | undefined;
    }
  /** What the leader's one turn did not settle, to the person. */
  | { readonly kind: "raise" }
  /** Its escalation to the leader's screening turn. */
  | { readonly kind: "screen" }
  /** Its member's question to a leader turn of its own. */
  | { readonly kind: "question" };

/**
 * Whether `action` tells someone something of the task: a reprimand, never
 * made on a cached reading of its cards alone.
 */
export function tellsSomeone(action: LoopAction): boolean {
  return action.kind === "tell" || action.kind === "raise";
}

/** The acts `action` is made of: it is not carried out before each is due (`FailedAct.next`). */
export function actsOf(action: LoopAction): readonly TaskAct[] {
  switch (action.kind) {
    // A resume is a start: its failure is the start's (`start_failed`).
    case "instruct":
      return action.via === "send" ? ["send"] : [];
    case "tell":
      return action.rung === "leader"
        ? ["leader_turn"]
        : action.rung === "member" && action.via === "send"
          ? ["send"]
          : [];
    case "answer":
      return ["leader_turn"];
    // A question given on is an act of its own, read as each is raised.
    case "raise":
      return [];
    case "screen":
      return ["leader_turn", "screening"];
    case "question":
      return ["leader_turn", "question"];
  }
}

/**
 * The one task-level judgment ("Active and quiescent"): whether anything
 * about the task may be told to anyone now.
 *
 * - `active`: anyone works on it — its member's run (a turn, words on
 *   their way, a start or resume in flight), a leader delivery naming it
 *   (running, waiting, failed and held), the person talking with its member
 *   directly, or the master's words not yet carried (an answer for the
 *   leader; an instruction for a member it reaches). From the master's
 *   answer to the moment nobody touches the task is one stretch: nothing
 *   cuts into it.
 * - `left`: the loop leaves it alone (off, not pinned; a terminal bound):
 *   observed and recorded, never told.
 * - `escalated`: quiescent, and an escalation is open on it (or its
 *   member's CLI waits on the person): it waits for the master.
 * - `quiescent`: nobody touches it — its standing conditions are told.
 *
 * No clock: an answer in flight is simply active. It asks what may be told,
 * not what the person sees: the board says 処理中 of a member at work in
 * direct talk (`taskStateOf`), and both are active here.
 */
export type Judgment = "active" | "left" | "escalated" | "quiescent";

/**
 * The one task-level judgment (`Judgment`), for every telling there is.
 * `aside`: what the caller itself is, set aside — a leader turn about the task
 * asking whether it is still due (`leader`), or the member's own run or live
 * request about to go (`member`: its run, and the words for it).
 */
export function judge(
  moment: TaskMoment,
  aside?: "member" | "leader",
): Judgment {
  if (
    inDirectTalk(moment) ||
    moment.answers.length > 0 ||
    (aside !== "member" &&
      (memberWorks(moment) || wordsDue(moment).length > 0)) ||
    (aside !== "leader" && moment.leaderTurn !== undefined)
  )
    return "active";
  if (leftAlone(moment)) return "left";
  return escalated(moment) ? "escalated" : "quiescent";
}

/** What one pass does for one task. */
export function loopStep(moment: TaskMoment): readonly LoopAction[] {
  const hold = holdOf(moment);
  const turn = moment.leaderTurn !== undefined;
  const answer = moment.answers.some((one) => one.sifting !== true) && !turn;
  // Nothing goes to a terminal agent, not even words for it: what it does
  // with them, nobody reads. The person's answer about the task still goes
  // to a leader turn, as every answer does (the leader acts on it: the
  // person, a GUI agent, the plan).
  if (hold?.kind === "terminal") return answer ? [{ kind: "answer" }] : [];
  const via: MemberVia =
    holderOf(moment.task, moment.now).kind === "live" ? "send" : "resume";
  const direct = inDirectTalk(moment);
  const words = wordsDue(moment);
  const judged = judge(moment);
  const actions: LoopAction[] = [];
  // What the leader did not settle goes on by the same judgment as
  // everything told, with an escalation open too: a question, a screening
  // are its own handling.
  if (
    exhausted(moment).length > 0 &&
    (judged === "quiescent" || judged === "escalated")
  )
    actions.push({ kind: "raise" });
  // The words for the member go even while it works, gated, and in off —
  // in direct talk only with the person's among them: the master's words
  // are no event, and never held (the leader's and DevHub's alone wait for
  // the talk to end). A closed member is resumed once nobody works on it.
  if (
    words.length > 0 &&
    (!direct || hasPersonWords(words)) &&
    (via === "send" || (!memberWorks(moment) && !turn))
  )
    actions.push({ kind: "instruct", via });
  // The person's answer goes to the leader, even while the member works
  // and in direct talk.
  if (answer) actions.push({ kind: "answer" });
  // Its cards not read yet: only the person's words go (above). DevHub's
  // own — a question's turn, a notice, a screening, news for the member, a
  // nag — wait until they are read: what holds the task is not known, and
  // nothing may be said of it meanwhile. In direct talk, the same.
  if (hold?.kind === "unread" || direct) return actions;
  const due = (via: "question" | "screening") =>
    requestsDue(moment).some((one) => ROW_RULES[one.kind].via === via);
  // Its member's question goes to the leader first, gated or not; not in
  // off. A request of the member's, not an event: a leader turn about the
  // task, and what else is for it waits.
  if (due("question") && !turn && !answer && !isOff(moment))
    return [...actions, { kind: "question" }];
  // Someone works on it, or the mode leaves it alone: nothing is told.
  if (judged === "active" || judged === "left") return actions;
  // An escalation open: it waits for the master, but for its own screening.
  if (due("screening")) return [...actions, { kind: "screen" }];
  if (judged === "escalated") return actions;
  // Quiescent: its event in flight, on its next rung. A member's event
  // reaches a member it can (`eventInFlight` takes the leader's first
  // when it cannot).
  const event = eventOf(moment);
  const rung = event && nextRung(event);
  if (rung === undefined || (rung === "member" && !memberReached(moment)))
    return actions;
  return [...actions, { kind: "tell", rung, via, hold }];
}

/**
 * The loop's own condition for a task (`docs/orchestrator.md`, "Who is
 * told first"): no member while one is needed (`start_member`, the
 * leader's), or a member nobody moves (`no_progress`, the member's: its
 * marks the task's fingerprint, so a move is another event; not while it
 * left background work running: the illegal-waiting watch judges that,
 * `backgroundWatched`). None while anything holds it (`heldPastMode`: the
 * mode, direct talk and an open escalation only stop the telling, `judge`,
 * never the condition), nor known while it cannot be read (`loopReads`).
 */
export function loopCondition(
  moment: TaskMoment,
): "start_member" | "no_progress" | undefined {
  // A start already accepted or on its way is the member coming: asking
  // again starts a second one.
  if (
    !loopReads(moment) ||
    heldPastMode(moment) !== undefined ||
    memberWorks(moment)
  )
    return undefined;
  if (heldByNone(moment)) return "start_member";
  return backgroundWatched(moment) ? undefined : "no_progress";
}
