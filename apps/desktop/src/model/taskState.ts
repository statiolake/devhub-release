/**
 * A task's state: the one model, internal and on screen alike
 * (`docs/orchestrator.md`, "Task states"). Derived, exactly one at a time,
 * by the one function here (`taskStateOf`), from DevHub's two queues (the
 * agent start queue and the event queue), the agents' status, the gates
 * and edges, and the open escalations. The invariant, the graph, `task
 * plan` / `--json` and the header all read it; nothing else decides.
 *
 * - 処理中 (`processing`): an agent of the task is working right now;
 * - 確認中 (`checking`): an orchestrator handler (fork or scratch) is
 *   handling a delivery about it right now;
 * - 回答待ち (`answer`): an escalation of it awaits the person's answer;
 * - 処理待ち N (`queued`): a start of it is queued in the agent start queue
 *   (N its place there, the order the starts launch in);
 * - 確認待ち N (`pending`): a delivery about it waits in the event queue
 *   (N its place there);
 * - 待機 (`waiting`): behind a gate (a lane gate too) or a predecessor task;
 * - 完了 (`done`): internal only, not drawn.
 *
 * There is no 放置. A runnable task in no queue — none of the above — is
 * not a state: it is undefined. The invariant reads it (its own line left
 * out) as `task.needs_handling` (`not_blocked`), and that line is queued in
 * the same step, so the task goes straight to 確認待ち. Seen by a view, it
 * is a DevHub bug (`orchestratorService`'s anomalies): escalated, and the
 * task enqueued.
 *
 * Precedence, when several hold: 処理中 > 確認中 > 回答待ち > 処理待ち >
 * 確認待ち > 待機. A deadline's risk (遅れ気味 / 間に合わない /
 * 期限超過) is a flag beside the state, never a state.
 *
 * Pure.
 */

export type TaskState =
  | { readonly kind: "processing" }
  | { readonly kind: "checking" }
  | { readonly kind: "answer" }
  | { readonly kind: "queued"; readonly order: number }
  | { readonly kind: "pending"; readonly order: number }
  | { readonly kind: "waiting" }
  | { readonly kind: "done" };

export type TaskStateKind = TaskState["kind"];

/** What decides a task's state, read off one moment. */
export interface TaskStateFacts {
  readonly done: boolean;
  /** An agent of it at work (working or background, not stopping, not upkeep). */
  readonly atWork: boolean;
  /** A handler (fork or scratch) is on a delivery about it now. */
  readonly handling: boolean;
  /** An escalation of it is open. */
  readonly answer: boolean;
  /** Its place in the agent start queue (1: next); absent: none queued. */
  readonly startOrder?: number;
  /** Its first delivery's place in the event queue (1: next); absent: none. */
  readonly eventOrder?: number;
  /** A gate or a predecessor task before it is not satisfied. */
  readonly waiting: boolean;
}

/**
 * The one function that decides a task's state. Undefined: a runnable
 * task in no queue, with no agent at work, gate or escalation on it — what
 * must be enqueued at once (see above), never a state.
 */
export function taskStateOf(facts: TaskStateFacts): TaskState | undefined {
  if (facts.done) return { kind: "done" };
  if (facts.atWork) return { kind: "processing" };
  if (facts.handling) return { kind: "checking" };
  if (facts.answer) return { kind: "answer" };
  if (facts.startOrder !== undefined)
    return { kind: "queued", order: facts.startOrder };
  if (facts.eventOrder !== undefined)
    return { kind: "pending", order: facts.eventOrder };
  if (facts.waiting) return { kind: "waiting" };
  return undefined;
}

/** The words of each state, as every view says them. */
export const TASK_STATE_WORDS: Readonly<Record<TaskStateKind, string>> = {
  processing: "処理中",
  checking: "確認中",
  answer: "回答待ち",
  queued: "処理待ち",
  pending: "確認待ち",
  waiting: "待機",
  done: "完了",
};

/** A state in words: `処理待ち 2`, `確認待ち 1`, `待機`; none: nothing. */
export function taskStateWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_WORDS[state.kind];
  return state.kind === "queued" || state.kind === "pending"
    ? `${word} ${String(state.order)}`
    : word;
}
