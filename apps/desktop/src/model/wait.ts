/**
 * What an open task waits on, and what ends that (`docs/orchestrator.md`,
 * "What a task waits on"): one type for all of it, whoever asks — why it is
 * 待機, why its cards are 未読, what DevHub does next on a 放置 one, what
 * several tasks stand still on together, what a report says stands still.
 *
 * - **A hold** (`Hold`): something of the task's own, or of who has it, that
 *   ends when that changes: a terminal, the mode, a gate, a usage limit, its
 *   cards, work left in its worktrees.
 * - **A step** (`NextStep`): DevHub's own next move, or a thing that ends by
 *   itself. Each has a bound (`StepRule.limit`): one the passes still find
 *   due after that long is overdue, and the person is told — so a wait
 *   nobody thought of ends in a report too.
 * - **A retry**: an act of DevHub's that failed, tried again at the time it
 *   names (`failedAct.ts`), overdue once it keeps failing (`needsPerson`).
 * - **A shared cause** (`Cause`): what stops several tasks at once, said in
 *   one report between them (`causeOf`, `waitReports.ts`).
 *
 * Pure.
 */

import { BAR_GOES_TO } from "./troubles.js";
import type { AgentProfileKind } from "./agentProfile.js";
import type { GitHubItemId } from "./github.js";
import { NETWORK_WAITED_FOR } from "./forkWait.js";
import { type Moment } from "./taskMoment.js";
import type { TaskEnd } from "./tasks.js";
import { MINUTE_MS } from "./clock.js";
import {
  conditionOn,
  waitText,
  type Condition,
  type RowKind,
} from "./condition.js";
import type { CardsState } from "./cardTree.js";
import type { WorkflowReading } from "./projectWorkflow.js";
import { dateTime, timeOfDay } from "./clockTime.js";
import {
  ACT_WORDS,
  type FailureShown,
  type TaskAct,
  type FailedAct,
  stillFailing,
} from "./failedAct.js";
import type { ReasonReader } from "./refusal.js";
import { ROW_RULES, RUNG_WORDS, type Rung } from "./row.js";
import { DEVHUB_SUBJECT } from "./subject.js";
import { stopWords, type AgentStop } from "./agentReading.js";

