/**
 * The kinds of escalation (`escalations.ts`): what each is about, the words
 * on its card, the answers it is given with a button, and the one thing
 * DevHub does by rule on one of them (`KIND_CARDS`).
 */

import { type GitHubItemId, pullPage, linkId } from "./github.js";
import type { Escalation } from "./escalations.js";
import { IRREVERSIBLE } from "./irreversibleActs.js";
import { sameList } from "./sameList.js";
import { isOneOf } from "./oneOf.js";
import type { Raised } from "./raised.js";
import {
  type RowKind,
  isRowKind,
  type Condition,
  isOfCard,
} from "./condition.js";
import { OPTIONS_MAX, refuse } from "./escalationChecks.js";
import { PERMISSION_ASKED } from "./requestChoices.js";

const TO_BE_MENDED = "直してほしい";

const GO_AHEAD = "すすめてよい";

const SHOW_EVIDENCE =
  "証拠 (実際の出力、テストや CI の結果、スクリーンショット、PR) を見せる。";

/**
 * What an agent asks (`escalation new`; `askedKind` says which it is). A DevHub bug is no escalation: it is a
 * trouble (`model/troubles.ts`).
 */
export const ASKED_KINDS = ["question", "approval", "suppress_event"] as const;

export type AskedKind = (typeof ASKED_KINDS)[number];

/**
 * A kind is **what DevHub does by rule on its answer**, and nothing else:
 * `question` is the base case, nothing, and every other is a question whose
 * first button has DevHub do one thing besides delivering the answer.
 */
export const ESCALATION_KINDS = [
  ...ASKED_KINDS,
  "done",
  "usage_limit",
  "browser_handover",
  "credential_question",
] as const;

export type EscalationKind = (typeof ESCALATION_KINDS)[number];

/**
 * Whether an agent's escalation of `kind` is held for screening on its way up
 * one level (`docs/orchestrator.md`, "Screening: the screener, then the
 * leader"). What DevHub raises by rule (`raiseByDevhub`) never comes here.
 */
export function screenedKind(kind: EscalationKind): boolean {
  return kind !== "done" && kind !== "approval";
}

export const STEP_OR_EVENT =
  "--step と --event は一緒に使えません。エスカレーションで聞くのは 1 つ (工程の許しか、イベントの消音) です。どちらかにしてください。";

export function askedKind(request: {
  readonly step?: string;
  readonly suppress?: unknown;
}): AskedKind {
  if (request.step !== undefined && request.suppress !== undefined)
    refuse(STEP_OR_EVENT);
  if (request.step !== undefined) return "approval";
  if (request.suppress !== undefined) return "suppress_event";
  return "question";
}

/** `askedKind`'s reading, said back. */
export const ASKED_KIND_FLAG: Readonly<Record<AskedKind, string | undefined>> =
  {
    question: undefined,
    approval: "--step",
    suppress_event: "--event",
  };

/** Those whose buttons are their own by rule: they take no `--option`. */
export function ruledKinds(): readonly AskedKind[] {
  return ASKED_KINDS.filter((kind) => KIND_CARDS[kind].options !== undefined);
}

export function problemsText(problems: readonly string[]): string {
  if (problems.length === 1) return problems[0]!;
  return `直すことが ${String(problems.length)} つあります。すべて直してから上げ直してください:\n${problems.map((one, index) => `${String(index + 1)}. ${one}`).join("\n")}`;
}

/**
 * A kind with buttons of its own takes no others. Its own, passed as they are
 * (`task done`'s), are no problem.
 */
export function optionsProblem(
  kind: EscalationKind,
  options: readonly string[] | undefined,
): string | undefined {
  const own = KIND_CARDS[kind].options;
  if (own === undefined || options === undefined || options.length === 0)
    return undefined;
  if (sameList(options, own)) return undefined;
  const flag = (ASKED_KIND_FLAG as Partial<Record<EscalationKind, string>>)[
    kind
  ];
  return `${OPTION_IS_FOR}です。${flag === undefined ? "この" : `${flag} の`}問いのボタンは規則で ${own.map((one) => `「${one}」`).join("/")} と決まり、最初のものが規則で働きます。--option を外してください。`;
}

