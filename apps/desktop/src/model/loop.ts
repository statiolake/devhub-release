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
 *     if a terminal agent is bound: the person's answer to a leader turn, nothing else
 *     if task.instruction: send(task)              # even while the member works, gated, and in off
 *     if task.escalation_answer and no leader turn: answer(task)   # a leader turn
 *     if its member's question is due, no leader turn and not off: ask(task)   # its own leader turn; one retry, then the board
 *     if task.notices and no leader turn and not off: notify(task)   # a leader turn
 *     if task.is_working() or off: continue
 *     if task.events and a member and its cleanup holds nothing: deliver(task)   # gated or not; escalation or not
 *     elif its screening notice is due: screen it   # a leader turn; once, one retry
 *     elif gated, or an escalation is pending: nothing more   # a gate only stops the nagging
 *     elif its member is not observed yet: nothing here   # no start_member: as while restored
 *     elif no member: nothing here                 # the notice `start_member` asks the leader
 *     elif the nag went and nothing changed: nothing here   # the notice `stalled`
 *     else: nag once
 * ```
 *
 * The loop's own notices (`loopNotice`: `model/notices.ts`) are read off
 * the same facts before it asks: a task with no member that needs one has
 * `start_member`, a task nagged with nothing changed `stalled`; the service
 * records them on the task and the loop gives them to a leader turn
 * (`notify`). Both halves of the decision are here, so they cannot drift.
 *
 * Everything it acts on is the task's own field, kept in the store, and is
 * cleared only when it was actually delivered; everything it starts makes
 * the task `is_working()`. So a second pass over the same facts asks for
 * nothing new (the service drops a send already on its way), and nothing
 * can be left behind.
 */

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
  /**
   * Its member's CLI waits on a question, and its `question` notice is
   * due (`model/notices.ts`): not with a leader now, not on the board.
   */
  readonly question?: boolean;
  /** DevHub's observations about it wait for its member. */
  readonly events: boolean;
  /**
   * An escalation of it waits for the leader's screening turn, and its
   * `screening` notice is due (`model/notices.ts`): given once, retried
   * once after a turn with no verdict, then exhausted — a `devhub_bug`.
   */
  readonly screening: boolean;
  /**
   * Its member has escalated: an escalation of it is shown — waiting for
   * the leader's screening (`screening` too), on the board for the person
   * — or is its draft, or its CLI waits on a prompt or question
   * (`escalatedOn`). Exempts it from nagging (and `stalled`), and
   * nothing else. For the loop's own notices (`loopNotice`) an escalation
   * DevHub raised on one of them is not counted: it is that notice said,
   * not the member escalating.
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
  /** Its member's question to a leader turn of its own. */
  | { readonly kind: "question"; readonly task: number }
  /** The first nag: continue, or raise an escalation. */
  | { readonly kind: "nag"; readonly task: number; readonly via: MemberVia };

/** What one pass does for one task. */
export function loopStep(task: LoopTask): readonly LoopAction[] {
  if (task.direct === true) return [];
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
  // Its cards not read yet: only the person's words go (above). DevHub's
  // own — a question's turn, a notice, a screening, news for the member, a
  // nag — wait until they are read: what holds the task is not known, and
  // nothing may be said of it meanwhile.
  if (
    task.waitReason?.kind === "cards" &&
    task.waitReason.cards.kind === "unknown"
  )
    return actions;
  // Its member's question goes to the leader first, gated or not; not in
  // off. A leader turn about the task: what else is for it waits.
  if (task.question === true && !leader && !off) {
    actions.push({ kind: "question", task: id });
    leader = true;
  }
  // DevHub's notices go to the leader, gated or not; not in off.
  if (task.notices === true && !leader && !off) {
    actions.push({ kind: "notify", task: id });
    leader = true;
  }
  if (member || leader || off) return actions;
  const via: MemberVia = task.member === "live" ? "send" : "resume";
  // A task whose close waits on its cleanup (`cleanup`) is over: news of
  // its cards is no work for its member any more. The leader's words still
  // go (above): committing what must be kept is the leader's to ask.
  if (
    task.events &&
    task.waitReason?.kind !== "cleanup" &&
    (task.member === "live" || task.member === "resumable")
  )
    actions.push({ kind: "deliver", task: id, via, gated });
  else if (task.screening) actions.push({ kind: "screen", task: id });
  else if (
    gated ||
    task.escalated ||
    task.member === "none" ||
    task.member === "unfollowed" ||
    task.member === "sessionsNotRead" ||
    (task.nag !== undefined && task.nag.fingerprint === task.fingerprint)
  ) {
    // A gate, like a pending escalation, only stops the nagging; no member,
    // or the nag answered with nothing changed, is a notice's (`notify`).
  } else actions.push({ kind: "nag", task: id, via });
  return actions;
}

/**
 * The facts the loop's own notice is read off (`loopNotice`). `held`: what
 * holds the task past the mode (`WaitReason`, never `off`): the mode and
 * direct talk only stop the saying (`loopTells`), never the condition.
 */
export type LoopNoticeFacts = Pick<
  LoopTask,
  | "instruction"
  | "events"
  | "escalated"
  | "member"
  | "memberWorking"
  | "nag"
  | "fingerprint"
> & { readonly held?: Exclude<WaitReason, { kind: "off" }> | undefined };

/**
 * Whether the loop's own notice can be read now: not while its member is
 * not read yet (`sessionsNotRead`) or its cards are not (`unknown`). A row of it
 * already standing is then kept as it is, neither cleared nor said.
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
 * The loop's own notice for a task (`docs/orchestrator.md`, "The loop"),
 * the leaves of `loopStep` that are the leader's: no member while one is
 * needed (`start_member`), or the nag answered with nothing changed
 * (`stalled`). None with a terminal agent, an unfollowed one, or gated;
 * none known while it cannot be read (`loopReads`). Off and direct talk
 * leave the condition as it is: they only stop its saying (`loopTells`).
 */
export function loopNotice(
  task: LoopNoticeFacts,
): "start_member" | "stalled" | undefined {
  if (!loopReads(task) || task.held !== undefined) return undefined;
  if (task.member === "unfollowed") return undefined;
  if (task.member === "none")
    // A start already accepted or on its way is the member coming: asking
    // again starts a second one. An escalation pending
    // stops the ask unless something waits for the member.
    return !task.memberWorking &&
      (!task.escalated || task.instruction || task.events)
      ? "start_member"
      : undefined;
  return !task.escalated &&
    !task.memberWorking &&
    // Something to deliver is news to the member: it goes first.
    !task.events &&
    task.nag !== undefined &&
    task.nag.fingerprint === task.fingerprint
    ? "stalled"
    : undefined;
}

/**
 * Whether the leader may be told of the task now — its notices said,
 * counted, put on the board: not while off, with a terminal agent bound
 * (`leftAlone`), or in direct talk. Its rows stand meanwhile.
 */
export function loopTells(
  task: Pick<LoopTask, "waitReason" | "direct">,
): boolean {
  return !leftAlone(task.waitReason) && task.direct !== true;
}