export type Wait =
  /**
   * An agent bound to it is a terminal, whose turns DevHub cannot read:
   * nothing is said to it or of it until the person stops it, or opens the
   * work again as a GUI agent.
   */
  | { readonly kind: "terminal" }
  /** Its member is an open agent DevHub does not follow: nothing is sent to it. */
  | { readonly kind: "unfollowed" }
  /** The mode is off, and it is not pinned. */
  | { readonly kind: "off" }
  /** A predecessor before it in the plan is not satisfied: a task not done, a gate not met. */
  | { readonly kind: "gated" }
  /** Its member stopped at a usage limit, until the reset (`usage_limit`). */
  | {
      readonly kind: "usage";
      readonly cli: AgentProfileKind;
      readonly resetsAt?: number;
    }
  /**
   * Its member stands stopped by a failure (`Agent.stop`), until it gets
   * going again: a sign-in refused, its provider's or its CLI's, or DevHub's
   * own. `network`: this computer's network being away is what stopped it.
   */
  | {
      readonly kind: "stopped";
      readonly cli: AgentProfileKind;
      readonly why: AgentStop["kind"];
      readonly network?: true;
    }
  /** Its cards hold it: blocked, or in a workflow state that is paused. */
  | {
      readonly kind: "cards";
      readonly cards: Extract<CardsState, { kind: "blocked" | "held" }>;
    }
  /**
   * Its close or drop was decided and its cleanup stopped at work left in a
   * worktree (`Task.cleanupHold`): the leader settles it (`task cleanup`).
   */
  | { readonly kind: "cleanup"; readonly what: TaskEnd }
  /** This computer has no network, and nothing else holds it. */
  | { readonly kind: "network" }
  /** The one event that stands on it is muted: nothing is told, by the person's word. */
  | { readonly kind: "muted" }
  /** It is before the person already, in a report that stands on another task. */
  | { readonly kind: "reported" }
  /** An act of DevHub's for it failed, and is tried again at its time. */
  | { readonly kind: "retry"; readonly failed: FailureShown }
  /** No profile can run the leader turn about it (`PurposesExhausted`). */
  | { readonly kind: "no_profile" }
  /** A card GitHub does not show this token, by its key (`itemId`). */
  | { readonly kind: "card"; readonly key: GitHubItemId }
  /** Its event told on its next rung. */
  | {
      readonly kind: "tell";
      readonly rung: Rung;
      readonly event: RowKind;
    }
  /** The next pass: nothing of the task is recorded yet. */
  | { readonly kind: "pass" }
  /** Words of the person's or the leader's, on their way by the next pass. */
  | { readonly kind: "words" }
  /** A leader to take what is due, none running. `screening`: to judge its escalation. */
  | { readonly kind: "no_leader"; readonly screening?: true }
  /** Its escalation's draft, shown once its raiser's turn is over. */
  | { readonly kind: "draft" }
  /** Its escalation's screening, given by the next pass. */
  | { readonly kind: "screening" }
  /**
   * What GitHub says of its cards. `failed`: the read before failed, and is
   * due again; said until one has succeeded.
   */
  | { readonly kind: "github"; readonly failed?: FailureShown }
  /** GitHub's rate limit, until its reset; `words`: how it stands; `failed`: as `github`'s. */
  | {
      readonly kind: "rate_limit";
      readonly words?: string;
      readonly failed?: FailureShown;
    }
  /** The open agents' sessions, not read yet (a launch). */
  | { readonly kind: "sessions" }
  /** The watch on the background work its member left behind an ended turn. */
  | { readonly kind: "background" }
  /** Its close or drop, being carried out. */
  | { readonly kind: "closing" };

type Of<K extends Wait["kind"]> = Extract<Wait, { readonly kind: K }>;

/** What is done about the task next, by DevHub alone, within a bound. */
export type NextStep = Of<
  | "tell"
  | "pass"
  | "words"
  | "no_leader"
  | "draft"
  | "screening"
  | "github"
  | "rate_limit"
  | "sessions"
  | "background"
  | "closing"
>;

/** What the reading of a task's cards waits on, while they are not read. */
export type UnreadWait = Of<"github" | "rate_limit" | "network" | "retry">;

/**
 * What holds a task. `unread`: whether its cards hold it is not known, for
 * they are not read (`on`) — never folded into the holds DevHub knows of.
 */
export type Hold =
  | Of<
      | "terminal"
      | "unfollowed"
      | "off"
      | "gated"
      | "usage"
      | "stopped"
      | "cards"
      | "cleanup"
      | "network"
    >
  | { readonly kind: "unread"; readonly on: UnreadWait };

/** What stops several tasks at once, and is said in one report between them. */
export type Cause = Of<(typeof LONE_CAUSES)[number] | "card">;

/** The causes told from another by their kind alone. */
export const LONE_CAUSES = ["no_leader", "no_profile", "github"] as const;

/**
 * What a task waits on next, and whether that has lasted past what passes by
 * itself: the person is needed.
 */
export interface Due {
  readonly on: Wait;
  readonly overdue: boolean;
}

/**
 * What the reading of a task's cards waits on, while one is not read: this
 * computer's network; else the next try of a card whose read failed
 * (`failed`), unless its time passed with nobody trying it; else, saying still
 * what that one failed with, the rate limit holding the reads on demand;
 * else GitHub's answer.
 */
export function unreadOn(
  failed: FailedAct | undefined,
  { at, away, readsHeld }: Pick<Moment, "at" | "away" | "readsHeld">,
): UnreadWait {
  if (away) return { kind: "network" };
  if (failed !== undefined && stillFailing(failed, at))
    return { kind: "retry", failed };
  const last = failed === undefined ? {} : { failed };
  return readsHeld === undefined
    ? { kind: "github", ...last }
    : { kind: "rate_limit", words: readsHeld, ...last };
}

