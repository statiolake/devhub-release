/**
 * A task's state: the one model, internal and on screen alike
 * (`docs/orchestrator.md`, "What the board shows"). Read off the loop's own
 * facts by the one function here (`taskStateOf`): whether anything runs for
 * the task (`is_working()`: a member's run, or a leader turn about it — each
 * started, or accepted by `run_background` and not started yet), whether
 * its escalation waits on the board for the person, and whether the loop
 * keeps it waiting (`is_waiting()`). The board, the graph, `task plan` /
 * `--json`, the Sidebar and the CLI all read it; nothing else decides.
 *
 * - 処理中 (`processing`): a member's run, or the background work its ended
 *   turn left going, until the watch finds nothing new in it
 *   (`backgroundWatched`);
 * - 直接会話中 (`direct`): the person talks with its member directly
 *   (`TaskAgent.directTalk`), and the loop holds what goes to it;
 * - 確認中 (`checking`): a leader turn about it (screening, the start ask,
 *   the person's answer), or the screener reading its escalation (DevHub's
 *   own screening before the leader's: never 放置 while it reads), or its
 *   cards read again from GitHub before what is due about it is told;
 * - 回答待ち (`answer`): its escalation is on the board, for the person, or
 *   a trouble stands on it, blocking or separate — never both: what
 *   stands is `forMaster`'s (`awaitsMaster`); only the master handles either;
 * - 未読 (`unread`): its cards are not read from GitHub yet, so whether
 *   they hold it is not known — never folded into 待機, which is a hold
 *   DevHub knows of;
 * - 待機 (`waiting`): the loop keeps it waiting — the mode is off (and it is not pinned),
 *   a predecessor before it is not satisfied, or its cards hold it — or it
 *   stands still on a cause the person said they know of;
 * - 放置 (`neglected`): none of these. Never a resting state, so never said
 *   alone: it carries what acts next (`nextOf`) — its event told on its next
 *   rung, or a wait that has a bound. Where nothing
 *   acts, the pass that finds it so puts the task before the person at once,
 *   and it is 回答待ち;
 * - 完了 (`done`): internal only, not drawn.
 *
 * **`run_background` is invisible here**: accepted-but-not-started is
 * working exactly as started is, so no state says a task waits for a slot.
 *
 * Precedence, when several hold: 処理中 > 直接会話中 > 確認中 > 回答待ち >
 * 未読 > 待機 > 放置.
 * 未読, 待機 and 放置 each say what the task waits on (`Wait`, `model/wait.ts`).
 * A deadline's risk (遅れ気味 / 間に合わない / 期限超過) is a flag beside
 * the state, never a state.
 *
 * Pure.
 */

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
  /** `on`: what acts on it next, always; `overdue`: past its bound, so it is said to the person. */
  | {
      readonly kind: "neglected";
      readonly on: Wait;
      readonly overdue?: true;
    }
  | { readonly kind: "done" };

export type TaskStateKind = TaskState["kind"];

/**
 * The one function that decides an open task's state (one the store keeps no
 * more is 完了). Total. A terminal bound to it holds it 待機 (ターミナルのエージェント)
 * before anything else: DevHub reads nothing of a terminal's turns, so no
 * other state could be true of it. One whose close or drop was decided is
 * 待機 on its clean-up, never 放置 — nobody has to take it up.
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
  const { on, overdue } = nextOf(moment, supposing);
  if (overdue) return { kind: "neglected", on, overdue };
  return on.kind === "muted" || on.kind === "retry" || on.kind === "closing"
    ? { kind: "waiting", on }
    : { kind: "neglected", on };
}

/** Its cards are being read again now. Not while the rate limit refuses them: that is a wait on the limit, each sweep's read only asking. */
function rereading({ reread }: TaskMoment): boolean {
  return reread?.reading === true && !reread.limited;
}

/** The cause it stands still on whose report the person has seen. */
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
/** What a plan waits at, among its tasks. */
export const GATE_WORD = "ゲート";

