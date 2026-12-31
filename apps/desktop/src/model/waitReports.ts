/**
 * What the person is told of a task that waits past what passes by itself
 * (`Due.overdue`; `docs/orchestrator.md`, "放置 is said with what acts next"):
 * its own report, or the one on a cause several tasks share ("One cause, one
 * report").
 */

import type { AgentId } from "./ids.js";
import { quoted } from "./markdownQuote.js";
import { taskMark, taskTag, type TitledTask } from "./orchestrationNumbers.js";
import { CARD_ACCESS_WORDS } from "./projectStatus.js";
import { cutTo } from "./cutText.js";
import { MINUTE_MS } from "./clock.js";
import {
  purposePlace,
  skippedList,
  type PurposePick,
} from "./orchestratorPurposes.js";
import type { RowKind } from "./condition.js";
import { clockTime } from "./clockTime.js";
import { TITLE_LIMIT } from "./escalationChecks.js";
import {
  ACT_WORDS,
  HELD_UNTIL_ON,
  LEADER_CAN,
  type FailedAct,
  type TaskAct,
  IT_TAKES_WORDS,
} from "./failedAct.js";
import {
  ROW_RULES,
  RUNG_WORDS,
  type ReportWords,
  type RungTold,
  CAN_HEADING,
} from "./row.js";
import type { TaskMoment } from "./taskMoment.js";
import { taskStateOf } from "./taskState.js";
import {
  TROUBLE_BUTTONS,
  type Trouble,
  BAR_REACHES,
  CLOSES_ITSELF,
} from "./troubles.js";
import {
  causeOf,
  waitCauseWords,
  isCause,
  isStep,
  stepRule,
  type Cause,
  type Due,
  type NextStep,
  type Wait,
} from "./wait.js";

const TRIED_HEADING = "## DevHub が試したこと";

/**
 * For a delivery held by its profiles' limits: the one purpose a delivery has
 * (`deliveryPurpose`) is a gate's check.
 */
export const ADD_A_PROFILE = `急ぐなら、${purposePlace("gate_checker")}に別の CLI のプロファイルを足してください。`;

/** In `Trouble.tasks`, or in `Trouble.resting`. */
export type OnCause = "stands" | "rests";

/**
 * How the open report on `cause` has a task after this pass, which had it as
 * `was`; undefined: no more, the cause shown gone for it (`gone`). `due`: what
 * the pass has to bring on for it (`dueOf`).
 *
 * Not shown gone, it stands on the task while that can only wait for the cause
 * to go, as far as is known, and rests while it is at work or something else
 * has it.
 */
export function onCause(
  cause: Cause,
  was: OnCause,
  moment: TaskMoment,
  due: Due | undefined,
  gone: boolean,
): OnCause | undefined {
  const { leaderId: leader } = moment.now;
  if (due !== undefined && isCause(causeOf(due.on, leader), cause))
    return "stands";
  if (gone) return undefined;
  const state = taskStateOf(moment, { trying: true });
  if (state.kind === "waiting" && state.on.kind === "off") return was;
  // A leader turn about it is queued or starting: the try itself.
  if (state.kind === "checking" && cause.kind === "no_profile") return "stands";
  return due !== undefined && waitsBehind(cause, due, leader)
    ? "stands"
    : "rests";
}

/** Of a task that is not due on `cause` itself. */
function waitsBehind(
  cause: Cause,
  due: Due,
  leaderId: AgentId | undefined,
): boolean {
  const { on, overdue } = due;
  // Held by another cause first: nothing is known of this one.
  if (overdue || !isStep(on)) return causeOf(on, leaderId) !== undefined;
  return stepRule(on).behind.includes(
    cause.kind === "github" || cause.kind === "card" ? "github" : "leader",
  );
}

/**
 * Whether what stands still on `on` is the task's escalation, not before the
 * person yet: it stands still itself, or the leader who would judge it cannot
 * be reached.
 */
export function holdsEscalation(on: Wait): boolean {
  switch (on.kind) {
    case "retry":
      return on.failed.act === "screening" || on.failed.act === "leader_turn";
    case "no_leader":
      return on.screening === true;
    case "draft":
    case "screening":
    case "no_profile":
      return true;
    default:
      return false;
  }
}