/**
 * How a task's cards hold it, by its standing from them (`cardsStateOf`);
 * undefined: they do not. `unread`: what their reading waits on.
 */
export function cardsHold(
  cards: CardsState,
  unread: () => UnreadWait,
): Hold | undefined {
  switch (cards.kind) {
    case "unknown":
      return { kind: "unread", on: unread() };
    case "blocked":
    case "held":
      return { kind: "cards", cards };
    default:
      return undefined;
  }
}

/** What there is to know of a step, whoever asks. */
export interface StepRule {
  /** How long it may stand not done before it is overdue. */
  readonly limitMs: number;
  /** What goes on with it. */
  readonly next: string;
  /** What stands still once it is overdue. */
  readonly stuck: string;
  /** What the person can do about it then. */
  readonly can?: string;
  /**
   * The causes it may be standing behind, as far as is known: a task at such
   * a step can still only wait for them to go (`onCause`). None: something of
   * its own has the task.
   */
  readonly behind: readonly ("leader" | "github")[];
}

/**
 * The steps. Ten minutes each, but where what it waits on says otherwise: a
 * leader that is not there is either being started again (seconds) or gone;
 * GitHub's rate limit resets within the hour; the watch on background work
 * looks every ten minutes, and a look that finds it going on starts the count
 * again.
 */
const STEPS: Readonly<Record<Exclude<NextStep["kind"], "tell">, StepRule>> = {
  pass: {
    limitMs: 10 * MINUTE_MS,
    next: "何をするか決める",
    stuck: "DevHub が次にすることを決められない",
    can: `DevHub の不具合です。急ぐなら、下のバーで${BAR_GOES_TO}に次の作業を頼んでください。`,
    behind: ["leader", "github"],
  },
  words: {
    limitMs: 10 * MINUTE_MS,
    next: "預かっている言葉を渡す",
    stuck: "メンバーかリーダーに渡す言葉が届かない",
    can: "相手のエージェントを開いて、入力を受け付けるか確かめてください。",
    behind: ["leader"],
  },
  no_leader: {
    limitMs: MINUTE_MS,
    next: "リーダーが動き出すのを待って、伝える",
    stuck: "リーダーが動いていない",
    behind: ["leader"],
  },
  draft: {
    limitMs: 10 * MINUTE_MS,
    next: "エスカレーションの下書きを、上げたエージェントの番が終わったら出す",
    stuck: "エスカレーションの下書きを出せない",
    behind: [],
  },
  screening: {
    limitMs: 10 * MINUTE_MS,
    next: "エスカレーションの代理判断を始める",
    stuck: "エスカレーションの代理判断が始まらない",
    behind: [],
  },
  github: {
    limitMs: 10 * MINUTE_MS,
    next: "GitHub からカードの状態を読み直す",
    stuck: "GitHub を読めない",
    behind: ["leader", "github"],
  },
  rate_limit: {
    limitMs: 70 * MINUTE_MS,
    next: "GitHub の利用制限が明けるのを待って、読み直す",
    stuck: "GitHub を読めない",
    behind: ["leader", "github"],
  },
  sessions: {
    limitMs: 10 * MINUTE_MS,
    next: "開いているエージェントの会話を読み終えるのを待つ",
    stuck: "開いているエージェントの会話を DevHub がまだ読めていない",
    can: "サイドバーでメンバーが開けるか確かめてください。",
    behind: ["leader", "github"],
  },
  background: {
    limitMs: 30 * MINUTE_MS,
    next: "メンバーが残したバックグラウンドの作業を見守る",
    stuck:
      "メンバーが番を終えたあとに残したバックグラウンドの作業を、DevHub が確かめられない",
    can: "メンバーを開いて、残っている作業が要るものか確かめてください。",
    behind: [],
  },
  closing: {
    limitMs: 10 * MINUTE_MS,
    next: "後片付け中",
    stuck: "決まっていた後片付けが終わらない",
    can: "タスクの worktree で止まっている処理がないか確かめてください。",
    behind: [],
  },
};

