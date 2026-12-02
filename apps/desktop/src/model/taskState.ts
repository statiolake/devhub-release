/**
 * A task's state: the one model, internal and on screen alike
 * (`docs/orchestrator.md`, "Task states"). Derived, exactly one at a time,
 * by the one function here (`taskStateOf`), from DevHub's two queues (the
 * agent start queue and the event queue), the agents' status, the gates
 * and edges, and the open escalations. The invariant, the graph, `task
 * plan` / `--json` and the header all read it; nothing else decides.
 *
 * - 処理中 (`processing`): an agent of the task is working right now;
 * - 確認中 (`checking`): an orchestrator handler (a fork) is
 *   handling a delivery about it right now;
 * - 回答待ち (`answer`): an escalation of it awaits the person's answer;
 * - 処理待ち N (`queued`): a start of it is queued in the agent start queue
 *   (N its place there, the order the starts launch in);
 * - 確認待ち N (`pending`): a delivery about it waits in the event queue
 *   (N its place there);
 * - 待機 (`waiting`): behind a gate or a predecessor task, or held by its
 *   cards (blocked, parked, not the person's);
 * - 完了 (`done`): internal only, not drawn.
 *
 * - 放置 (`neglected`): runnable, and in none of the above — in no queue.
 *
 * 確認待ち is derived from being in the event (confirmation) queue, never
 * stored: a task with no delivery waiting there is 放置, not 確認待ち.
 * DevHub's periodic sweep (`OrchestratorService.#sweep`) walks the tasks
 * in order and enqueues each 放置 one's `task.needs_handling`
 * (`not_blocked`), so 放置 lasts a moment at most; seen for longer, it is
 * a DevHub bug. The invariant reads 放置 (`isUnconfirmed`, its own line
 * left out) as `not_blocked`.
 *
 * Precedence, when several hold: 処理中 > 確認中 > 回答待ち > 処理待ち >
 * 確認待ち > 待機 > 放置. A deadline's risk (遅れ気味 / 間に合わない /
 * 期限超過) is a flag beside the state, never a state.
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
  | { readonly kind: "queued"; readonly order: number }
  | { readonly kind: "pending"; readonly order: number }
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
  /** Its place in the agent start queue (1: next); absent: none queued. */
  readonly startOrder?: number;
  /** Its first delivery's place in the event queue (1: next); absent: none. */
  readonly eventOrder?: number;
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
  if (facts.atWork) return { kind: "processing" };
  if (facts.handling) return { kind: "checking" };
  if (facts.answer) return { kind: "answer" };
  if (facts.startOrder !== undefined)
    return { kind: "queued", order: facts.startOrder };
  if (facts.eventOrder !== undefined)
    return { kind: "pending", order: facts.eventOrder };
  if (cardsHold(facts.cards)) return { kind: "waiting", cards: facts.cards };
  if (facts.waiting) return { kind: "waiting" };
  if (facts.made === true) return { kind: "checking" };
  return { kind: "neglected" };
}

/**
 * 放置: runnable and in no queue. The invariant says it (`not_blocked`),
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
  queued: "処理待ち",
  pending: "確認待ち",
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

/** A state in words: `処理待ち 2`, `確認待ち 1`, `待機`, `待機 (寝かせ中)`; none: nothing. */
export function taskStateWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_WORDS[state.kind];
  if (state.kind === "waiting" && state.cards !== undefined)
    return `${word} (${cardsHoldWords(state.cards)})`;
  return state.kind === "queued" || state.kind === "pending"
    ? `${word} ${String(state.order)}`
    : word;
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
    queued: "Queued",
    pending: "Pending check",
    waiting: "Waiting",
    done: "Done",
    neglected: "Neglected",
  };

const HELD_DISPLAY = {
  parked: "parked",
  not_mine: "not mine",
} as const;

/** A state in words for the screen: `Queued 2`, `Waiting`; none: nothing. */
export function taskStateDisplayWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_DISPLAY_WORDS[state.kind];
  if (state.kind === "waiting" && state.cards !== undefined)
    return `${word} (${
      state.cards.kind === "blocked"
        ? "blocked"
        : state.cards.kind === "unknown"
          ? "cards unread"
          : state.cards.why.map((one) => HELD_DISPLAY[one]).join(", ")
    })`;
  return state.kind === "queued" || state.kind === "pending"
    ? `${word} ${String(state.order)}`
    : word;
}
