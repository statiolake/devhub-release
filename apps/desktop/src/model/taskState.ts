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
 * - 処理中 (`processing`): a member's run;
 * - 直接会話中 (`direct`): the person talks with its member directly
 *   (`TaskAgent.directTalk`), and the loop holds what goes to it;
 * - 確認中 (`checking`): a leader turn about it (screening, the start ask,
 *   the person's answer), or the screener reading its escalation (DevHub's
 *   own screening before the leader's: never 放置 while it reads);
 * - 回答待ち (`answer`): its escalation is on the board, for the person, or
 *   a trouble stands on it, blocking or separate — never both: what
 *   stands is `forMaster`'s (`awaitsMaster`); only the master handles either;
 * - 未読 (`unread`): its cards are not read from GitHub yet, so whether
 *   they hold it is not known — never folded into 待機, which is a hold
 *   DevHub knows of;
 * - 待機 (`waiting`): the loop keeps it waiting — the mode is off (and it is not pinned),
 *   a predecessor before it is not satisfied, or its cards hold it;
 * - 放置 (`neglected`): none of these — what a pass finds before it acts,
 *   never what it leaves;
 * - 完了 (`done`): internal only, not drawn.
 *
 * **`run_background` is invisible here**: accepted-but-not-started is
 * working exactly as started is, so no state says a task waits for a slot.
 *
 * Precedence, when several hold: 処理中 > 直接会話中 > 確認中 > 回答待ち >
 * 未読 > 待機 > 放置.
 * A deadline's risk (遅れ気味 / 間に合わない / 期限超過) is a flag beside
 * the state, never a state.
 *
 * Pure.
 */

import type { CardsState } from "./cardTree.js";
import { DIRECT_TALK_STATE } from "./directTalk.js";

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
 * Why the loop keeps a task waiting (`is_waiting()`), first that applies:
 * an agent bound to it is a terminal, whose turns DevHub cannot read, so
 * nothing is said to it or of it until the person stops it or opens the
 * work again as a GUI agent (`unreadable`, pinned or not); its member is an
 * open agent DevHub does not follow (`unfollowed`: not managed, or of a
 * kind not followed — nothing is sent to it, so it stands still and says
 * so); the mode is off and it is not pinned; its close or drop was decided
 * and its cleanup stopped at work left in a worktree (`cleanup`); a
 * predecessor before it in the plan is not satisfied (a task not done, a
 * gate not met); or its cards hold it.
 */
export type WaitReason =
  | { readonly kind: "unreadable"; readonly agent: string }
  | { readonly kind: "unfollowed"; readonly agent: string }
  | { readonly kind: "off" }
  | { readonly kind: "gated" }
  /** Its member stopped at a usage limit; the task waits on the reset (`Task.usageWait`). */
  | {
      readonly kind: "usage";
      readonly cli: string;
      readonly resetsAt?: number;
    }
  /**
   * Its member stands stopped by a failure (`LiveAgent.stop`): a sign-in
   * refused, a failure of its provider or its CLI, or DevHub's own. The
   * task waits, holding no slot, until its member gets going again.
   */
  | {
      readonly kind: "stopped";
      readonly cli: string;
      readonly why: "sign_in" | "failed" | "devhub";
    }
  | { readonly kind: "cards"; readonly cards: CardsHold }
  /**
   * Its close or drop was decided and its cleanup stopped at work left in
   * a worktree (`Task.cleanupHold`): it waits for the leader to settle it
   * (`task cleanup`), its member sent no news and never nagged.
   */
  | { readonly kind: "cleanup"; readonly what: "完了" | "外す" };

/**
 * Why a task's cards are not read (statiolake/project-items#305): GitHub
 * is read through, so a card not read is one whose read is on its way
 * (`reading`), one whose read failed — GitHub's words, read again each
 * pass and from its notice's 「再試行」 (`failed`) — or one held for the
 * rate limit until its reset (`held`, its words). Never an unexplained
 * 未読込.
 */
export type CardsUnread =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "held"; readonly words: string };