/** The words of each state, as every view says them. */
export const TASK_STATE_WORDS: Readonly<Record<TaskStateKind, string>> = {
  processing: "処理中",
  direct: DIRECT_TALK_STATE,
  checking: "確認中",
  answer: "回答待ち",
  unread: "未読",
  waiting: "待機",
  neglected: "放置",
  done: "完了",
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
  "done",
];

/** The states an open task can be in, in words and in that order: what a help text says a list holds. */
export const OPEN_STATES_WORDS = LISTED.filter((state) => state !== "done")
  .map((state) => TASK_STATE_WORDS[state])
  .join("、");

/**
 * Tasks filed by the state each is in, for every view that lists or counts
 * them: a count says of a state what each of its tasks says of itself. A
 * state no task is in is left out; the tasks keep the order given.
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
 * What a task's state alone does not say: why it is 待機, with what of it
 * waits meanwhile (words for a member no words reach,
 * `TaskWire.instructionHeld`; its member's question asked while off,
 * `TaskWire.questionQueued`), and what DevHub does next on a 放置 one. None
 * for a task in any other state.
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

/** What DevHub does next on a 放置 task, in one clause. */
function nextWords(state: Extract<TaskState, { kind: "neglected" }>): string {
  return state.overdue === true
    ? "進められないことを報告する"
    : waitWords(state.on);
}

/** Why a task is 待機, in words. */
function waitingWords(state: Extract<TaskState, { kind: "waiting" }>): string {
  return "known" in state ? waitCauseWords(state.on) : waitWords(state.on);
}

/** A state in words to an Agent: `処理中`, `待機 (オフ)`, `未読 (カード未読)`, `放置 (次: …)`. */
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
 * The words of each state on screen. The CLI, the charter and the prompts say
 * `TASK_STATE_WORDS` (the Orchestrator reads and matches those); the UI says
 * these.
 */
export const TASK_STATE_DISPLAY_WORDS: Readonly<Record<TaskStateKind, string>> =
  {
    processing: "進行中",
    direct: DIRECT_TALK_STATE,
    checking: "確認中",
    answer: "回答待ち",
    unread: READING,
    waiting: "待機",
    done: "完了",
    neglected: "放置",
  };

/**
 * A 処理中 task held for a member's run slot (`TaskWire.queued`), as every
 * view marks it beside its state — never a state of its own: it is counted,
 * notified and handled as 処理中. `QUEUED_WORDS` is its mark,
 * `QUEUED_TITLE` its tooltip.
 */
export const QUEUED_WORDS = "キュー待ち";

/**
 * A task whose close or drop is held at work left in its worktrees
 * (`TaskWire.cleanupHold`), marked beside its state whatever it is (the
 * leader's turn on it is 確認中, its question to the person 回答待ち):
 * `CLEANUP_HELD_WORDS` on the screen, `CLEANUP_HELD_TITLE` its tooltip.
 */
export const CLEANUP_HELD_WORDS = `後片付け${HELD_WORD}`;
export const CLEANUP_HELD_TITLE =
  "後片付け保留: クローズ（または破棄）は決まったが、ワークツリーに残った作業のため後片付けを止めた。何も捨てていない。リーダーが処理する（task cleanup）。";
export const QUEUED_TITLE =
  "キュー待ち: 進行中だが、同時に動かすタスクが設定の「実行中のタスク」の上限に達しているため、空きを待っている。メンバーはまだ実行していない";

/**
 * A state in words for the screen: `進行中`, `待機`.
 * 待機 is one word whatever holds it (gate, cards, blocked, parked): the
 * reason stays in `taskStateWords` for the CLI and in the task's facts.
 * Cards not read are 読込中 (a read on its way), 読込失敗 (it failed) or
 * 読込待ち (the rate limit), never 待機: nothing is known to hold the
 * task.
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

/** A start of a task's member that waits on the person's trust in `folder` (`TaskWire.trustWait`). */
export function trustWaitWords(folder: string): string {
  return `開始は ${folder} についての信頼の回答待ち`;
}

/** What a task's page says beside the reasons it may no longer match reality (`TaskWire.mayBeStale`). */
export const MAY_BE_STALE_SENTENCE =
  'DevHub から見た状態。ワークフローが done = "auto" の状態を読むと、DevHub がタスクを自動で閉じる。';