export function isEscalationKind(kind: string): kind is EscalationKind {
  return isOneOf(ESCALATION_KINDS, kind);
}

/** One thing said in both languages: Japanese for the charter and the texts DevHub injects, English for the skills, `--help` and the spec. */
export interface Words {
  readonly ja: string;
  readonly en: string;
}

/** What a special button has DevHub do by rule, before the answer goes to the leader. */
export type SpecialEffect =
  | "close"
  | "approve"
  | "wait_reset"
  | "reopen"
  | "suppress"
  | "decline_browser"
  | "decline_credential";

export interface SpecialButton {
  readonly button: string;
  readonly effect: SpecialEffect;
  /** What DevHub does by rule, in the spec's words. */
  readonly does: string;
  /**
   * Whether a leader has anything left to act on once DevHub has done it
   * (`toLeader`): false when DevHub's rule settles everything that follows the
   * button — the task closed, the member resumed or let go on by DevHub, or the
   * leader told by its own notice (`start_member`); true when the rule only
   * records a fact (a step approved, an event muted) and the member, stopped on
   * its question, goes on only when a leader tells it.
   */
  readonly leaderActs: boolean;
}

/**
 * A kind's card (`docs/orchestrator.md`, "The kinds"): the one place a kind is
 * read from. Everything else about an escalation is the same for every kind.
 */
export interface KindCard {
  readonly kind: EscalationKind;
  readonly means: Words;
  readonly examples?: Words;
  /** In words, for the spec's table; nothing branches on it. */
  readonly raisedBy: string;
  /** How it is listed in `DEVHUB_RAISES`, for a kind DevHub raises by its rules. */
  readonly devhubs?: string;
  /** Absent: the raiser's own, or none. */
  readonly options?: readonly string[];
  readonly specials?: readonly SpecialButton[];
  /**
   * Set for a kind answered with its buttons alone: why, and how it is answered
   * (`answerEscalation` refuses words with it, and the composer says it in
   * place of the field).
   */
  readonly buttonsOnly?: string;
  /** What a member is told besides, raising it (the member's skill, in Japanese). */
  readonly memberNote?: string;
  /** How the member's skill names it, for a kind an agent asks. */
  readonly asked?: string;
}

export const LIMIT_WAIT = "上限回復まで待つ";
export const LIMIT_REOPEN = "閉じて開き直す";

export const BROWSER_DECLINE = "できない";

export const CREDENTIAL_DECLINE = "断る";

export const DONE_YES = "完了";
export const OPTION_IS_FOR = "--option はただの問いのボタン";
export const DONE_CLOSES = `マスターの「${DONE_YES}」でタスクが閉じる`;
/** Said of a workflow's state with `done = "auto"`. */
export const AUTO_CLOSES = "タスクがその状態に入るとすぐ DevHub が閉じる";
export const AUTO_DONE_TOO = "そこでの task done もすぐ閉じる";
/** Said of `task done` where the state's `done` asks nobody. */
export const CLOSES_UNASKED = `「${DONE_YES}」と同じにエスカレーションなしですぐ閉じる`;

export const SUPPRESS_YES = "通知を止めてよい";
export const SUPPRESS_NO = "通知を続ける";

/** Events a member is told of, as the refusal of another names them. */
const EVENT_EXAMPLES: readonly RowKind[] = [
  "ci_failing",
  "review_comments",
  "no_progress",
];

/**
 * Undefined: it may, whatever the event (`docs/orchestrator.md`, "Muting an
 * event: `suppress_event`").
 */
export function suppressRefusal(event: string): string | undefined {
  if (isRowKind(event)) return undefined;
  return `--event ${JSON.stringify(event)} は DevHub が知らせるイベントではありません。通知に出た名前 (${EVENT_EXAMPLES.join("、")} …) で指定してください。`;
}

export const SUPPRESS_ONLY =
  "消音するイベント (--event、--pr) を付けると、そのイベントの消音のエスカレーションになります。ほかのもの (--step) は外してください。";

