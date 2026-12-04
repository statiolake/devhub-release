/**
 * A task's state: the one model, internal and on screen alike
 * (`docs/orchestrator.md`, "What the board shows"). Read off the loop's own
 * facts by the one function here (`taskStateOf`): whether anything runs for
 * the task (`is_working()`: a member's run, or a leader turn about it — each
 * started, or accepted by `run_background` and not started yet), whether
 * its escalation waits on the board for the person, and whether the loop
 * suppresses it (`is_suppressed()`). The board, the graph, `task plan` /
 * `--json`, the Sidebar and the CLI all read it; nothing else decides.
 *
 * - 処理中 (`processing`): a member's run;
 * - 直接対話中 (`direct`): the person talks with its member directly
 *   (`TaskAgent.directTalk`), and the loop holds what goes to it;
 * - 確認中 (`checking`): a leader turn about it (screening, the start ask,
 *   the person's answer);
 * - 回答待ち (`answer`): its escalation is on the board, for the person;
 * - 待機 (`waiting`): suppressed — the mode is off (and it is not pinned),
 *   a predecessor before it is not satisfied, or its cards hold it;
 * - 放置 (`neglected`): none of these — what a pass finds before it acts,
 *   never what it leaves;
 * - 完了 (`done`): internal only, not drawn.
 *
 * **`run_background` is invisible here**: accepted-but-not-started is
 * working exactly as started is, so no state says a task waits for a slot.
 *
 * Precedence, when several hold: 処理中 > 直接対話中 > 確認中 > 回答待ち >
 * 待機 > 放置.
 * A deadline's risk (遅れ気味 / 間に合わない / 期限超過) is a flag beside
 * the state, never a state.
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

/**
 * Why the loop suppresses a task (`is_suppressed()`): the mode is off and
 * it is not pinned; a predecessor before it in the plan is not satisfied (a
 * task not done, a gate not met); or its cards hold it.
 */
export type Suppression =
  | { readonly kind: "off" }
  | { readonly kind: "plan" }
  | { readonly kind: "cards"; readonly cards: CardsHold };

export type TaskState =
  | { readonly kind: "processing" }
  | { readonly kind: "direct" }
  | { readonly kind: "checking" }
  | { readonly kind: "answer" }
  | { readonly kind: "waiting"; readonly why: Suppression }
  | { readonly kind: "neglected" }
  | { readonly kind: "done" };

export type TaskStateKind = TaskState["kind"];

/** What decides a task's state: the loop's facts, read off one moment. */
export interface TaskStateFacts {
  readonly done: boolean;
  /** A member's run: its agent at work, or a run accepted for it. */
  readonly member: boolean;
  /** The person talks with its member directly (`TaskAgent.directTalk`). */
  readonly direct?: boolean;
  /** A leader turn about it: running, or accepted and waiting. */
  readonly leader: boolean;
  /** An escalation of it waits on the board for the person. */
  readonly answer: boolean;
  /** Why the loop suppresses it; absent: it does not. */
  readonly suppressed?: Suppression | undefined;
}

/** The one function that decides a task's state. Total. */
export function taskStateOf(facts: TaskStateFacts): TaskState {
  if (facts.done) return { kind: "done" };
  if (facts.member) return { kind: "processing" };
  if (facts.direct === true) return { kind: "direct" };
  if (facts.leader) return { kind: "checking" };
  if (facts.answer) return { kind: "answer" };
  if (facts.suppressed !== undefined)
    return { kind: "waiting", why: facts.suppressed };
  return { kind: "neglected" };
}

/** The words of each state, as every view says them. */
export const TASK_STATE_WORDS: Readonly<Record<TaskStateKind, string>> = {
  processing: "処理中",
  direct: "直接対話中",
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

/** Why a task is suppressed, in words: `オフ`, `前が未了`, `寝かせ中`. */
export function suppressionWords(why: Suppression): string {
  switch (why.kind) {
    case "off":
      return "オフ";
    case "plan":
      return "前が未了";
    case "cards":
      return cardsHoldWords(why.cards);
  }
}

/** A state in words: `処理中`, `待機 (オフ)`, `待機 (寝かせ中)`; none: nothing. */
export function taskStateWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_WORDS[state.kind];
  if (state.kind === "waiting")
    return `${word} (${suppressionWords(state.why)})`;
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
    direct: "Talking directly",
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
    // 「ステップ未確定」, each with why (docs/orchestrator.md, "Reading and
    // entering"): never a hold of another kind.
    case "unmatched":
      return { step: "ステップ未確定 (in no step)", project, anomaly: true };
    case "ambiguous":
      return {
        step: `ステップ未確定 (${(workflow.candidates ?? []).join(" / ")})`,
        project,
        anomaly: false,
      };
    case "unread":
      return {
        step: "ステップ未確定 (not read yet)",
        project,
        anomaly: false,
      };
  }
}