export type TaskState =
  | { readonly kind: "processing" }
  | { readonly kind: "direct" }
  | { readonly kind: "checking" }
  | { readonly kind: "answer" }
  | { readonly kind: "unread"; readonly why: CardsUnread }
  | { readonly kind: "waiting"; readonly why: WaitReason }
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
  /** The screener reading its escalation now (`model/screener.ts`). */
  readonly screener?: boolean;
  /** An escalation of it waits on the board for the person, or a trouble on it (`forMaster`, `awaitsMaster`). */
  readonly answer: boolean;
  /** Why the loop keeps it waiting; absent: it does not. */
  readonly waitReason?: WaitReason | undefined;
  /** Its cards not read: why (`CardsUnread`); absent: a read on its way. */
  readonly unread?: CardsUnread | undefined;
}

/**
 * The one function that decides a task's state. Total. A terminal bound to
 * it holds it 待機 (端末エージェント) before anything else but done: DevHub
 * reads nothing of a terminal's turns, so no other state could be true of
 * it.
 */
export function taskStateOf(facts: TaskStateFacts): TaskState {
  if (facts.done) return { kind: "done" };
  if (facts.waitReason?.kind === "unreadable")
    return { kind: "waiting", why: facts.waitReason };
  if (facts.member) return { kind: "processing" };
  if (facts.direct === true) return { kind: "direct" };
  if (facts.leader || facts.screener === true) return { kind: "checking" };
  if (facts.answer) return { kind: "answer" };
  if (
    facts.waitReason?.kind === "cards" &&
    facts.waitReason.cards.kind === "unknown"
  )
    return { kind: "unread", why: facts.unread ?? { kind: "reading" } };
  if (facts.waitReason !== undefined)
    return { kind: "waiting", why: facts.waitReason };
  return { kind: "neglected" };
}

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

/** Why a task is 未読: a card of it not read from GitHub yet. */
export const UNREAD_CARDS = "カード未読";

/**
 * Why a task's cards hold it, in words: `ブロック中`, or the name of the
 * paused workflow state that holds it (a workflow's 「担当が他の人」).
 */
export function cardsHoldWords(cards: CardsHold): string {
  return cards.kind === "blocked"
    ? "ブロック中"
    : cards.kind === "unknown"
      ? UNREAD_CARDS
      : cards.state;
}

/**
 * Whether the loop leaves the task alone, saying nothing of it to the
 * leader: off, or a terminal agent bound to it.
 */
export function leftAlone(why: WaitReason | undefined): boolean {
  return why?.kind === "off" || why?.kind === "unreadable";
}

/** Why a task is waiting, in words: `端末エージェント`, `追跡外のエージェント`, `オフ`, `後片付け待ち: …`, `前が未了`, a paused workflow state's name. */
export function waitReasonWords(why: WaitReason): string {
  switch (why.kind) {
    case "unreadable":
      return "端末エージェント";
    case "unfollowed":
      return "追跡外のエージェント";
    case "off":
      return "オフ";
    case "gated":
      return "前が未了";
    case "cards":
      return cardsHoldWords(why.cards);
    case "cleanup":
      return `後片付け待ち: ${why.what === "完了" ? "完了した" : "外した"}が worktree に作業が残っている`;
    case "stopped":
      return why.why === "sign_in"
        ? `${why.cli} のサインイン切れ`
        : why.why === "failed"
          ? `${why.cli} の失敗で停止`
          : "DevHub の不具合で停止";
    case "usage":
      return why.resetsAt === undefined
        ? `${why.cli} の使用上限`
        : `${why.cli} の使用上限、${clockWords(why.resetsAt)} に再開`;
  }
}

/** A time of day as the board says it, `05:18`, in this machine's zone. */
function clockWords(at: number): string {
  const time = new Date(at);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

/** A state in words: `処理中`, `待機 (オフ)`, `未読 (カード未読)`; none: nothing. */
export function taskStateWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  const word = TASK_STATE_WORDS[state.kind];
  if (state.kind === "waiting")
    return `${word} (${waitReasonWords(state.why)})`;
  if (state.kind === "unread")
    return `${word} (${UNREAD_CARDS}: ${cardsUnreadWords(state.why)})`;
  return word;
}