export const SUPPRESS_NEEDS =
  "イベントの消音には --event <イベントの種類> を付けてください (1 つの PR についてだけなら --pr <URL> も): 自分のタスクのどのイベントを消音するかです。";

/** An event of the task by its kind. */
export interface EventSuppression {
  readonly event: RowKind;
  /** On that card of the task alone. Absent: every row of that kind on the task. */
  readonly cardId?: GitHubItemId;
}

/** None where DevHub tells no such event. */
export function suppressionOf(
  event: string,
  /** By its id or its page. */
  card: string | undefined,
): EventSuppression | undefined {
  return isRowKind(event)
    ? { event, ...(card === undefined ? {} : { cardId: linkId(card) }) }
    : undefined;
}

/**
 * As it is asked (`--event`, `--pr`): `checkSuppression` makes an
 * `EventSuppression` of it.
 */
export interface Suppressing {
  readonly event: string;
  /** The pull request's own page. */
  readonly pull?: string;
}

export function askedMute({ event, cardId }: EventSuppression): Suppressing {
  return { event, ...(cardId === undefined ? {} : { pull: pullPage(cardId) }) };
}

export function muteWords(one: EventSuppression): string {
  const { event, pull } = askedMute(one);
  return pull === undefined ? event : `${event} (${pull})`;
}

/**
 * `Task.suppressed` (`docs/orchestrator.md`, "Muting an event:
 * `suppress_event`").
 */
export interface SuppressedEvent extends EventSuppression {
  /** What the person allowed it on. */
  readonly by: Raised;
  readonly at: number;
}

export function sameMute(a: EventSuppression, b: EventSuppression): boolean {
  return a.event === b.event && a.cardId === b.cardId;
}

export function withMute(
  mutes: readonly SuppressedEvent[],
  mute: SuppressedEvent,
): readonly SuppressedEvent[] {
  return [...mutes.filter((one) => !sameMute(one, mute)), mute];
}

export function mutes(one: EventSuppression, row: Condition<RowKind>): boolean {
  return (
    one.event === row.kind &&
    (one.cardId === undefined || isOfCard(row, one.cardId))
  );
}

