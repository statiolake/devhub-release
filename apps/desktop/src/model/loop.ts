/**
 * The loop's decision for one task (`docs/orchestrator.md`, "The loop"):
 * the task's facts in, what the pass does for it out. Pure: the service
 * reads the facts (`OrchestratorService.#pass`), asks `loopStep` for each
 * open task in the plan order, and carries the actions out — a member's
 * run or a leader turn through `run_background`, a send, a notice.
 *
 * ```
 * for task in order_by_priority(tasks):
 *     if the person talks with its member directly: continue   # held, never dropped
 *     if task.instruction: send(task)              # even while the member works, gated, and in off
 *     if task.escalation_answer and no leader turn: answer(task)   # a leader turn
 *     if task.notices and no leader turn and not off: notify(task)   # a leader turn
 *     if task.is_working() or off: continue
 *     if task.events and a member: deliver(task)   # gated or not; escalation or not
 *     elif its screening notice is due: screen it   # a leader turn; once, one retry
 *     elif gated, or an escalation is pending: nothing more   # a gate only stops the nagging
 *     elif no member: nothing here                 # the notice `start_member` asks the leader
 *     elif the nag went and nothing changed: nothing here   # the notice `stalled`
 *     else: nag once
 * ```
 *
 * The notices (`model/notices.ts`) are recorded by the service from the
 * same facts before it asks: a task with no member that needs one has
 * `start_member`, a task nagged with nothing changed `stalled`; the loop
 * gives them to a leader turn (`notify`).
 *
 * Everything it acts on is the task's own field, kept in the store, and is
 * cleared only when it was actually delivered; everything it starts makes
 * the task `is_working()`. So a second pass over the same facts asks for
 * nothing new (the service drops a send already on its way), and nothing
 * can be left behind.
 */

import type { Suppression } from "./taskState.js";

/** Who the task's member is, as the loop reaches it ("The task's member"). */
export type LoopMember =
  /** Its agent is open: a send reaches it (a sleeping CLI is woken). */
  | "live"
  /** Its agent is closed, and its session can be resumed (`agent resume`). */
  | "resumable"
  /** No member: none bound, or none that can be reached. */
  | "none";

/** One open task's facts, read off one moment. */
export interface LoopTask {
  readonly id: number;
  /**
   * Why it is held: off (the mode, not pinned), or gated (a predecessor or
   * gate before it, its workflow state); absent when it is not.
   */
  readonly suppressed?: Suppression | undefined;
  /**
   * The person talks with its member directly (`TaskAgent.directTalk`):
   * nothing goes to the member, no leader turn about it starts, nothing
   * nags; every field stays until they are done.
   */
  readonly direct?: boolean;
  /** Words for the member wait on it (the person's, or the leader's). */
  readonly instruction: boolean;
  /** The person's answer to its escalation waits for the leader. */
  readonly answer: boolean;
  /** DevHub's notices wait for a leader turn ("Notices to the leader"). */
  readonly notices?: boolean;
  /** DevHub's observations about it wait for its member. */
  readonly events: boolean;
  /**
   * An escalation of it waits for the leader's screening turn, and its
   * `screening` notice is due (`model/notices.ts`): given once, retried
   * once after a turn with no verdict, then exhausted — a `devhub_bug`.
   */
  readonly screening: boolean;
  /**
   * Its member has escalated: an escalation of it stands in any state —
   * waiting for the leader's screening (`screening` too), on the board for
   * the person, a CLI's prompt or question (`escalatedOn`). Exempts it from
   * nagging (and `stalled`), and nothing else.
   */
  readonly escalated: boolean;
  readonly member: LoopMember;
  /** A member's run: its agent at work, or a run accepted for it. */
  readonly memberWorking: boolean;
  /** A leader turn about it: running, or accepted and waiting. */
  readonly leaderWorking: boolean;
  /** The last nag (`Task.nag`): how many, and the condition's fingerprint. */
  readonly nag?: { readonly count: number; readonly fingerprint: string };
  /** What would show that it moved, now ("Nagging"). */
  readonly fingerprint: string;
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
  /** The task's waiting notices to the leader: a leader turn. */
  | { readonly kind: "notify"; readonly task: number }
  /**
   * The events to the member: a member's run. `gated`: the task is not due
   * yet, and its member is told so.
   */
  | {
      readonly kind: "deliver";
      readonly task: number;
      readonly via: MemberVia;
      readonly gated: boolean;
    }
  /** Its escalation to the leader's screening turn. */
  | { readonly kind: "screen"; readonly task: number }
  /** The first nag: continue, or raise an escalation. */
  | { readonly kind: "nag"; readonly task: number; readonly via: MemberVia };

/** What one pass does for one task. */
export function loopStep(task: LoopTask): readonly LoopAction[] {
  if (task.direct === true) return [];
  const off = task.suppressed?.kind === "off";
  const gated = task.suppressed !== undefined && !off;
  const id = task.id;
  const actions: LoopAction[] = [];
  let member = task.memberWorking;
  let leader = task.leaderWorking;
  // The words for the member go even while it works, gated, and in off.
  if (task.instruction) {
    if (task.member === "live") {
      actions.push({ kind: "instruct", task: id, via: "send" });
      member = true;
    } else if (!member && !leader && task.member === "resumable") {
      actions.push({ kind: "instruct", task: id, via: "resume" });
      member = true;
    }
  }
  // The person's answer goes to the leader, even while the member works.
  if (task.answer && !leader) {
    actions.push({ kind: "answer", task: id });
    leader = true;
  }
  // DevHub's notices go to the leader, gated or not; not in off.
  if (task.notices === true && !leader && !off) {
    actions.push({ kind: "notify", task: id });
    leader = true;
  }
  if (member || leader || off) return actions;
  const via: MemberVia = task.member === "live" ? "send" : "resume";
  if (task.events && task.member !== "none")
    actions.push({ kind: "deliver", task: id, via, gated });
  else if (task.screening) actions.push({ kind: "screen", task: id });
  else if (
    gated ||
    task.escalated ||
    task.member === "none" ||
    (task.nag !== undefined && task.nag.fingerprint === task.fingerprint)
  ) {
    // A gate, like a pending escalation, only stops the nagging; no member,
    // or the nag answered with nothing changed, is a notice's (`notify`).
  } else actions.push({ kind: "nag", task: id, via });
  return actions;
}