const ACT_CAN: Readonly<Partial<Record<TaskAct, string>>> = {
  cleanup:
    "上の理由を取り除いてください（worktree で動いている処理を止める、権限を直す、保存していないエディタを保存するなど）。取り除けば、次に試したときに片付いて、このタスクもこの報告もひとりでに閉じます。",
  leader_turn: LEADER_CAN,
  send: `メンバーを開いて、${IT_TAKES_WORDS}`,
  question: "メンバーを開いて、待っている質問があれば直接答えてください。",
  screening: "この下のエスカレーションに、直接答えてください。",
  wait_check:
    "メンバーを開いて、長いターンが進んでいるかを確かめてください。このタスクの作業は止めていません。",
};

/** Before it told the person. */
export interface Tried {
  /** Oldest first. */
  readonly rungs: readonly (Pick<RungTold, "to" | "at" | "failed"> & {
    readonly event: RowKind;
  })[];
  /** When it was a step: how long it stood, in ms. */
  readonly stood?: number;
}

export type OwnWait = NextStep | Extract<Wait, { readonly kind: "retry" }>;

/**
 * The report on a task that waits on `on`, overdue and its own (`causeOf`).
 * `reason`: the failure it quotes.
 */
export function ownReport(
  task: TitledTask,
  on: OwnWait,
  tried: Tried,
  shown: Pick<ReportWords, "now">,
): Pick<Trouble, "title" | "markdown" | "reason"> {
  const ref = taskMark(task.number);
  const failed = on.kind === "retry" ? on.failed : undefined;
  const { stuck: why, can } =
    on.kind === "retry"
      ? {
          stuck: `${ACT_WORDS[on.failed.act]}が ${String(on.failed.tries)} 回続けて失敗している`,
          can: ACT_CAN[on.failed.act],
        }
      : stepRule(on);
  const held = failed?.held === true;
  const tries = [
    ...tried.rungs.map(
      (one) =>
        `- ${clockTime(one.at, shown.now)}: 「${ROW_RULES[one.event].title}」を${RUNG_WORDS[one.to]}に${one.failed === true ? "伝えようとしたが、その番が失敗した" : "伝えた"}`,
    ),
    ...(tried.stood === undefined
      ? []
      : [
          `- 次の一手を ${String(Math.max(1, Math.round(tried.stood / MINUTE_MS)))} 分のあいだ、巡回ごとに試した`,
        ]),
    ...(failed !== undefined
      ? [
          `- ${ACT_WORDS[failed.act]}を ${String(failed.tries)} 回続けて試し、すべて失敗した（最後は ${clockTime(failed.at, shown.now)}）`,
          held
            ? `- モードがオフなので、いまは試していない。${HELD_UNTIL_ON}`
            : `- 次は ${clockTime(failed.next, shown.now)} に試す。間隔をあけて、成功するまで何度でも試す`,
        ]
      : []),
  ];
  return {
    ...(failed !== undefined ? { reason: failed.reason } : {}),
    title: cutTo(
      failed !== undefined
        ? `${ref} の${why}`
        : `放置から進められない: ${ref} ${why}`,
      TITLE_LIMIT,
    ),
    markdown: [
      "## 問題",
      failed !== undefined
        ? `「${task.title}」（${ref}）の${why}。最後の失敗の理由:`
        : `「${task.title}」（${ref}）は誰も動かしておらず、DevHub もこれ以上進められません: ${why}。`,
      ...(failed !== undefined ? ["", quoted(failed.reason.shown)] : []),
      "",
      TRIED_HEADING,
      ...(tries.length === 0 ? ["- まだ誰にも何も伝えていない"] : tries),
      "",
      CAN_HEADING,
      ...(can === undefined ? [] : [`- ${can}`]),
      `- 「${TROUBLE_BUTTONS.retry}」: ${
        failed !== undefined
          ? held
            ? `この報告を閉じ、${ACT_WORDS[failed.act]}を、オンにしたときにもう一度試す。また失敗すれば、すぐに上がる。`
            : `${ACT_WORDS[failed.act]}を、いますぐもう一度試す。成功すれば、${CLOSES_ITSELF.note}`
          : "止まっているところを、いまもう一度試す。"
      }`,
      `- 「${TROUBLE_BUTTONS.close}」: この報告を閉じる。${
        failed !== undefined
          ? `${held ? "オンにすると DevHub はまた試し" : "DevHub は試し続け"}、また続けて失敗すれば、また上がる。`
          : "まだ進められなければ、また上がる。"
      }`,
      ...(failed?.act === "cleanup"
        ? []
        : [`- ${BAR_REACHES}もう要らないタスクなら、完了にするか外す。`]),
    ].join("\n"),
  };
}
export interface CauseReading {
  /** The person said that they know: it offers that no more. */
  readonly seen: boolean;
  /** By number. */
  readonly tasks: readonly TitledTask[];
  /** `github`, `card`: the reads that failed on it, any order. */
  readonly failed: readonly FailedAct[];
  /** `card`: its URL. */
  readonly url?: string | undefined;
  /** `no_profile`: until when, and what each profile tried is out for. */
  readonly profiles?:
    | Pick<Extract<PurposePick, { kind: "exhausted" }>, "until" | "skipped">
    | undefined;
  readonly now: number;
}