export const KIND_CARDS: Readonly<Record<EscalationKind, KindCard>> = {
  question: {
    kind: "question",
    means: {
      ja: "自分では決められず、マスターにしかできない判断・許し・作業",
      en: "anything you cannot settle yourself that only the master can: a judgement, a permission, something only they can do",
    },
    examples: {
      ja: `方針の確認、${IRREVERSIBLE.ja}、マスターにしかない認証情報やアクセス (秘密そのものは書かない)`,
      en: `a policy check, ${IRREVERSIBLE.en}, a login, credential or access only the master has (never the secret itself)`,
    },
    asked: "ただの問い",
    raisedBy:
      "a member or the leader (`escalation new` with neither `--step` nor `--event`); DevHub, for a member's CLI's permission prompt or question (the leader's `agent forward` too)",
    devhubs: `CLI の${PERMISSION_ASKED}・質問`,
    memberNote: `マスターに聞くことの基本形: \`escalation new --task N --title "顧客に連絡してよいか" --body -\`。ボタンは自分で付ける (\`--option TEXT\` を繰り返す。${String(OPTIONS_MAX)} つまで)。どの答えも何も記録せず、あなたかリーダーに届く。何が要るか、どこで (どのマシン、どのコマンド)、答えのあと何が進むかを書く。秘密そのものは書かない。${SHOW_EVIDENCE}`,
  },
  approval: {
    kind: "approval",
    means: {
      ja: "ワークフローの工程を通る許し (--step <工程>)",
      en: "the approval to pass a step of the task's workflow (`--step <step>`)",
    },
    examples: {
      ja: "状態の approval (入るとき) か exit_approval (出るとき) の工程",
      en: "a state's `approval` (entering it) or `exit_approval` (leaving it)",
    },
    asked: "工程の承認 (`--step S`)",
    raisedBy: "a member or the leader (`escalation new … --step S`)",
    options: [GO_AHEAD, TO_BE_MENDED],
    specials: [
      {
        button: GO_AHEAD,
        effect: "approve",
        leaderActs: true,
        does: 'records the step (`Task.approvals`), which lets the task pass the state that needs it once ("Workflows")',
      },
    ],
    memberNote: `タスクのワークフローの工程を名指す問い (\`--step <工程>\`: 状態の \`approval\` = 入るとき、\`exit_approval\` = 出るとき。\`task show\` が示す)。ワークフローにない工程は断られる。マスターの「${GO_AHEAD}」で承認が記録され、タスクはその工程を一度だけ通れる (工程を出ると使い切る)。${SHOW_EVIDENCE}`,
  },
  done: {
    kind: "done",
    means: {
      ja: "作業が終わり、残りがない",
      en: "the work is finished, nothing left",
    },
    raisedBy: "`task done` (never `escalation new`)",
    options: [DONE_YES, TO_BE_MENDED],
    specials: [
      {
        button: DONE_YES,
        effect: "close",
        leaderActs: false,
        does: 'the task is closed at once, by rule, with the cleanup ("Completion")',
      },
    ],
  },
  usage_limit: {
    kind: "usage_limit",
    means: {
      ja: "メンバーの CLI が使用上限に達して止まった",
      en: "a member's CLI stopped at its plan's usage limit",
    },
    examples: {
      ja: "上限に達した CLI、リセット時刻、止まったタスク",
      en: "which CLI, when the limit resets, the task it stopped",
    },
    raisedBy: "DevHub",
    devhubs: "使用上限",
    options: [LIMIT_WAIT, LIMIT_REOPEN],
    specials: [
      {
        button: LIMIT_WAIT,
        effect: "wait_reset",
        leaderActs: false,
        does: 'nothing more: the task already waits on the reset holding no slot (`max_running`), and DevHub resumes its member on its session once the limit resets ("Usage limits")',
      },
      {
        button: LIMIT_REOPEN,
        effect: "reopen",
        leaderActs: false,
        does: 'DevHub closes the agent and takes it off the task; the leader, told the task has no member (`start_member`), starts the next on a profile it chooses, and the handover waits on the task for it ("Usage limits")',
      },
    ],
  },
  suppress_event: {
    kind: "suppress_event",
    means: {
      ja: "DevHub の通知が誤りなので、そのイベントを止めてよいか",
      en: "muting an event of the task DevHub keeps telling, believed wrong",
    },
    examples: {
      ja: "作業の外の原因 (外部サービスの障害など) で落ち続ける CI の ci_failing",
      en: "ci_failing for a CI that fails from a cause outside the work, such as an external service",
    },
    asked: "通知を止める (`--event KIND [--pr URL]`)",
    raisedBy:
      "a member or the leader (`escalation new … --event KIND [--pr URL]`)",
    options: [SUPPRESS_YES, SUPPRESS_NO],
    specials: [
      {
        button: SUPPRESS_YES,
        effect: "suppress",
        leaderActs: true,
        does: 'the event is no longer told (`Task.suppressed`) until its condition is read false once, or the task ends ("Muting an event: `suppress_event`")',
      },
    ],
    memberNote: `DevHub の通知が誤っていると考えるとき (作業の外の原因で落ち続ける CI など)、通知が名指したとおりにイベントを書く (\`--event ci_failing\` など。1 つの PR についてだけなら \`--pr URL\`)。マスターの「${SUPPRESS_YES}」で、条件が一度偽と読まれるまで止まる。ほかの答えなら通知は続く。`,
  },
  browser_handover: {
    kind: "browser_handover",
    means: {
      ja: "メンバーがブラウザの操作をマスターに頼んで待っている",
      en: "a member waits for the person to operate DevHub's browser",
    },
    examples: {
      ja: "サインイン、2 要素認証、CAPTCHA",
      en: "a sign-in, 2FA, a captcha",
    },
    raisedBy: "DevHub (a member's `devhub --tell browser ask …`)",
    devhubs: "ブラウザの引き継ぎ",
    options: [BROWSER_DECLINE],
    specials: [
      {
        button: BROWSER_DECLINE,
        effect: "decline_browser",
        leaderActs: false,
        does: "DevHub declines the agent's `browser ask` with the person's words (any answer does), and the agent goes on at once; handing the browser back in the browser is the other answer: it closes the escalation and the agent resumes (\"Handing the browser to the person\")",
      },
    ],
  },
  credential_question: {
    kind: "credential_question",
    means: {
      ja: "メンバーがシークレットを使おうとして、DevHub の質問へのマスターの答えを待っている",
      en: "a member waits for the person to answer DevHub's question about a secret",
    },
    examples: {
      ja: "ログイン情報の入力、シークレットを渡すコマンド、SSH のパスワード",
      en: "filling a login, a command run with a secret, an SSH password",
    },
    raisedBy: "DevHub (its question about a secret, for a member)",
    devhubs: "シークレットの質問",
    options: [CREDENTIAL_DECLINE],
    buttonsOnly: `ここには文章を書けません（書いたものは残り、リーダーも読みます）。「${CREDENTIAL_DECLINE}」を押すか、DevHub のウインドウに出ている確認のフォームで答えてください。`,
    specials: [
      {
        button: CREDENTIAL_DECLINE,
        effect: "decline_credential",
        leaderActs: false,
        does: "DevHub answers its question with the person's no, and the agent is told so and goes on at once; every other answer is given on the question itself, on its task or on the card in the agent's conversation, and closes the escalation (\"A question about a secret\")",
      },
    ],
  },
};

