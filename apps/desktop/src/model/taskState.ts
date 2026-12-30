/**
 * A task's state, internal and on screen alike (`docs/orchestrator.md`, "What
 * the board shows"). The board, the graph, `task plan` / `--json`, the Sidebar
 * and the CLI all read it off `taskStateOf`; nothing else decides.
 *
 * `unread` is never folded into `waiting`, which is a hold DevHub knows of.
 *
 * Pure.
 */

import { AUTO_CLOSES } from "./escalationKinds.js";
import { DIRECT_TALK_STATE } from "./directTalk.js";
import type { FailureShown } from "./failedAct.js";
import {
  backgroundWatched,
  beforePerson,
  holdOf,
  inDirectTalk,
  memberWorks,
  nextOf,
  reportsOn,
  type TaskMoment,
  type Stood,
  type Supposing,
  isEnding,
  isOff,
} from "./taskMoment.js";
import { troubleOn } from "./troubles.js";
import {
  causeReported,
  waitCauseWords,
  UNREAD_CARDS,
  unreadWords,
  waitWords,
  type Cause,
  type Due,
  type UnreadWait,
  type Wait,
} from "./wait.js";

export type TaskState =
  | { readonly kind: "processing" }
  | { readonly kind: "direct" }
  | { readonly kind: "checking" }
  | { readonly kind: "answer" }
  | { readonly kind: "unread"; readonly on: UnreadWait }
  | { readonly kind: "waiting"; readonly on: Wait }
  /** The person knows what it stands still on (`Trouble.seen`), whatever else holds it. */
  | {
      readonly kind: "waiting";
      readonly on: Cause;
      readonly known: true;
    }
  | ({ readonly kind: "neglected" } & Due);

export type TaskStateKind = TaskState["kind"];

/**
 * Total. A terminal bound to the task comes before anything else: DevHub reads
 * nothing of a terminal's turns, so no other state could be true of it.
 */
export function taskStateOf(
  moment: TaskMoment,
  supposing: Supposing = {},
): TaskState {
  if (isEnding(moment)) {
    if (beforePerson(moment, supposing)) return { kind: "answer" };
    const { on } = nextOf(moment, supposing);
    return {
      kind: "waiting",
      on: on.kind === "retry" ? on : { kind: "closing" },
    };
  }
  const hold = holdOf(moment);
  if (hold?.kind === "terminal") return { kind: "waiting", on: hold };
  if (memberWorks(moment)) return { kind: "processing" };
  if (inDirectTalk(moment)) return { kind: "direct" };
  // A leader turn no profile can run is nobody's work on it.
  if (moment.leaderTurn === "going" || moment.screener)
    return { kind: "checking" };
  if (beforePerson(moment, supposing)) return { kind: "answer" };
  const known = knownCause(moment, supposing);
  if (known !== undefined) return { kind: "waiting", on: known, known: true };
  if (hold?.kind === "unread") return hold;
  if (hold !== undefined) return { kind: "waiting", on: hold };
  if (rereading(moment) && supposing.trying !== true)
    return { kind: "checking" };
  // What its member left running goes on: it is at work to whoever looks, and
  // the illegal-waiting watch judges it as it judges a turn. The pass, trying
  // what is due, still counts that watch's bound.
  if (backgroundWatched(moment) && supposing.trying !== true)
    return { kind: "processing" };
  const next = nextOf(moment, supposing);
  const { on, overdue } = next;
  return !overdue &&
    (on.kind === "muted" || on.kind === "retry" || on.kind === "closing")
    ? { kind: "waiting", on }
    : { kind: "neglected", ...next };
}

/** Its cards are being read again now. Not while the rate limit refuses them: that is a wait on the limit, each sweep's read only asking. */
function rereading({ reread }: TaskMoment): boolean {
  return reread?.reading === true && !reread.limited;
}