const stoppedBecause = (cause: Parameters<typeof waitCauseWords>[0]) =>
  `${waitCauseWords(cause)}ので、タスクが止まっている`;

const GOES_ON = `DevHub が続きを伝え、${CLOSES_ITSELF.message}`;
const UNDECIDED = "DevHub は次のことを決められません。";

function causeText(
  cause: Cause,
  read: CauseReading,
): {
  readonly title: string;
  readonly what: string;
  readonly can: string;
  readonly retry: string;
} {
  switch (cause.kind) {
    case "no_leader":
      return {
        title: stoppedBecause(cause),
        what: "次はリーダーに伝える番ですが、Orchestrator（リーダー）が動いていません。",
        can: `Orchestrator を起動してください。起動すれば ${GOES_ON}`,
        retry: "止まっているタスクすべてで、いまもう一度伝えてみる。",
      };
    case "no_profile": {
      const until = read.profiles?.until;
      return {
        title: stoppedBecause(cause),
        what: `リーダーの番を始められるプロファイルがありません${until === undefined ? "" : `（${clockTime(until, read.now)} に使えるようになる見込み）`}。伝えることは保留してあり、失われていません。`,
        can: `${ADD_A_PROFILE}使えるようになれば ${GOES_ON}`,
        retry:
          "保留している番をすべて、いまもう一度始めてみる。モードがオフの間は、オンにしたときに始める。",
      };
    }
    case "github":
      return {
        title: stoppedBecause(cause),
        what: `カードの今の状態を GitHub から読めないので、${UNDECIDED}`,
        can: `GitHub の稼働状況、このマシンから GitHub への接続（プロキシ、VPN）、トークンの期限を確かめてください。読めるようになれば DevHub が続きを進め、${CLOSES_ITSELF.message}`,
        retry: "止まっているタスクすべてのカードを、いまもう一度読む。",
      };
    case "card":
      return {
        title: cutTo(
          `${waitCauseWords(cause)}: ${read.url ?? cause.key}`,
          TITLE_LIMIT,
        ),
        what: `GitHub が ${read.url ?? "このカード"} を見せません（ないか、このトークンでは読めません）。カードの状態が分からないので、${UNDECIDED}`,
        can: `URL が正しいか、${CARD_ACCESS_WORDS}を確かめてください。要らないリンクなら、リーダーに外すよう頼んでください。読めれば、${CLOSES_ITSELF.message}`,
        retry: "このカードを、いまもう一度読む。",
      };
  }
}

/** `reason`: the failure it quotes. */
export function causeReport(
  cause: Cause,
  read: CauseReading,
): Pick<Trouble, "title" | "markdown" | "reason"> {
  const words = causeText(cause, read);
  const last = [...read.failed].sort((a, b) => b.at - a.at)[0];
  const tried = [
    ...(last === undefined
      ? []
      : [
          `- カードを読み直した。最後は ${clockTime(last.at, read.now)} に失敗した:`,
          "",
          ...last.reason.shown.split("\n").map((line) => `  > ${line}`),
          "",
          "- 間隔をあけて、読めるまで何度でも読み直す",
        ]),
    ...skippedList(read.profiles?.skipped ?? [], read.now),
  ];
  return {
    ...(last === undefined ? {} : { reason: last.reason }),
    title: words.title,
    markdown: [
      "## 問題",
      words.what,
      "",
      "## 止まっているタスク",
      ...read.tasks.map((one) => `- ${taskTag(one)}`),
      ...(tried.length === 0 ? [] : ["", TRIED_HEADING, ...tried]),
      "",
      CAN_HEADING,
      `- ${words.can}`,
      `- 「${TROUBLE_BUTTONS.retry}」: ${words.retry}原因が残っていれば、この報告のまま残る。`,
      ...(read.seen
        ? []
        : [
            `- 「${TROUBLE_BUTTONS.seen}」: 分かったことにする。この原因がなくなるまで、回答待ちに数えず、通知もしない。止まっているタスクには、理由と「${TROUBLE_BUTTONS.retry}」を出したままにする。原因がなくなったあとでまた起きたら、あらためて知らせる。`,
          ]),
    ].join("\n"),
  };
}