/** What there is to know of step `on`. */
export function stepRule(on: NextStep): StepRule {
  if (on.kind === "tell") {
    const what = `「${ROW_RULES[on.event].title}」を${RUNG_WORDS[on.rung]}に`;
    return {
      limitMs: 10 * MINUTE_MS,
      next: `${what}伝える`,
      stuck: `${what}伝えられない`,
      // Nothing is told before the task's cards are read again.
      behind: on.rung === "leader" ? ["leader", "github"] : ["github"],
    };
  }
  return on.kind === "no_leader" && on.screening === true
    ? {
        ...STEPS.no_leader,
        next: "リーダーが動き出すのを待って、エスカレーションの代理判断を任せる",
      }
    : STEPS[on.kind];
}

/** Whether `on` is a step: it stands within a bound. */
export function isStep(on: Wait): on is NextStep {
  return on.kind === "tell" || Object.hasOwn(STEPS, on.kind);
}

/** What a report on a wait of one task's own says of it: the act that keeps failing, or the step that stood. */
export type StallMark =
  | { readonly kind: "failed"; readonly act: TaskAct }
  | Of<"tell">
  | {
      readonly kind: "stood";
      readonly step: Exclude<Wait["kind"], "tell" | "retry" | Cause["kind"]>;
    };

/**
 * What `on` is told from another by: a report on it (`Trouble.condition`),
 * and how long the passes have found the same one due (`Stood`).
 */
export function waitMark(on: Wait): StallMark | Cause {
  switch (on.kind) {
    case "no_leader":
    case "no_profile":
    case "github":
      return { kind: on.kind };
    case "card":
      return { kind: on.kind, key: on.key };
    case "retry":
      return { kind: "failed", act: on.failed.act };
    case "tell":
      return { kind: on.kind, event: on.event, rung: on.rung };
    default:
      return { kind: "stood", step: on.kind };
  }
}

/** Whether `value` is one a report says stood; only a step has a bound to stand past (`StepRule`). */
export function isStoodStep(
  value: string,
): value is Exclude<NextStep["kind"], "tell" | Cause["kind"]> {
  return (
    Object.hasOwn(STEPS, value) && value !== "no_leader" && value !== "github"
  );
}

/** One key per wait told from another (`waitMark`). */
export const waitKey = (on: Wait): string => waitText(waitMark(on));

/** What the report on `cause` stands for: read by each pass off the tasks it stops. */
export function causeCondition(cause: Cause): Condition {
  return conditionOn(DEVHUB_SUBJECT, "shared_cause", cause);
}

/** The cause a report with `condition` is on; undefined: it is on none. */
export function causeReported(
  condition: Condition | undefined,
): Cause | undefined {
  return condition?.kind === "shared_cause" ? condition.marks : undefined;
}

/**
 * The cause a task waiting on `on` shares with others; undefined: `on` is its
 * own. `leader`: whether one is running to take a turn.
 */
export function causeOf(on: Wait, leader: boolean): Cause | undefined {
  switch (on.kind) {
    case "no_leader":
      return { kind: "no_leader" };
    case "github":
    case "rate_limit":
      return { kind: "github" };
    case "no_profile":
    case "card":
      return on;
    case "retry": {
      const { act, card } = on.failed;
      if (act === "words" || (act === "leader_turn" && !leader))
        return { kind: "no_leader" };
      if (act !== "read") return undefined;
      return card === undefined
        ? { kind: "github" }
        : { kind: "card", key: card };
    }
    default:
      return undefined;
  }
}

/** Whether `one` is cause `cause`. */
export function isCause(one: Cause | undefined, cause: Cause): boolean {
  return one !== undefined && waitKey(one) === waitKey(cause);
}