function knownCause(
  moment: TaskMoment,
  { trying = false }: Supposing,
): Cause | undefined {
  return reportsOn(moment, trying)
    .filter((one) => one.seen !== undefined && troubleOn(one, moment.task.id))
    .flatMap((one) => causeReported(one.condition) ?? [])[0];
}

/**
 * What the pass has to bring on for the task, or put before the person: what
 * it waits on next (`nextOf`) when nobody has it and nothing holds it, when it
 * is ending, or when an act for it keeps failing, whatever its state.
 * Undefined: somebody has it, or something of its own holds it. `stood`: the
 * step it stands on, when the pass has counted it since.
 */
export function dueOf(
  moment: TaskMoment,
  stood: Stood | undefined = moment.stood,
): Due | undefined {
  const supposing = { trying: true, stood };
  const next = nextOf(moment, supposing);
  if (isEnding(moment) || (next.on.kind === "retry" && next.overdue))
    return next;
  const state = taskStateOf(moment, supposing);
  switch (state.kind) {
    case "neglected":
    case "unread":
      return next;
    case "waiting":
      // Off, its turn waits for the mode, not for a profile.
      return next.on.kind === "no_profile" && !isOff(moment) ? next : undefined;
    default:
      return undefined;
  }
}

/** What waits for the person's leave, or for its turn. */
export const HELD_WORD = "保留";
export const GATE_WORD = "ゲート";

export const TASK_STATE_WORDS: Readonly<Record<TaskStateKind, string>> = {
  processing: "処理中",
  direct: DIRECT_TALK_STATE,
  checking: "確認中",
  answer: "回答待ち",
  unread: "未読",
  waiting: "待機",
  neglected: "放置",
};

/**
 * The states in the order a list of tasks is read in: what someone must act
 * on first, then what moves, then what is held.
 */
const LISTED: readonly TaskStateKind[] = [
  "answer",
  "neglected",
  "processing",
  "direct",
  "checking",
  "unread",
  "waiting",
];

/**
 * The states an open task can be in, in words and in `LISTED`'s order: what a
 * help text says a list holds.
 */
export const OPEN_STATES_WORDS = LISTED.map(
  (state) => TASK_STATE_WORDS[state],
).join("、");

/**
 * Tasks filed by the state each is in, the tasks in the order given. A state no
 * task is in is left out.
 */
export function byState<T extends { readonly state: TaskState }>(
  tasks: readonly T[],
): readonly { readonly state: TaskStateKind; readonly tasks: readonly T[] }[] {
  return LISTED.map((state) => ({
    state,
    tasks: tasks.filter((task) => task.state.kind === state),
  })).filter((one) => one.tasks.length > 0);
}

/**
 * What a task's state alone does not say: why it is 待機, with what of it waits
 * meanwhile, and what DevHub does next on a 放置 one.
 */
export function stateWhy(task: {
  readonly state: TaskState;
  readonly instructionHeld?: boolean;
  readonly questionQueued?: boolean;
}): string | undefined {
  const { state } = task;
  if (state.kind === "neglected") return `次: ${nextWords(state)}`;
  if (state.kind !== "waiting") return undefined;
  return [
    waitingWords(state),
    ...(task.instructionHeld === true ? ["保留中の指示あり"] : []),
    ...(task.questionQueued === true ? ["保留中の質問あり"] : []),
  ].join(" · ");
}

function nextWords(state: Extract<TaskState, { kind: "neglected" }>): string {
  return state.overdue ? "進められないことを報告する" : waitWords(state.on);
}

function waitingWords(state: Extract<TaskState, { kind: "waiting" }>): string {
  return "known" in state ? waitCauseWords(state.on) : waitWords(state.on);
}

/** A state in words to an Agent. */
export function taskStateWords(state: TaskState): string {
  const word = TASK_STATE_WORDS[state.kind];
  switch (state.kind) {
    case "waiting":
      return `${word} (${waitingWords(state)})`;
    case "unread":
      return `${word} (${UNREAD_CARDS}: ${unreadWords(state.on, "message")})`;
    case "neglected":
      return `${word} (次: ${nextWords(state)})`;
    default:
      return word;
  }
}

