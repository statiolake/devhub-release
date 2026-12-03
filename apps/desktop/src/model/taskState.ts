/**
 * A task's state: the one model, internal and on screen alike
 * (`docs/orchestrator.md`, "Task states"). Derived, exactly one at a time,
 * by the one function here (`taskStateOf`), from what was asked of the
 * task (a start or an instruction given, a delivery to the leader), the
 * agents' status, the gates and edges, and the open escalations. The
 * invariant, the graph, `task plan` / `--json` and the header all read it;
 * nothing else decides.
 *
 * **The queue is transparent** (`docs/orchestrator.md`, "The queue is
 * transparent"): the run slots and the handlers' cap only delay *when*
 * something happens, so no state says that a task waits in a queue. A
 * start given for it is 処理中 whether its agent came up at once or waits
 * for a slot; a delivery about it is 確認中 whether a handler took it at
 * once or waits for one. How full the slots are is said once, globally
 * (the header's `n/m of k`), never per task.
 *
 * - 処理中 (`processing`): its member has the work: an agent of the task
 *   at work, or a start or an instruction given for it (admitted, or
 *   waiting for a run slot) and its agent not at work yet;
 * - 確認中 (`checking`): the leader has it: an orchestrator handler (a
 *   fork) on a delivery about it, or a delivery about it waiting for one;
 * - 回答待ち (`answer`): an escalation of it awaits the person's answer;
 * - 待機 (`waiting`): behind a gate or a predecessor task, or held by its
 *   cards (blocked, parked, not the person's);
 * - 完了 (`done`): internal only, not drawn.
 *
 * - 放置 (`neglected`): runnable, and in none of the above — nothing asked
 *   of anyone about it.
 *
 * DevHub's loop (`OrchestratorService.#sweep`, `docs/orchestrator.md`
 * "The loop") walks the tasks in order and takes each 放置 one out in the
 * same step: its member reminded (処理中), or its line to the leader to
 * start one (確認中), the ladder climbing when a pass left it 放置. So
 * 放置 lasts a moment at most; seen for longer, nobody can act on it (no
 * orchestrator running, `task.needs_handling` filtered out). The invariant
 * reads 放置 (`isUnconfirmed`, its own line left out) as `not_blocked`.
 *
 * Precedence, when several hold: 処理中 > 確認中 > 回答待ち > 待機 > 放置.
 * A deadline's risk (遅れ気味 / 間に合わない / 期限超過) is a flag beside
 * the state, never a state.
 *
 * **Its cards** (`model/cardTree.ts`, `cardsStateOf`) hold it too: a task
 * whose cards are blocked waits on its gates, and one whose cards are only
 * parked or not the person's (closed ones aside) waits by itself — 待機 either way,
 * with the reason (「寝かせ中」「担当が他の人」), never 放置, so nothing nudges
 * it. A task with no workable card and one not read from GitHub waits too
 * (「カード未読」): unknown, never 放置. A task with a workable card, or with no
 * card, is as above, and so is one whose cards are all closed: not a hold,
 * it is driven (放置 → the sweep) until its completion report is accepted.
 *
 * Pure.
 */

import { heldWords, type CardsState } from "./cardTree.js";

/** What a task's cards hold it by, when they do. */
export type CardsHold = Extract<
  CardsState,
  { kind: "blocked" | "held" | "unknown" }
>;

/** Whether `cards` holds its task (blocked, or held). */
export function cardsHold(cards: CardsState | undefined): cards is CardsHold {
  return (
    cards?.kind === "blocked" ||
    cards?.kind === "held" ||
    cards?.kind === "unknown"
  );
}

export type TaskState =
  | { readonly kind: "processing" }
  | { readonly kind: "checking" }
  | { readonly kind: "answer" }
  | { readonly kind: "waiting"; readonly cards?: CardsHold }
  | { readonly kind: "neglected" }
  | { readonly kind: "done" };

export type TaskStateKind = TaskState["kind"];

