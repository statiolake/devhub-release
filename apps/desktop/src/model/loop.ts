/**
 * The loop's decision for one task (`docs/orchestrator.md`, "The loop"): the
 * task as it stands in, what the pass does for it out. Pure: the service reads
 * the task (`TaskMoment`) and carries the actions out.
 */

import { type AnswerDelivery, hasPersonWords } from "./tasks.js";
import { holderOf } from "./taskPresence.js";
import { nextRung, ROW_RULES, type Rung } from "./row.js";
import {
  exhausted,
  requestsDue,
  escalated,
  heldPastMode,
  hasLeaderTurn,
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
  | { readonly kind: "instruct"; readonly via: MemberVia }
  | { readonly kind: "answer" }
  /** `hold`: the task is not due yet, and its member is told so. */
  | {
      readonly kind: "tell";
      readonly rung: Rung;
      readonly via: MemberVia;
      readonly hold?: Hold | undefined;
    }
  /** What the leader's one turn did not settle, to the person. */
  | { readonly kind: "raise" }
  /** To the leader's screening turn. */
  | { readonly kind: "screen" }
  /** To a leader turn of its own. */
  | { readonly kind: "question" };

/** Never made on a cached reading of its cards alone. */
export function tellsSomeone(action: LoopAction): boolean {
  return action.kind === "tell" || action.kind === "raise";
}

/** It is not carried out before each is due (`FailedAct.next`). */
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
 * Whether anything about the task may be told to anyone now
 * (`docs/orchestrator.md`, "Active and quiescent: when anything is said").
 * - `active`: anyone works on it, the person talking with its member included,
 *   or the master's words are not yet carried.
 * - `left`: the loop leaves it alone (off, not pinned; a terminal bound):
 *   observed and recorded, never told.
 * - `escalated`: nobody touches it, and it waits for the master.
 * - `quiescent`: nobody touches it, and its standing conditions are told.
 *
 * It asks what may be told, not what the person sees: the board says 処理中 of
 * a member at work in direct talk (`taskStateOf`), and both are active here.
 */
export type Judgment = "active" | "left" | "escalated" | "quiescent";

/**
 * `aside`: what the caller itself is, set aside: a leader turn about the task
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
    (aside !== "leader" && hasLeaderTurn(moment))
  )
    return "active";
  if (leftAlone(moment)) return "left";
  return escalated(moment) ? "escalated" : "quiescent";
}

/**
 * The oldest of `answers`; one still being sifted may be the member's alone,
 * and waits.
 */
export function leadersAnswer(
  answers: readonly AnswerDelivery[],
): AnswerDelivery | undefined {
  return answers.find((one) => one.sifting !== true);
}

export function loopStep(moment: TaskMoment): readonly LoopAction[] {
  const hold = holdOf(moment);
  const turn = hasLeaderTurn(moment);
  const answer = leadersAnswer(moment.answers) !== undefined && !turn;
  // Nothing goes to a terminal agent, not even words for it: what it does with
  // them, nobody reads.
  if (hold?.kind === "terminal") return answer ? [{ kind: "answer" }] : [];
  const via: MemberVia =
    holderOf(moment.task, moment.now).kind === "live" ? "send" : "resume";
  const direct = inDirectTalk(moment);
  const words = wordsDue(moment);
  const judged = judge(moment);
  const actions: LoopAction[] = [];
  // With an escalation open too: a question, a screening are its own handling.
  if (
    exhausted(moment).length > 0 &&
    (judged === "quiescent" || judged === "escalated")
  )
    actions.push({ kind: "raise" });
  // The master's words are no event, and never held (the leader's and DevHub's
  // alone wait for a direct talk to end). A closed member is resumed once
  // nobody works on it.
  if (
    words.length > 0 &&
    (!direct || hasPersonWords(words)) &&
    (via === "send" || (!memberWorks(moment) && !turn))
  )
    actions.push({ kind: "instruct", via });
  if (answer) actions.push({ kind: "answer" });
  // What holds the task is not known until its cards are read, and nothing may
  // be said of it meanwhile: only the person's words go (above).
  if (hold?.kind === "unread" || direct) return actions;
  const due = (via: "question" | "screening") =>
    requestsDue(moment).some((one) => ROW_RULES[one.kind].via === via);
  // A request of the member's, not an event, so gated or not.
  if (due("question") && !turn && !answer && !isOff(moment))
    return [...actions, { kind: "question" }];
  if (judged === "active" || judged === "left") return actions;
  if (due("screening")) return [...actions, { kind: "screen" }];
  if (judged === "escalated") return actions;
  // `eventInFlight` takes the leader's first when no member can be reached.
  const event = eventOf(moment);
  const rung = event && nextRung(event);
  if (rung === undefined || (rung === "member" && !memberReached(moment)))
    return actions;
  return [...actions, { kind: "tell", rung, via, hold }];
}

/**
 * The loop's own condition for a task (`docs/orchestrator.md`, "Who is told
 * first"). The mode, direct talk and an open escalation stop its telling
 * (`judge`), never the condition.
 */
export function loopCondition(
  moment: TaskMoment,
): "start_member" | "no_progress" | undefined {
  if (
    !loopReads(moment) ||
    heldPastMode(moment) !== undefined ||
    memberWorks(moment)
  )
    return undefined;
  if (heldByNone(moment)) return "start_member";
  return backgroundWatched(moment) ? undefined : "no_progress";
}