/** The screen's word for a task whose cards are not read: a read that failed first, until one succeeds. */
function unreadDisplayWord(on: UnreadWait): string {
  if ("failed" in on) return "読込失敗";
  return on.kind === "github" ? READING : "読込待ち";
}
const READING = "読込中";

/**
 * The words of each state on screen: those of `TASK_STATE_WORDS`, which the
 * CLI, the charter and the prompts say (the Orchestrator reads and matches
 * them), but the two the screen says in its own way.
 */
export const TASK_STATE_DISPLAY_WORDS: Readonly<Record<TaskStateKind, string>> =
  {
    ...TASK_STATE_WORDS,
    processing: "進行中",
    unread: READING,
  };

/**
 * A 処理中 task held for a member's run slot (`TaskWire.queued`), as every view
 * marks it beside its state, never a state of its own.
 */
export const QUEUED_WORDS = "キュー待ち";

/** The setting that says how many tasks run at once. */
export const MAX_RUNNING_LABEL = "実行中のタスク";
export const QUEUED_TITLE = `${QUEUED_WORDS}: ${TASK_STATE_DISPLAY_WORDS.processing}だが、同時に動かすタスクが設定の「${MAX_RUNNING_LABEL}」の上限に達しているため、空きを待っている。メンバーはまだ実行していない`;

/**
 * A state in words for the screen: 待機 is one word whatever holds it, and the
 * reason stays in `taskStateWords` for the CLI and in the task's facts.
 */
export function taskStateDisplayWords(state: TaskState): string {
  if (state.kind === "unread") return unreadDisplayWord(state.on);
  return TASK_STATE_DISPLAY_WORDS[state.kind];
}

/**
 * Why a task is in its state, as its page says it on a line under the state:
 * nothing where the state's own word says it (a first read on its way), or
 * the page does elsewhere (a failed act tried again, the gates before it). A
 * failure held by the mode is not why.
 */
export function whyUnderState(
  task: Parameters<typeof stateWhy>[0] & { readonly retry?: FailureShown },
): string | undefined {
  const { state, retry } = task;
  switch (state.kind) {
    case "unread":
      return state.on.kind === "github" && state.on.failed === undefined
        ? undefined
        : unreadWords(state.on, "shown");
    case "waiting":
      return (retry !== undefined && retry.held !== true) ||
        state.on.kind === "gated"
        ? undefined
        : `${TASK_STATE_DISPLAY_WORDS.waiting}: ${stateWhy(task) ?? ""}`;
    default:
      return stateWhy(task);
  }
}

/** What a task's page says where nothing on it is the person's to answer: what goes on instead. */
export function nothingToAnswer(state: TaskState): string {
  const later = "あなたの判断が必要になると、ここに質問が表示されます。";
  switch (state.kind) {
    case "waiting":
      return state.on.kind === "gated"
        ? "先行するタスクやゲートを待っています。それらが完了すると実行できます。"
        : `いまは待機しています。${later}`;
    case "unread":
      return "カードをまだ GitHub から読み込んでいません。あなたの言葉は届きますが、読み込むまで DevHub からは何も伝えません。";
    case "answer":
      return "あなたの回答を待っています。";
    case "neglected":
      return "いまは誰も作業していません。DevHub が次に進めるよう促し、進まないときはここで知らせます。";
    default:
      return `いまは${taskStateDisplayWords(state)}です。${later}`;
  }
}

export function trustWaitWords(folder: string): string {
  return `開始は ${folder} についての信頼の回答待ち`;
}

/** What a task's page says beside the reasons it may no longer match reality (`TaskWire.mayBeStale`). */
export const MAY_BE_STALE_SENTENCE = `DevHub から見た状態。ワークフローの状態が done = "auto" なら、${AUTO_CLOSES}。`;