/** What decides a task's state, read off one moment. */
export interface TaskStateFacts {
  readonly done: boolean;
  /** An agent of it at work (working or background, not stopping, not upkeep). */
  readonly atWork: boolean;
  /** A handler (a fork) is on a delivery about it now. */
  readonly handling: boolean;
  /**
   * A handler made it and its pass is not over: what would be 放置 is
   * 確認中 under its maker, who gives it its owner in that pass.
   */
  readonly made?: boolean;
  /** An escalation of it is open. */
  readonly answer: boolean;
  /**
   * A start or an instruction given for it whose agent is not at work yet
   * (`Task.queuedStart`): 処理中, whether it waits for a run slot or not.
   */
  readonly startGiven?: boolean;
  /**
   * A delivery about it is with the leader, not taken by a handler yet: 確認中,
   * whether it waits for a handler or not.
   */
  readonly delivery?: boolean;
  /** A gate or a predecessor task before it is not satisfied. */
  readonly waiting: boolean;
  /** Its standing from its cards; absent: none known (as no card). */
  readonly cards?: CardsState;
}

/**
 * The one function that decides a task's state. Total: a runnable task
 * nothing else holds is 放置 (see above).
 */
export function taskStateOf(facts: TaskStateFacts): TaskState {
  if (facts.done) return { kind: "done" };
  if (facts.atWork || facts.startGiven === true) return { kind: "processing" };
  if (facts.handling || facts.delivery === true) return { kind: "checking" };
  if (facts.answer) return { kind: "answer" };
  if (cardsHold(facts.cards)) return { kind: "waiting", cards: facts.cards };
  if (facts.waiting) return { kind: "waiting" };
  if (facts.made === true) return { kind: "checking" };
  return { kind: "neglected" };
}

/**
 * 放置: runnable, and nothing asked of anyone about it. The invariant says it (`not_blocked`),
 * for the board and the handling rules.
 */
export function isUnconfirmed(state: TaskState): boolean {
  return state.kind === "neglected";
}

/** The words of each state, as every view says them. */
export const TASK_STATE_WORDS: Readonly<Record<TaskStateKind, string>> = {
  processing: "処理中",
  checking: "確認中",
  answer: "回答待ち",
  waiting: "待機",
  neglected: "放置",
  done: "完了",
};

/** Why a task's cards hold it, in words: `ブロック中`, `寝かせ中`, `担当が他の人`. */
export function cardsHoldWords(cards: CardsHold): string {
  return cards.kind === "blocked"
    ? "ブロック中"
    : cards.kind === "unknown"
      ? "カード未読"
      : heldWords(cards.why);
}

/** A state in words: `処理中`, `待機`, `待機 (寝かせ中)`; none: nothing. */
export function taskStateWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_WORDS[state.kind];
  if (state.kind === "waiting" && state.cards !== undefined)
    return `${word} (${cardsHoldWords(state.cards)})`;
  return word;
}

/**
 * The words of each state on screen. The CLI, the charter and the prompts say
 * `TASK_STATE_WORDS` (the Orchestrator reads and matches those); the UI says
 * these.
 */
export const TASK_STATE_DISPLAY_WORDS: Readonly<Record<TaskStateKind, string>> =
  {
    processing: "In progress",
    checking: "Checking",
    answer: "Needs answer",
    waiting: "Waiting",
    done: "Done",
    neglected: "Neglected",
  };

/**
 * A state in words for the screen: `In progress`, `Waiting`; none: nothing.
 * Waiting is one word whatever holds it (gate, cards, blocked, parked): the
 * reason stays in `taskStateWords` for the CLI and in the task's facts.
 */
export function taskStateDisplayWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  return TASK_STATE_DISPLAY_WORDS[state.kind];
}

/** A task's workflow facts, as `TaskWire.workflow` carries them. */
export interface WorkflowStepFacts {
  readonly project: string;
  readonly status: "matched" | "unmatched" | "unread" | "ambiguous";
  readonly name?: string | undefined;
  readonly candidates?: readonly string[] | undefined;
}

/**
 * The workflow step line of a task's facts: the name of the step its Issue
 * matches, and its Project. A task matching none is an anomaly said
 * outright (`anomaly`), never hidden: every task in a workflow is in some
 * step (the primary entry point reset). A task with no workflow has no
 * line (`undefined`).
 */
export function workflowStepWords(workflow: WorkflowStepFacts | undefined):
  | {
      readonly step: string;
      readonly project: string;
      readonly anomaly: boolean;
    }
  | undefined {
  if (workflow === undefined) return undefined;
  const { project } = workflow;
  switch (workflow.status) {
    case "matched":
      return { step: workflow.name ?? "?", project, anomaly: false };
    case "unmatched":
      return { step: "in no step", project, anomaly: true };
    case "ambiguous":
      return {
        step: `undecided: ${(workflow.candidates ?? []).join(" / ")}`,
        project,
        anomaly: false,
      };
    case "unread":
      return { step: "not read yet", project, anomaly: false };
  }
}