export const DEVHUB_RAISES = ESCALATION_KINDS.flatMap(
  (kind) => KIND_CARDS[kind].devhubs ?? [],
).join("、");

export const APPROVAL_OPTIONS = KIND_CARDS.approval.options!;
export const APPROVE_YES = KIND_CARDS.approval.specials![0]!.button;

/** The answer that takes the recommendation. */
export const YES_REPLY = "はい（推奨どおり）";

/**
 * The one quick reply of a question with no buttons and no recommendation:
 * the person acknowledges it in one press,
 * and can still answer in words.
 */
export const OK_REPLY = "OK";

const APPROVING: readonly SpecialEffect[] = ["approve", "close", "suppress"];

/** Undefined: the kind asks no yes of its own. */
export function approveAnswer(kind: EscalationKind): string | undefined {
  return (KIND_CARDS[kind].specials ?? []).find((one) =>
    APPROVING.includes(one.effect),
  )?.button;
}

/**
 * Its options, with 「はい」 first where its recommendation names none of them.
 * One with none of these still has 「OK」, so every question can be answered in
 * one press.
 */
export function escalationQuickReplies(
  escalation: Pick<Escalation, "question" | "recommendation">,
): readonly string[] {
  const options = escalation.question.options ?? [];
  const replies =
    escalation.recommendation !== undefined &&
    escalation.recommendation.option === undefined
      ? [YES_REPLY, ...options]
      : options;
  return replies.length === 0 ? [OK_REPLY] : replies;
}

export function recommendedReply({
  recommendation,
}: Pick<Escalation, "recommendation">): string | undefined {
  return recommendation && (recommendation.option ?? YES_REPLY);
}

/**
 * An escalation's answers by their role (`docs/design-language.md`, "The order
 * of answers"), the one definition every surface draws from: the answer that
 * goes on is the recommended one, else the kind's approving answer.
 */
export function escalationAnswers(
  escalation: Pick<Escalation, "kind" | "question" | "recommendation">,
): {
  readonly default: string | undefined;
  readonly alternatives: readonly string[];
} {
  const replies = escalationQuickReplies(escalation);
  const recommended = recommendedReply(escalation);
  const approve =
    escalation.kind === undefined ? undefined : approveAnswer(escalation.kind);
  const goesOn = [recommended, approve].find(
    (one) => one !== undefined && replies.includes(one),
  );
  return {
    default: goesOn,
    alternatives: replies.filter((one) => one !== goesOn),
  };
}

/** Undefined: the raiser's own. */
export function kindOptions(
  kind: EscalationKind,
): readonly string[] | undefined {
  return KIND_CARDS[kind].options;
}