/** The screen's word for a task whose cards are not read, by why. */
const UNREAD_DISPLAY_WORDS: Readonly<Record<CardsUnread["kind"], string>> = {
  reading: "読込中",
  failed: "読込失敗",
  held: "読込待ち",
};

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
    unread: UNREAD_DISPLAY_WORDS.reading,
    waiting: "待機",
    done: "完了",
    neglected: "放置",
  };

/**
 * A 処理中 task held for a member's run slot (`TaskWire.queued`), as every
 * view marks it beside its state — never a state of its own: it is counted,
 * notified and handled as 処理中. `QUEUED_WORDS` is the screen's mark,
 * `QUEUED_TEXT_WORDS` the Japanese a line of text says it in (beside
 * `TASK_STATE_WORDS`), `QUEUED_TITLE` its tooltip.
 */
export const QUEUED_WORDS = "キュー待ち";

/**
 * A task whose close or drop is held at work left in its worktrees
 * (`TaskWire.cleanupHold`), marked beside its state whatever it is (the
 * leader's turn on it is 確認中, its question to the person 回答待ち):
 * `CLEANUP_HELD_WORDS` on the screen, `CLEANUP_HELD_TITLE` its tooltip.
 */
export const CLEANUP_HELD_WORDS = "後片付け保留";
export const CLEANUP_HELD_TITLE =
  "後片付け保留: クローズ（または破棄）は決まったが、ワークツリーに残った作業のため後片付けを止めた。何も捨てていない。リーダーが処理する（task cleanup）。";
export const QUEUED_TEXT_WORDS = "キュー待ち";
export const QUEUED_TITLE =
  "キュー待ち: 進行中だが、メンバーの実行は実行枠（max_running）の空き待ち — まだ実行していない";

/** Why a task's cards are not read, in words (`CardsUnread`). */
export function cardsUnreadWords(why: CardsUnread): string {
  switch (why.kind) {
    case "reading":
      return "GitHub から読み込み中";
    case "failed":
      return `GitHub から読めない: ${why.reason} (巡回ごとに読み直す)`;
    case "held":
      return why.words;
  }
}

/**
 * A state in words for the screen: `In progress`, `Waiting`; none: nothing.
 * Waiting is one word whatever holds it (gate, cards, blocked, parked): the
 * reason stays in `taskStateWords` for the CLI and in the task's facts.
 * Cards not read are 読込中 (a read on its way), 読込失敗 (it failed) or
 * 読込待ち (the rate limit), never `Waiting`: nothing is known to hold the
 * task.
 */
export function taskStateDisplayWords(state: TaskState | undefined): string {
  if (state === undefined) return "";
  if (state.kind === "unread") return UNREAD_DISPLAY_WORDS[state.why.kind];
  return TASK_STATE_DISPLAY_WORDS[state.kind];
}

/** A task's workflow facts, as `TaskWire.workflow` carries them. */
export interface WorkflowStepFacts {
  readonly project: string;
  readonly status: "matched" | "unmatched" | "unread" | "ambiguous";
  readonly name?: string | undefined;
  readonly candidates?: readonly string[] | undefined;
  /** `unread`: why (absent: a read on its way). */
  readonly unread?: CardsUnread | undefined;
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
      return { step: "ステップ未確定", project, anomaly: true };
    case "ambiguous":
      return {
        step: `ステップ未確定 (${(workflow.candidates ?? []).join(" / ")})`,
        project,
        anomaly: false,
      };
    // A fact not read: read through at once, so 読み込み中 — or why not
    // (the read failed, the rate limit), as the task's state says it.
    case "unread": {
      const why = workflow.unread ?? { kind: "reading" };
      return {
        step: `ステップ未確定 (${cardsUnreadWords(why)})`,
        project,
        anomaly: why.kind === "failed",
      };
    }
  }
}