/** What stops the tasks of `cause`, in a few words. */
export function waitCauseWords(cause: Cause): string {
  switch (cause.kind) {
    case "no_profile":
      return "使えるプロファイルがない";
    case "card":
      return "GitHub からカードを読めない";
    case "no_leader":
    case "github":
      return STEPS[cause.kind].stuck;
  }
}

/** What a task waits on, in a clause: `オフ`, `前が未了`, `後片付けが失敗、05:18 に再試行`, `「…」をリーダーに伝える`, a paused workflow state's name. */
export function waitWords(on: Wait): string {
  switch (on.kind) {
    case "terminal":
      return "ターミナルのエージェント";
    case "unfollowed":
      return "追跡外のエージェント";
    case "off":
      return "オフ";
    case "gated":
      return "前が未了";
    case "cards":
      return on.cards.kind === "blocked" ? "ブロック中" : on.cards.state;
    case "muted":
      return "マスターが通知を止めた";
    case "network":
      return NETWORK_WAITED_FOR;
    case "reported":
      return "ほかのタスクに出ている報告への対応を待つ";
    case "retry":
      return `${ACT_WORDS[on.failed.act]}が失敗、${timeOfDay(on.failed.next)} に再試行`;
    case "cleanup":
      return `後片付け待ち: ${on.what === "完了" ? "完了した" : "外した"}が worktree に作業が残っている`;
    case "stopped":
      return `${stopWords(on.why, on.cli)}${on.why === "sign_in" ? "" : "で停止"}`;
    case "usage": {
      const limit = `${on.cli} の使用上限`;
      return on.resetsAt === undefined
        ? limit
        : `${limit}、${dateTime(on.resetsAt)} に再開`;
    }
    case "no_profile":
    case "card":
      return waitCauseWords(on);
    default:
      return stepRule(on).next;
  }
}

/** Why a task is 未読: a card of it not read from GitHub yet. */
export const UNREAD_CARDS = "カード未読";

/** What holds a task, in words. */
export function holdWords(hold: Hold): string {
  return hold.kind === "unread" ? UNREAD_CARDS : waitWords(hold);
}

/** That a task's workflow step is not decided, before why (`workflowStepWords`). */
export const STEP_UNDECIDED = "ステップ未確定";

/**
 * Why `reading` decides no step for a task, and what will, in words to
 * `reader`; `unread`: what the reading of its cards waits on.
 */
export function workflowStepWords(
  reading: Exclude<WorkflowReading, { readonly kind: "matched" }>,
  unread: UnreadWait,
  reader: ReasonReader,
): string {
  switch (reading.kind) {
    case "unmatched":
      return "どの工程にも当てはまらない。GitHub で Issue のレーンか担当者を、入れたい工程に合わせる";
    case "ambiguous":
      return `複数の工程に当てはまる (${reading.candidates.map((one) => one.name).join(" / ")})。DevHub が 1 つを選ばなければ、GitHub で Issue のレーンか担当者を 1 つの工程だけに合わせる`;
    case "notRead":
      return `${unreadWords(unread, reader)}。読めれば決まるので待つ`;
  }
}

/** What was not read from GitHub, for `why`. */
export const notReadFromGitHub = (why: string): string =>
  `GitHub から読めない: ${why}`;

/** Why a task's cards are not read, in words to `reader`: what the last read failed with, and what the next waits on. */
export function unreadWords(on: UnreadWait, reader: ReasonReader): string {
  const failed = (one: FailureShown, next: string) =>
    `${notReadFromGitHub(one.reason[reader])}（${next}）`;
  switch (on.kind) {
    case "github":
      return on.failed === undefined
        ? "GitHub から読み込み中"
        : failed(on.failed, "読み直し中");
    case "retry":
      return failed(on.failed, `${timeOfDay(on.failed.next)} に読み直す`);
    case "rate_limit": {
      const words = on.words ?? waitWords(on);
      return on.failed === undefined ? words : failed(on.failed, words);
    }
    case "network":
      return "このマシンがネットワークにつながっていない（つながれば読む）";
  }
}
