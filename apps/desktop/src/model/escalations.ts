/**
 * Escalations (`docs/orchestrator.md`, "Escalations"): **anything that asks
 * the person for a judgement** — one store, one number space (`!N`), one
 * lifecycle, whoever raises it (a task's member, the leader, `task done`,
 * DevHub) and whatever it is about.
 *
 * **The principles** ("The principles"; statiolake/project-items#194,
 * #195, #199) — every kind and case below is an instance, none an
 * exception:
 *
 * 1. **Level.** What is raised for a condition — DevHub's
 *    (`Escalation.condition`: a CLI's prompt or question, a usage limit, a
 *    browser handover; a member's stop or a close held at a worktree's
 *    leftovers, `Trouble.condition`) or an agent's event (`Escalation.suppress`) — stands while it holds and
 *    goes the pass it reads false: shown, in screening, a draft or held
 *    alike, so it is never shown while false (`standsForCondition`;
 *    `#closeGone` in the service, the one rule). Closed while it still
 *    holds, the next pass raises it again. What is raised for no condition
 *    — an agent's words — goes when its member runs, and at the person's
 *    re-check (「一括再確認」); a
 *    report of what happened (an agent's report, DevHub's own failure, a
 *    ladder run out, `Trouble.ladder`) is history and stands until the
 *    person handles it.
 * 2. **An escalation is a question**: words and buttons, every answer to
 *    the leader. What it is about decides the one thing DevHub adds to its
 *    first button (`KindCard.special`): a step (`--step`) records the
 *    approval, an event (`--event`) mutes it, the work done (`task done`)
 *    closes the task. About nothing more it is a plain question that
 *    records nothing. No agent names a kind: `askedKind` reads it off what
 *    is carried.
 * 3. **A trouble is something wrong** (`model/troubles.ts`), a member
 *    stopped by a failure included: two buttons, 「再試行」 (do again what
 *    failed) and 「閉じる」 (close; nothing more), its words anyone's to
 *    revise.
 * 4. **One stands on a task**, the strongest (`model/forMaster.ts`); the
 *    outranked is held as a draft and comes back by promotion.
 * 5. **The person's own words record nothing**: only a button acts by
 *    rule.
 *
 * - **Every answer goes to the leader** (a leader turn about its task, or
 *   the main leader for one on a tracking task): the leader digests the
 *   person's words and decides — tells the member, acts itself, records
 *   it. A kind's special button (`KindCard.special`) has DevHub do one
 *   thing by rule first (「完了」 closes the task, 「すすめてよい」 records
 *   the approval); the answer still goes to the leader.
 * - **Every escalation is on a task** (`Escalation.taskId`): one raised
 *   about no task, or that cannot be shown on its own, is put on a tracking
 *   task made for it (`Task.tracking`), which closes with it. Constructing
 *   one with no task is a DevHub bug (`createEscalation` throws).
 * - **It ends by an answer, its condition read false, with its member
 *   running, at the person's re-check, or with its task** — nothing else
 *   takes it off the board; its age never does. What stands for a condition is ruled by it alone (principle 1);
 *   its member running withdraws the rest, an agent's words, which a run
 *   changes; its task closed or dropped withdraws it (a held draft too:
 *   what ends it shown ends it held). The person's re-check, back to work
 *   (「一括再確認」, `OrchestratorService.recheck`), withdraws every shown
 *   one an agent raised in its own words and tells its raiser to look
 *   again; whatever still needs the person is raised again by its raiser.
 * - **One shown per task**, its drafts behind it. What an agent raises is
 *   a draft of the task (never refused for another), shown once its
 *   raiser stops and the slot is free; what DevHub raises (a member's live
 *   request) is shown at once on its task, about no task on a tracking
 *   task of its own, never dropped. One stands per DevHub condition
 *   (`Escalation.condition`). **One thing is shown on a task at a time**,
 *   the strongest (`model/forMaster.ts`): a trouble, then a member's
 *   live request, then any other escalation — what is outranked is put
 *   back to the task's draft (`held`), shown again by the same promotion
 *   once nothing stands there.
 *
 * A member's is held for screening (`screening`): first the screener, a
 * fresh session that sees only its text (`model/screener.ts`), which sends
 * it back, releases it to the board, or hands it to a leader turn that
 * screens it — sent back (withdrawn), answered by the leader, or released
 * to the board as written. Answered or withdrawn, it is closed for good: a follow-up is
 * a new one, and a withdrawn one is raised again as it was with
 * `escalation reraise` (changed words are a new one).
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import { isStandingKind, type StandingKind } from "./standing.js";
import {
  formatDevhubLink,
  isDevhubLink,
  parseDevhubLink,
} from "./devhubLink.js";

/**
 * Who raised it: a task's member, the leader (or an outside caller), or
 * DevHub. Shown on the board; nothing is decided by it but the way in (a
 * member's is screened by a leader turn first).
 */
export type EscalationOrigin = "member" | "leader" | "devhub";

/**
 * What an agent asks (`escalation new`), named by what it carries — never
 * chosen by name: a plain question (`question`, neither `--step` nor
 * `--event`), the approval of a step of its task's workflow (`approval`,
 * `--step`), or muting an event of its task DevHub keeps saying, believed
 * wrong (`suppress_event`, `--event`). A DevHub bug is no escalation: it is
 * a trouble (`model/troubles.ts`).
 */
export const ASKED_KINDS = ["question", "approval", "suppress_event"] as const;

export type AskedKind = (typeof ASKED_KINDS)[number];

/**
 * Every kind of escalation (`KIND_CARDS`): **what DevHub does by rule on its
 * answer**, and nothing else. `question` is the base case — nothing — and
 * every other kind is a question whose first button has DevHub do one
 * thing besides delivering the answer: `approval` records its step,
 * `done` (`task done`'s) closes the task, `suppress_event` mutes its event,
 * `usage_limit` (DevHub's) waits on the reset or starts the member afresh,
 * `browser_handover` (DevHub's) declines the member's `browser ask`.
 */
export const ESCALATION_KINDS = [
  ...ASKED_KINDS,
  "done",
  "usage_limit",
  "browser_handover",
] as const;

export type EscalationKind = (typeof ESCALATION_KINDS)[number];

/**
 * Whether an agent's escalation of `kind` is held for screening on its way
 * up one level ("Screening: the screener, then the leader",
 * statiolake/project-items#371): a member's goes screener → leader, the
 * leader's own (an agentless `escalation new` among them) screener →
 * master — one rule for every raiser, only where it goes next differs
 * (`Escalation.origin`). Not a completion (`done`: its own rule) nor a
 * step's approval (`approval`, statiolake/project-items#349): the step is
 * the master's alone (the leader never approves one) and the system needs
 * the master's 「すすめてよい」 even when the master said yes beforehand,
 * so it goes straight to the board. What DevHub raises by rule
 * (`raiseByDevhub`) is no agent's and never comes here. The one statement
 * of it: raising and raising again both read it.
 */
export function screenedKind(kind: EscalationKind): boolean {
  return kind !== "done" && kind !== "approval";
}

/** Refused: both `--step` and `--event`. */
export const STEP_OR_EVENT =
  "--step と --event は一緒に使えません。エスカレーションで聞くのは 1 つ (工程の許しか、イベントの消音) です。どちらかにしてください。";

/**
 * The kind of what an agent asks: an `approval` when it names a step
 * (`--step`), a `suppress_event` when it names an event (`--event`), else
 * a plain `question`; both is refused.
 */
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

/**
 * The `escalation new` flag that names each asked kind (`askedKind`'s
 * reading, said back): none for a plain question.
 */
export const ASKED_KIND_FLAG: Readonly<Record<AskedKind, string | undefined>> =
  {
    question: undefined,
    approval: "--step",
    suppress_event: "--event",
  };

/**
 * The asked kinds whose buttons are their own, by rule (`KindCard.options`):
 * they take no `--option`. The one statement of it, read by the refusal
 * (`optionsProblem`) and the guidance (`raiseConstraints`, `reattachWords`).
 */
export function ruledKinds(): readonly AskedKind[] {
  return ASKED_KINDS.filter((kind) => KIND_CARDS[kind].options !== undefined);
}

/**
 * A refusal that names every problem at once, so one retry is enough
 * (statiolake/project-items#387): one alone as it is, several numbered.
 */
export function problemsText(problems: readonly string[]): string {
  if (problems.length === 1) return problems[0]!;
  return `直すことが ${String(problems.length)} つあります。すべて直してから上げ直してください:\n${problems.map((one, index) => `${String(index + 1)}. ${one}`).join("\n")}`;
}

/**
 * Why `options` cannot be the buttons of an escalation of `kind`, or
 * undefined: a kind with buttons of its own (`KindCard.options`) takes no
 * others — what `--option` gives is a plain question's. Its own buttons,
 * passed as they are (`task done`'s), are no problem.
 */
export function optionsProblem(
  kind: EscalationKind,
  options: readonly string[] | undefined,
): string | undefined {
  const own = KIND_CARDS[kind].options;
  if (own === undefined || options === undefined || options.length === 0)
    return undefined;
  if (
    options.length === own.length &&
    options.every((one, index) => one === own[index])
  )
    return undefined;
  const flag = (ASKED_KIND_FLAG as Partial<Record<EscalationKind, string>>)[
    kind
  ];
  return `--option はただの問いのボタンです。${flag === undefined ? "この" : `${flag} の`}問いのボタンは規則で ${own.map((one) => `「${one}」`).join("/")} と決まり、最初のものが規則で働きます。--option を外してください。`;
}

export function isEscalationKind(kind: string): kind is EscalationKind {
  return (ESCALATION_KINDS as readonly string[]).includes(kind);
}

/** One thing said in both languages: Japanese for the charter and the texts DevHub injects, English for the skills, `--help` and the spec. */
export interface Words {
  readonly ja: string;
  readonly en: string;
}

/** What a special button has DevHub do by rule, before the answer goes to the leader. */
export type SpecialEffect =
  /** 「完了」: the task is closed at once, with the cleanup. */
  | "close"
  /** 「すすめてよい」: the step is recorded (`Task.approvals`), its premise unchanged. */
  | "approve"
  /** 「上限回復まで待つ」: the task waits on the reset, holding no slot, and its member is resumed then. */
  | "wait_reset"
  /** 「閉じて開き直す」: the member's agent closed and taken off the task; the leader starts the next one on a profile it chooses. */
  | "reopen"
  /** 「通知を止めてよい」: the event is no longer said about its subject (`Task.suppressed`). */
  | "suppress"
  /** 「できない」: the agent's `browser ask` is declined with the person's words; the agent goes on at once. */
  | "decline_browser";

/** A special button: what DevHub does on it by rule, first. */
export interface SpecialButton {
  readonly button: string;
  readonly effect: SpecialEffect;
  /** What it does, in the spec's words. */
  readonly does: string;
  /**
   * Whether a leader has anything left to act on once DevHub has done it
   * (`toLeader`). The rule (statiolake/project-items#376, the owner:
   * 「特殊なルールベースのアクションが確定するボタンは、別にリーダーに渡らなく
   * ていい」): false when DevHub's rule settles everything that follows the
   * button — the task closed, the member resumed or let go on by DevHub, or
   * the leader told by its own notice (`start_member`) — so the button
   * pressed alone is all of the answer and reaches no leader; true when
   * the rule only records a fact (a step approved, an event muted) and the
   * member, stopped on its question, goes on only when a leader tells it.
   * The person's words with any button are an answer in words, and go.
   */
  readonly leaderActs: boolean;
}

/**
 * A kind's card ("The kinds"): the one place a kind is read from. A kind
 * is a label and two facts — whether it stands while its member runs, and
 * its special buttons; everything else about an escalation is the same for
 * every kind.
 */
export interface KindCard {
  readonly kind: EscalationKind;
  /** What it asks the person for, in a phrase. */
  readonly means: Words;
  /** What falls under it. */
  readonly examples?: Words;
  /** Who raises it, in words (the spec's table; nothing branches on it). */
  readonly raisedBy: string;
  /** The board's buttons as raised; absent: the raiser's own, or none. */
  readonly options?: readonly string[];
  /** Its special buttons and what DevHub does on each by rule, first. */
  readonly specials?: readonly SpecialButton[];
  /** What a member is told besides, raising it (the member's skill, in Japanese). */
  readonly memberNote?: string;
  /** How the member's skill names it, for a kind an agent asks. */
  readonly asked?: string;
}

/** A `usage_limit`'s 「上限回復まで待つ」: the task waits on the reset. */
export const LIMIT_WAIT = "上限回復まで待つ";
/** A `usage_limit`'s 「閉じて開き直す」: the member given up, the next started on a profile the leader chooses. */
export const LIMIT_REOPEN = "閉じて開き直す";

/**
 * A `browser_handover`'s 「できない」: the agent's `browser ask` is declined
 * with the person's words, and the agent goes on at once.
 */
export const BROWSER_DECLINE = "できない";

/** A `suppress_event`'s 「通知を止めてよい」: the event is said no more about its subject. */
export const SUPPRESS_YES = "通知を止めてよい";
/** A `suppress_event`'s 「通知を続ける」: the hold ends, the event is said again. */
export const SUPPRESS_NO = "通知を続ける";

/**
 * Why `event` may not be muted; undefined: it may — any event of a task
 * (docs/orchestrator.md, "What an agent may ask early: `suppress_event`"):
 * the master judges whether muting it is right, not a list of DevHub's.
 */
export function suppressRefusal(event: string): string | undefined {
  if (isStandingKind(event)) return undefined;
  return `--event ${JSON.stringify(event)} は DevHub が知らせるイベントではありません。通知に出た名前 (ci_failing、review_comments、no_progress …) で指定してください。`;
}

/** Refused: an event to mute on another kind than `suppress_event`. */
export const SUPPRESS_ONLY =
  "消音するイベント (--event、--pr) を付けると、そのイベントの消音のエスカレーションになります。ほかのもの (--step) は外してください。";

/** Refused: a `suppress_event` without its event. */
export const SUPPRESS_NEEDS =
  "イベントの消音には --event <イベントの種類> を付けてください (1 つの pull request についてだけなら --pr <URL> も): 自分のタスクのどのイベントを消音するかです。";

/**
 * What a `suppress_event` asks to mute (`Escalation.suppress`): an event of the task by its kind, and its
 * subject — a card of the task by its key (`https://github.com/o/r/pull/12`),
 * or empty for every row of that kind on the task.
 */
export interface EventSuppression {
  readonly event: StandingKind;
  readonly subject: string;
}

/**
 * An event muted on a task (`Task.suppressed`): the person's
 * 「通知を止めてよい」 on `suppress_event` `escalation`, or (stored before
 * every report had the same two buttons) a trouble's former
 * 「既知: 通知しない」 (`trouble`). It lasts until its condition is read false once
 * (no row of it stands), or the task ends.
 */
export interface SuppressedEvent extends EventSuppression {
  readonly escalation?: number;
  readonly trouble?: number;
  readonly at: number;
}

/** Whether a row of kind `kind` with marks `marks` is under mute `one`. */
export function mutes(
  one: EventSuppression,
  row: { readonly kind: string; readonly marks: string },
): boolean {
  return (
    one.event === row.kind &&
    (one.subject === "" ||
      row.marks === one.subject ||
      row.marks.startsWith(`${one.subject}@`) ||
      row.marks.startsWith(`${one.subject} `))
  );
}

/** Every kind's card: the one table. */
export const KIND_CARDS: Readonly<Record<EscalationKind, KindCard>> = {
  question: {
    kind: "question",
    means: {
      ja: "自分では決められず、マスターにしかできない判断・許し・作業",
      en: "anything you cannot settle yourself that only the master can: a judgement, a permission, something only they can do",
    },
    examples: {
      ja: "方針の確認・他人への連絡・本番作業の依頼・マージ・リリース・削除・マスターにしかない認証情報やアクセス (秘密そのものは書かない)",
      en: "a policy check, writing to someone, asking for production work, merging, releasing, deleting, a login, credential or access only the master has (never the secret itself)",
    },
    asked: "ただの問い",
    raisedBy:
      "a member or the leader (`escalation new` with neither `--step` nor `--event`); DevHub, for a member's CLI's permission prompt or question (the leader's `agent forward` too)",
    memberNote:
      'マスターに聞くことの基本形: `escalation new --task N --title "顧客に連絡してよいか" --body -`。ボタンは自分で付ける (`--option TEXT` を繰り返す。8 つまで)。どの答えも何も記録せず、答えはリーダーに届く。何が要るか、どこで (どのマシン、どのコマンド)、答えのあと何が進むかを書く。秘密そのものは書かない。証拠 (実際の出力、テストや CI の結果、スクリーンショット、PR) を見せる。',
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
    raisedBy: "a member or the leader (`escalation new --step S`)",
    options: ["すすめてよい", "直してほしい"],
    specials: [
      {
        button: "すすめてよい",
        effect: "approve",
        leaderActs: true,
        does: 'records the step (`Task.approvals`), its premise unchanged, which lets the task pass the state that needs it once ("Workflows")',
      },
    ],
    memberNote:
      "タスクのワークフローの工程を名指す問い (`--step <工程>`: 状態の `approval` = 入るとき、`exit_approval` = 出るとき。`task show` が示す)。ワークフローにない工程は断られる。マスターの「すすめてよい」で承認が記録され、タスクはその工程を一度だけ通れる (工程を出ると使い切る。表示のあとタスクか PR の先頭が変わっていれば何も記録しない)。証拠 (実際の出力、テストや CI の結果、スクリーンショット、PR) を見せる。",
  },
  done: {
    kind: "done",
    means: {
      ja: "作業が終わり、残りがない",
      en: "the work is finished, nothing left",
    },
    raisedBy: "`task done` (never `escalation new`)",
    options: ["完了", "直してほしい"],
    specials: [
      {
        button: "完了",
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
      "a member or the leader (`escalation new --event KIND [--pr URL]`)",
    options: [SUPPRESS_YES, SUPPRESS_NO],
    specials: [
      {
        button: SUPPRESS_YES,
        effect: "suppress",
        leaderActs: true,
        does: 'the event is no longer told (`Task.suppressed`) until its condition is read false once, or the task ends ("What an agent may ask early: `suppress_event`")',
      },
    ],
    memberNote:
      "DevHub の通知が誤っていると考えるとき (作業の外の原因で落ち続ける CI など)、通知が名指したとおりにイベントを書く (`--event ci_failing` など。1 つの PR についてだけなら `--pr URL`)。マスターの「通知を止めてよい」で、条件が一度偽と読まれるまで止まる。ほかの答えなら通知は続く。",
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
    raisedBy: "DevHub (a member's `devhub --tell browser ask`)",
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
};

/** The board's buttons of an `approval`: go ahead, or redo. */
export const APPROVAL_OPTIONS = KIND_CARDS.approval.options!;
/** The board's buttons of a `done`: close it, or redo. */
export const DONE_OPTIONS = KIND_CARDS.done.options!;
/** An `approval`'s go-ahead: records the step. */
export const APPROVE_YES = KIND_CARDS.approval.specials![0]!.button;
/** A `done`'s 「完了」: the task closed at once. */
export const DONE_YES = KIND_CARDS.done.specials![0]!.button;

/**
 * The screener's verdicts on a member's escalation (`Escalation.screener`,
 * `SCREENER_CARDS` in `model/ruleCards.ts`): back to its raiser, straight
 * to the person, or to the leader's screening turn.
 */
export const SCREENER_VERDICTS = ["return", "master", "leader"] as const;

/** Who raised an escalation no agent raised (an outside caller's `escalation new`), as the person reads it. */
export const OUTSIDE_RAISER = "外部の呼び出し元";
export type ScreenerVerdict = (typeof SCREENER_VERDICTS)[number];

/**
 * What the screener said of an agent's escalation: its verdict and its
 * one-sentence reason; `failed`: it gave none (an error, no answer, a
 * reply that did not read), `reason` saying why — a member's then goes
 * to the leader's screening as before, the leader's own to the board
 * (`screenerLine` says where).
 */
export interface EscalationScreener {
  readonly at: number;
  readonly verdict: ScreenerVerdict | "failed";
  readonly reason: string;
}

export function isScreenerVerdict(value: string): value is ScreenerVerdict {
  return (SCREENER_VERDICTS as readonly string[]).includes(value);
}

export type EscalationState =
  | "draft"
  | "screening"
  | "open"
  | "answered"
  | "withdrawn";

/** What "yes" means: the recommendation, safe to carry out on its own. */
export interface Recommendation {
  /** What "yes" does, in a line or a few. */
  readonly text: string;
  /** The quick reply it is, when the question has options. */
  readonly option?: string;
  /** Whether what "yes" does can be undone; `undo` says how. */
  readonly reversible: boolean;
  readonly undo?: string;
}

/** What it was released on, checked again when the answer arrives. */
export interface EscalationPremise {
  /** Its task's `premiseRev` (its substance), by id. */
  readonly tasks: Readonly<Record<string, number>>;
  /** An approval's pull request head DevHub read at release, by the pull request's key. */
  readonly branches: Readonly<Record<string, string>>;
  readonly at: number;
}

/** The orchestrator's question: rich Markdown, and quick replies. */
export interface EscalationQuestion {
  readonly markdown: string;
  /** When it was asked, ms since the epoch. */
  readonly at: number;
  /** Quick replies; the person may always write something else instead. */
  readonly options?: readonly string[];
}

/** The person's answer. */
export interface EscalationAnswer {
  readonly markdown: string;
  readonly at: number;
  /** The quick reply it is, when the person picked one. */
  readonly option?: string;
  /** The option was explicitly selected in the approval UI. */
  readonly quickReply?: true;
  /** "Yes": the recommendation taken, its premise found unchanged. */
  readonly accepted?: true;
  /** What DevHub carried out of it itself (its action), in words. */
  readonly executed?: string;
  /**
   * Answered by DevHub's leader turn (or the router) on the person's behalf, not
   * by the person (`escalation answer`): who, why, and the decision or
   * earlier answer it rests on. Never an irreversible one, a review accepted
   * as complete, a request for a secret or a DevHub bug (`leaderTurnAnswerRefusal`); the person can see
   * it and reverse it.
   */
  readonly by?: EscalationAnsweredBy;
}

/** Who answered for the person (`EscalationAnswer.by`). */
export interface EscalationAnsweredBy {
  readonly kind: "handler" | "router";
  readonly agentId: string;
  /** Why, citing the decision or answer it rests on. */
  readonly reason: string;
  /** The undo, as the question declared it. */
  readonly undo?: string;
}

export interface Escalation {
  /** A small number, shown as `!12`; unique per profile, never reused. */
  readonly id: number;
  /**
   * The task it is on: always one. What names no task (DevHub itself — no
   * usable profile, cards it cannot read — or an agent on no task) is on a
   * tracking task made for it (`Task.tracking`). Open, its task is open:
   * the task closing or dropped withdraws it.
   */
  readonly taskId: number;
  readonly title: string;
  readonly question: EscalationQuestion;
  /** Issues, pull requests, documents: `https://` or `devhub:` links. */
  readonly links: readonly string[];
  /** What a link is, in a line (`--link URL=LABEL`), by the link as stored. */
  readonly linkLabels?: Readonly<Record<string, string>>;
  readonly createdAt: number;
  readonly answer?: EscalationAnswer;
  /** Taken back: when, and why. */
  readonly withdrawn?: {
    readonly at: number;
    readonly note?: string;
  };
  /** What "yes" means: the raiser's recommendation. */
  readonly recommendation?: Recommendation;
  /**
   * An `approval`'s premise, taken as it is raised: read when 「すすめてよい」
   * arrives, which records the step only if it holds. It ends nothing.
   */
  readonly premise?: EscalationPremise;
  /** Who raised it (shown; see `EscalationOrigin`). */
  readonly origin: EscalationOrigin;
  /** Its kind (`KIND_CARDS`). */
  readonly kind: EscalationKind;
  /**
   * The task's draft: raised by an agent (`escalation new`, `task done`)
   * whose turn has not stopped yet — not shown, its raiser amending it
   * (`escalation edit`). The first pass that finds its raiser stopped (`by`
   * idle or gone; none: an outside caller, at once) and the task's
   * escalation slot empty makes it the task's escalation (`promoteDraft`).
   * `held`: one that was shown (or in screening), put back to the task's
   * draft because something stronger stands on its task — a trouble, or
   * a member's live request (`holdEscalation`, `model/forMaster.ts`) — kept
   * as it was, not amended, shown again by the same promotion once nothing
   * stands on the task.
   */
  readonly draft?: EscalationDraft;
  /**
   * Raised by an agent (`screenedKind`) and not yet on the person's
   * board: the screener reads it, then — a member's — a leader turn
   * (`escalation screen`). `by`: the agent that raised it (an outside
   * caller's: 「外部の呼び出し元」).
   */
  readonly screening?: { readonly by: string };
  /**
   * The screener's verdict on a member's escalation, recorded once it gave
   * one (or failed): kept when it is released, withdrawn or answered, so
   * the person and the leader see how it was routed.
   */
  readonly screener?: EscalationScreener;
  /**
   * The escalation summarised by the screener in its verdict's reply
   * (`model/screener.ts`, statiolake/project-items#304): internal, never
   * shown to the person — what the main leader is told the escalation was
   * when the master answers it (`LeaderCopy`). Absent (no screener, it
   * failed, not a member's): the copy carries its own title and body.
   */
  readonly summary?: string;
  /**
   * What DevHub noticed when it was raised and took it anyway, in words —
   * a step that is no approval of its workflow, a link that leads
   * nowhere, a task already done, an event not standing — put to whoever
   * screens it with the pre-checks (`model/escalationBrief.ts`): never a
   * refusal.
   */
  readonly checks?: readonly string[];
  /**
   * Raised (or its body last written) with `--no-visual-appropriate`: its
   * raiser judged that no screenshot or diagram of any kind could help
   * explain it (`escalationVisuals.ts`). Shown to the master over the body.
   */
  readonly noVisualAppropriate?: true;
  /** An `approval`'s workflow step (`--step`): a state's `approval` or `exit_approval`; set exactly on that kind. */
  readonly step?: string;
  /** A `suppress_event`'s event and subject (`--event`, `--pr`). */
  readonly suppress?: EventSuppression;
  /**
   * A `suppress_event` raised while its event did not stand on the task
   * (said in `checks`, never refused): it stands for no condition, so the
   * level rule (principle 1) does not withdraw it as gone; whoever screens
   * it and the master judge it.
   */
  readonly notStanding?: true;
  /** The leader's screening turn released it to the person (`escalation screen … release`). */
  readonly screened?: {
    readonly at: number;
    readonly by: string;
    readonly reason: string;
  };
  /**
   * The agent it is from (or about, DevHub's): one of the task's
   * (`escalation new --agent`). Its pill is the one it shows.
   */
  readonly agentId?: string;
  /** What it was raised in (`EscalationCause`): recorded by DevHub. */
  readonly cause?: EscalationCause;
  /**
   * The master's answer to it, owed to the main leader and not delivered
   * yet (`LeaderCopy`): kept here until it goes, so a restart meanwhile
   * still delivers it.
   */
  readonly leaderCopy?: LeaderCopy;
  /**
   * When the main leader got the master's answer to it: its copy
   * (`LeaderCopy`), or the answer's delivery itself when the main leader
   * carried it. Each agent gets the answer once: set, no copy goes to the
   * main leader again — not after a restart, not when the answer is said
   * again to another leader turn (statiolake/project-items#314).
   */
  readonly leaderTold?: number;
  /**
   * DevHub's: the condition (or failure) it raised it on — what keeps it
   * from raising the same one again while it is open (`standsFor`).
   */
  readonly condition?: EscalationCondition;
}

/**
 * The copy of the master's answer the main leader is owed
 * (`Escalation.leaderCopy`, docs/orchestrator.md, "What reaches the main
 * leader") when another leader turn carries the answer, never when the
 * main leader does (it has it then: `Escalation.leaderTold`): recorded
 * with the answer, cleared the moment it is delivered —
 * one message: the screener's summary of the escalation
 * (`Escalation.summary`, else its own title and body), then `words`. What DevHub writes is made
 * from it and the escalation alone, so it reads the same after a restart.
 */
export interface LeaderCopy {
  /** What the main leader is to do with the answer, in a sentence. */
  readonly who: string;
  /**
   * The master's words, quoted after the summary as theirs, in the same
   * message. Empty only in a copy recorded before they were kept: the
   * message says the words are not in the record.
   */
  readonly words: readonly LeaderCopyWords[];
}

/** One of the master's answers in a `LeaderCopy`: their words, the option, their pictures. */
export interface LeaderCopyWords {
  readonly text: string;
  readonly option?: string;
  readonly pictures?: readonly string[];
}

/**
 * What DevHub raised an escalation on (`Escalation.condition`): its rule's
 * condition — subject, kind and marks, as the ledger keys one (a live
 * request of a member's: its prompt, its question, its usage limit).
 */
/** `Escalation.draft`: whose it is, and whether it was shown before (`held`). */
export interface EscalationDraft {
  readonly by?: string;
  /** Put back from the board (or screening) at `at`, under what stood (`HeldUnder`). */
  readonly held?: { readonly at: number } & HeldUnder;
}

/**
 * What a held escalation was put back under (`model/forMaster.ts`): the
 * trouble `trouble` on its task, or the member's live request `escalation`
 * shown there.
 */
export type HeldUnder =
  | { readonly trouble: number; readonly escalation?: undefined }
  | { readonly escalation: number; readonly trouble?: undefined };

/** What a held escalation is held under, as the CLI and the log name it: `trouble N` or `!N`. */
export function heldUnderRef(under: HeldUnder): string {
  return under.trouble !== undefined
    ? `trouble ${String(under.trouble)}`
    : `!${String(under.escalation)}`;
}

export interface EscalationCondition {
  readonly subject: string;
  readonly kind: string;
  readonly marks: string;
}

/**
 * The marks of a managed agent's permission prompt DevHub raises
 * (`permission`, docs/orchestrator.md, "Escalations"): one per prompt —
 * what `agent answer` checks the person answered before the leader passes
 * their answer to the CLI.
 */
export function permissionRule(agentId: string, request: string): string {
  return `agent=${agentId} request=${request}`;
}

/**
 * Whether `one` stands for a condition it reads (principle 1, "Level"):
 * DevHub's, raised on a condition (`condition`), or an agent's asking to
 * mute an event (`suppress`). Such a one stands while what it is about
 * reads true and goes when it reads false, whatever its member does; one
 * that stands for no condition — an agent's words, which nothing can read
 * again — goes when its member runs (the agent moved on: what it asked may
 * no longer be what it needs) and at the person's re-check.
 */
export function standsForCondition(
  one: Pick<Escalation, "condition" | "suppress">,
): boolean {
  return one.condition !== undefined || one.suppress !== undefined;
}

/** The same condition: one subject, kind and marks. */
export function sameEscalationCondition(
  a: EscalationCondition,
  b: EscalationCondition,
): boolean {
  return a.subject === b.subject && a.kind === b.kind && a.marks === b.marks;
}

/** Whether `one` was raised by DevHub on `condition`. */
export function raisedOn(
  one: Escalation,
  condition: EscalationCondition,
): boolean {
  return (
    one.condition !== undefined &&
    sameEscalationCondition(one.condition, condition)
  );
}

/**
 * Whether `one` stands for `condition`: DevHub raised it on it, and it is
 * pending — or a draft, held under something stronger on its task
 * (`isHeld`): the same request, shown again once that is over, never
 * raised twice.
 */
export function standsFor(
  one: Escalation,
  condition: EscalationCondition,
): boolean {
  return (isPending(one) || isDraft(one)) && raisedOn(one, condition);
}

/**
 * What an escalation was raised in, recorded by DevHub when it is made
 * (never declared by the orchestrator): the delivery the fork that raised
 * it was handling — its event or state kinds and their subjects, and the
 * fork — or, raised by the router itself, what was last delivered to it
 * (else the person's conversation with it). Absent when it cannot be
 * told (a member's, DevHub's own); never a guess.
 */
export interface EscalationCause {
  /** The event or state types (`gate.check`, `task.notice`), or `router`. */
  readonly kinds: readonly string[];
  /** As a line says it: `gate.check (gate 5 「Bob の承認」)`. */
  readonly words: string;
  /** The fork that raised it: `fork-12`. */
  readonly fork?: string;
  /** Raised in the follow-up to a state still holding (`followUpMessage`). */
  readonly followUp?: true;
}

/** The most of a cause's `words` a line says (`causeWords`). */
export const CAUSE_WORDS_LIMIT = 160;

/**
 * A cause's `words` as one short line: a delivery's own text (a custom
 * event's whole prompt, hundreds of characters) is cut at its first
 * sentence, and the line at `CAUSE_WORDS_LIMIT`; `…` where it was cut.
 */
function shortCause(words: string): string {
  const flat = words.replace(/\s+/gu, " ").trim();
  const end = flat.indexOf("。");
  const first = end === -1 ? flat : flat.slice(0, end);
  const chars = [...first];
  if (chars.length > CAUSE_WORDS_LIMIT)
    return `${chars.slice(0, CAUSE_WORDS_LIMIT - 1).join("")}…`;
  return first.length < flat.length ? `${first} …` : first;
}

/** `起票のきっかけ: …`, as a view and `escalation show` say it. */
export function causeWords(cause: EscalationCause): string {
  return `${cause.followUp === true ? "追跡 (" : ""}${shortCause(cause.words)}${cause.followUp === true ? " のまま)" : ""}${cause.fork === undefined ? "" : ` — リーダー (${cause.fork})`}`;
}

/** The person's "yes": take the recommendation. */
export const YES_REPLY = "はい (推奨どおり)";

/**
 * The one quick reply of a question with no buttons and no recommendation
 * (statiolake/project-items#306): the person acknowledges it in one press,
 * and can still answer in words.
 */
export const OK_REPLY = "OK";

/** Whether the person's answer is "yes" to its recommendation. */
export function isYes(escalation: Escalation, text: string): boolean {
  const said = text.trim().toLowerCase();
  if (said === YES_REPLY.toLowerCase()) return true;
  if (/^(?:yes|y|ok|はい|うん|推奨どおり|推奨で)[。.!！]?$/u.test(said))
    return true;
  const option = escalation.recommendation?.option;
  return option !== undefined && said === option.toLowerCase();
}

/** Limits, checked at every door (the CLI, the socket, the page, the file). */
export const TITLE_LIMIT = 200;
export const MARKDOWN_LIMIT = 200_000;
export const OPTION_LIMIT = 200;
export const OPTIONS_MAX = 8;
export const LINKS_MAX = 16;
export const LINK_LABEL_LIMIT = 120;
export const NOTE_LIMIT = 2_000;
export const RECOMMENDATION_LIMIT = 2_000;

export class EscalationError extends Error {
  override readonly name = "EscalationError";
}

function refuse(message: string): never {
  throw new EscalationError(message);
}

export function escalationState(escalation: Escalation): EscalationState {
  if (escalation.answer !== undefined) return "answered";
  if (escalation.withdrawn !== undefined) return "withdrawn";
  if (escalation.draft !== undefined) return "draft";
  if (escalation.screening !== undefined) return "screening";
  return "open";
}

/**
 * The task's escalation (its one slot): open on the board, or waiting for
 * the leader's screening. Not a draft (`isDraft`), not closed.
 */
export function isPending(escalation: Escalation): boolean {
  const state = escalationState(escalation);
  return state === "open" || state === "screening";
}

/**
 * The task's member has escalated (`docs/orchestrator.md`, "Escalations"):
 * one of the task's escalations is pending — waiting for the leader's
 * screening, or on the board — or is its draft. A draft counts: its raiser
 * has said its part, and the next move is DevHub's (showing it once its
 * raiser and the member stop, `#promoteDrafts`) or the leader's, never the
 * member's — a member told `no_progress` over its own `task done` waits on
 * nothing. The one fact every "has the member escalated?" reads: the loop's
 * `no_progress`, an event on its way, the notices' pending.
 *
 * A report the screener sends back is withdrawn, so it does not count: the
 * return is a delivery to the member (it works on it, or its run waits
 * behind `max_running`, which is `is_working()` too), and once its turn
 * ends without raising again the ordinary nag applies. Answered and
 * withdrawn ones never count. Never `isOpen` (on the board for the person:
 * what 回答待ち reads).
 */
export function escalatedOn(escalations: readonly Escalation[]): boolean {
  return escalations.some((one) => isPending(one) || isDraft(one));
}

/** The task's draft (`Escalation.draft`): not shown, not closed. */
export function isDraft(escalation: Escalation): boolean {
  return escalationState(escalation) === "draft";
}

/**
 * A draft that was shown before, put back under something stronger on its
 * task (`EscalationDraft.held`).
 */
export function isHeld(escalation: Escalation): boolean {
  return isDraft(escalation) && escalation.draft?.held !== undefined;
}

export function isOpen(escalation: Escalation): boolean {
  return escalationState(escalation) === "open";
}

/** When it was closed (answered or withdrawn), or undefined while open. */
export function closedAt(escalation: Escalation): number | undefined {
  return escalation.answer?.at ?? escalation.withdrawn?.at;
}

// --- checking ---------------------------------------------------------------

// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function checkTitle(title: string, what = "エスカレーション"): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) refuse(`${what}には題を付けてください。`);
  if ([...trimmed].length > TITLE_LIMIT)
    refuse(`題は ${String(TITLE_LIMIT)} 文字までにしてください。`);
  if (CONTROL.test(trimmed)) refuse("題は 1 行にしてください。");
  return trimmed;
}

export function checkMarkdown(markdown: string, what = "本文"): string {
  if (markdown.trim().length === 0) refuse(`${what}が空です。書いてください。`);
  if (markdown.length > MARKDOWN_LIMIT)
    refuse(`${what}は ${String(MARKDOWN_LIMIT)} 文字までにしてください。`);
  return markdown.replace(/\s+$/u, "");
}

export function checkOptions(
  options: readonly string[] | undefined,
): readonly string[] | undefined {
  if (options === undefined || options.length === 0) return undefined;
  if (options.length > OPTIONS_MAX)
    refuse(`選択肢は ${String(OPTIONS_MAX)} 個までにしてください。`);
  const checked = options.map((option) => {
    const trimmed = option.trim();
    if (trimmed.length === 0)
      refuse("空の選択肢があります。書くか外してください。");
    if ([...trimmed].length > OPTION_LIMIT)
      refuse(`選択肢は ${String(OPTION_LIMIT)} 文字までにしてください。`);
    if (CONTROL.test(trimmed)) refuse("選択肢は 1 行にしてください。");
    return trimmed;
  });
  if (new Set(checked).size !== checked.length)
    refuse("同じ選択肢が 2 回あります。1 回にしてください。");
  return checked;
}

/**
 * A link: an http(s) URL, or a place inside DevHub (`model/devhubLink.ts`),
 * kept in its canonical spelling. Whether a `devhub:` link's target exists
 * is the command line's to check (`tell/service.ts`).
 */
export function checkLink(link: string): string {
  if (isDevhubLink(link)) {
    const parsed = parseDevhubLink(link);
    if (!parsed.ok)
      refuse(
        `${JSON.stringify(link)} は devhub: リンクとして読めません: ${parsed.problem}`,
      );
    return formatDevhubLink(parsed.link);
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    refuse(`${JSON.stringify(link)} は URL ではありません。`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    refuse(
      `リンクは http(s) の URL か devhub: リンクにしてください (${JSON.stringify(link)} ではなく)。`,
    );
  return url.toString();
}

export function checkLinkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "") refuse("リンクのラベルが空です。書くか外してください。");
  if ([...trimmed].length > LINK_LABEL_LIMIT)
    refuse(
      `リンクのラベルは ${String(LINK_LABEL_LIMIT)} 文字までにしてください。`,
    );
  if (CONTROL.test(trimmed)) refuse("リンクのラベルは 1 行にしてください。");
  return trimmed;
}

export function checkNote(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > NOTE_LIMIT)
    refuse(`メモは ${String(NOTE_LIMIT)} 文字までにしてください。`);
  return trimmed;
}

/**
 * `links` (checked, kept once each, at most `LINKS_MAX`) and their labels,
 * keyed by the stored spelling; only labels of links in the list are kept.
 */
export function checkLinks(
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  before: {
    readonly links: readonly string[];
    readonly linkLabels?: Readonly<Record<string, string>>;
  } = { links: [] },
): {
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
} {
  const all = [...before.links];
  for (const one of links.map(checkLink)) if (!all.includes(one)) all.push(one);
  if (all.length > LINKS_MAX)
    refuse(`リンクは ${String(LINKS_MAX)} 個までにしてください。`);
  const next: Record<string, string> = { ...before.linkLabels };
  for (const [link, label] of Object.entries(labels ?? {})) {
    const stored = checkLink(link);
    if (!all.includes(stored))
      refuse(
        `${JSON.stringify(link)} にラベルがありますが、リンクにありません。--link で付けてください。`,
      );
    next[stored] = checkLinkLabel(label);
  }
  return Object.keys(next).length === 0
    ? { links: all }
    : { links: all, linkLabels: next };
}

// --- what can happen to one ---------------------------------------------------

export interface NewEscalation {
  /** The task it is on (`Escalation.taskId`). */
  readonly taskId: number;
  readonly title: string;
  readonly markdown: string;
  readonly options?: readonly string[];
  readonly links?: readonly string[];
  /** What each link is (`--link URL=LABEL`), by the link as given. */
  readonly linkLabels?: Readonly<Record<string, string>>;
  /** What "yes" does: DevHub's own kinds' (deny); absent on a member's. */
  readonly recommendation?: Recommendation;
  /** Who raised it: always said, never guessed. */
  readonly origin: EscalationOrigin;
  readonly kind: EscalationKind;
  /** An `approval`'s step (a state's `approval`): required on that kind, refused on any other. */
  readonly step?: string;
  /** A `suppress_event`'s event and subject. */
  readonly suppress?: EventSuppression;
  /** A `suppress_event` whose event did not stand when raised (`Escalation.notStanding`). */
  readonly notStanding?: true;
  /** The contact agent (`--agent`): one of the task's. */
  readonly agentId?: string;
  /** What it was raised in, as DevHub found it. */
  readonly cause?: EscalationCause;
  /** An agent's of a screened kind (`screenedKind`): held for screening (`Escalation.screening`), `by` its raiser. */
  readonly screeningBy?: string;
  /**
   * An agent's (`escalation new`, `task done`): the task's draft until its
   * raiser stops (`Escalation.draft`); `by` the raiser, absent for an
   * outside caller.
   */
  readonly draft?: { readonly by?: string };
  /** DevHub's: what it raised it on (`Escalation.condition`). */
  readonly condition?: EscalationCondition;
  /** What DevHub noticed raising it (`Escalation.checks`). */
  readonly checks?: readonly string[];
  /** The raiser's `--no-visual-appropriate` (`Escalation.noVisualAppropriate`). */
  readonly noVisualAppropriate?: true;
}

/** A recommendation, checked: refused when it is not one. */
export function checkRecommendation(
  recommendation: Recommendation | undefined,
  options: readonly string[] | undefined,
): Recommendation {
  if (recommendation === undefined || recommendation.text.trim() === "")
    refuse(
      "エスカレーションには推奨 (「はい」ですること) が要ります。単独で安全に実行できるものにしてください。安全なものがなければ問いはまだ早いので、先に調査を計画するか (task new --title '調査: …' --before <task>)、タスクを分けてください。",
    );
  const text = recommendation.text.trim();
  if (text.length > RECOMMENDATION_LIMIT)
    refuse(`推奨は ${String(RECOMMENDATION_LIMIT)} 文字までにしてください。`);
  if (
    recommendation.option !== undefined &&
    !(options ?? []).includes(recommendation.option)
  )
    refuse(
      `--recommend-option ${JSON.stringify(recommendation.option)} は渡した --option のどれでもありません。`,
    );
  // With options, "yes" is one of them: the person sees one button that
  // does what is recommended, never a separate 推奨 beside them.
  if (recommendation.option === undefined && (options ?? []).length > 0)
    refuse(
      `--option には --recommend-option を付けてください: ${(options ?? []).map((one) => JSON.stringify(one)).join("、")} のどれを推奨するか (「はい」がその選択肢) です。`,
    );
  const undo = checkNote(recommendation.undo);
  if (!recommendation.reversible && undo !== undefined)
    refuse(
      "--undo は戻せるものの戻し方です。これは --irreversible なので --undo を外してください。",
    );
  return {
    text,
    ...(recommendation.option === undefined
      ? {}
      : { option: recommendation.option }),
    reversible: recommendation.reversible,
    ...(undo === undefined ? {} : { undo }),
  };
}

/**
 * `taskId`, the task escalation `what` is on: every escalation is on one
 * (`Escalation.taskId`). One with none is a DevHub bug, never the caller's
 * mistake to refuse: thrown as such, loudly.
 */
export function requireEscalationTask(taskId: unknown, what: string): number {
  if (typeof taskId !== "number" || !Number.isInteger(taskId) || taskId < 1)
    throw new Error(
      `DevHub bug: escalation ${what} is on no task (${String(taskId)}). Every escalation is on a task: what names none goes on a tracking task made for it.`,
    );
  return taskId;
}

/**
 * A `suppress_event`'s event and subject, checked: required on that kind,
 * refused on any other; what is no event kind is refused by name.
 */
export function checkSuppression(
  kind: EscalationKind,
  suppress: EventSuppression | undefined,
): { suppress?: EventSuppression } {
  if (kind !== "suppress_event") {
    if (suppress !== undefined) refuse(SUPPRESS_ONLY);
    return {};
  }
  if (suppress === undefined) refuse(SUPPRESS_NEEDS);
  const why = suppressRefusal(suppress.event);
  if (why !== undefined) refuse(why);
  return {
    suppress: { event: suppress.event, subject: suppress.subject.trim() },
  };
}

/**
 * An `approval`'s step: required on that kind (it is what the approval
 * records), refused on any other — a question with no step records
 * nothing, so it carries none.
 */
export function checkStep(
  kind: EscalationKind,
  step: string | undefined,
): { step?: string } {
  if (kind !== "approval") {
    if (step !== undefined)
      refuse(
        `工程を付けられるのは許し (approval) だけです (これは ${kind})。工程を名指すエスカレーションは、その工程の許しです。`,
      );
    return {};
  }
  if (step === undefined || step.trim() === "")
    refuse("許しには、許す工程を --step <step> で付けてください。");
  return { step: step.trim() };
}

/** Make an escalation, held for screening if a member raised it. */
export function createEscalation(
  id: number,
  request: NewEscalation,
  now: number,
): Escalation {
  const options = checkOptions(request.options);
  const recommendation =
    request.recommendation === undefined
      ? undefined
      : checkRecommendation(request.recommendation, options);
  return {
    id,
    taskId: requireEscalationTask(request.taskId, `!${String(id)}`),
    title: checkTitle(request.title),
    question: {
      markdown: checkMarkdown(request.markdown),
      at: now,
      ...(options === undefined ? {} : { options }),
    },
    ...checkLinks(request.links ?? [], request.linkLabels),
    createdAt: now,
    ...(recommendation === undefined ? {} : { recommendation }),
    origin: request.origin,
    kind: request.kind,
    ...checkStep(request.kind, request.step),
    ...checkSuppression(request.kind, request.suppress),
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.cause === undefined ? {} : { cause: request.cause }),
    ...(request.screeningBy === undefined
      ? {}
      : { screening: { by: request.screeningBy } }),
    ...(request.condition === undefined
      ? {}
      : { condition: request.condition }),
    ...(request.draft === undefined ? {} : { draft: request.draft }),
    ...(request.checks === undefined || request.checks.length === 0
      ? {}
      : { checks: request.checks }),
    ...(request.notStanding === true && request.kind === "suppress_event"
      ? { notStanding: true as const }
      : {}),
    ...(request.noVisualAppropriate === true
      ? { noVisualAppropriate: true as const }
      : {}),
  };
}

/**
 * The leader's screening turn passes a report to the person: it is open
 * now (`releaseScreened` in the rules gives it its kind's buttons).
 */
export function screenEscalation(
  escalation: Escalation,
  by: string,
  reason: string,
  now: number,
): Escalation {
  if (escalation.screening === undefined)
    refuse(`!${String(escalation.id)} は代理判断待ちではありません。`);
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason を付けてください: なぜマスターにしか決められないかです。");
  return { ...rest, screened: { at: now, by, reason: checked } };
}

/**
 * The contact agent of a question kept from before there was one: the
 * task's most recently active agent (seen, stopped or bound last).
 */
export function latestAgentOf(
  agents: readonly {
    readonly agentId: string;
    readonly boundAt: number;
    readonly seenAt?: number;
    readonly stoppedAt?: number;
  }[],
): string | undefined {
  let best: { id: string; at: number } | undefined;
  for (const one of agents) {
    const at = Math.max(one.boundAt, one.seenAt ?? 0, one.stoppedAt ?? 0);
    if (best === undefined || at >= best.at) best = { id: one.agentId, at };
  }
  return best?.id;
}

/**
 * The person's answer: closes it. **The window's only.** No command line
 * path reaches this (`tell/service.ts` has no port that can).
 */
export function answerEscalation(
  escalation: Escalation,
  markdown: string,
  now: number,
  choice?: string,
): Escalation {
  if (!isOpen(escalation))
    refuse(
      `!${String(escalation.id)} は ${escalationState(escalation)} です。続きは新しいエスカレーションにしてください。`,
    );
  const text = checkMarkdown(markdown, "答え");
  if (
    choice !== undefined &&
    !escalationQuickReplies(escalation).includes(choice)
  )
    refuse("選んだ答えは、このエスカレーションのクイック返信にありません。");
  const option =
    choice ?? escalation.question.options?.find((one) => one === text.trim());
  return {
    ...escalation,
    answer: {
      markdown: text,
      at: now,
      ...(option === undefined ? {} : { option }),
      ...(choice === undefined ? {} : { quickReply: true as const }),
    },
  };
}

/** The special effects that say yes to what an escalation asks. */
const APPROVING: readonly SpecialEffect[] = ["approve", "close", "suppress"];

/**
 * The answer that approves what an escalation of `kind` asks, where its
 * kind is an approval (`KindCard.specials`): 「すすめてよい」 on an
 * `approval`, 「完了」 on a `done`, 「通知を止めてよい」 on a
 * `suppress_event`; undefined: the kind asks no yes of its own.
 */
export function approveAnswer(kind: EscalationKind): string | undefined {
  return (KIND_CARDS[kind].specials ?? []).find((one) =>
    APPROVING.includes(one.effect),
  )?.button;
}

/**
 * The quick replies of an escalation: its options — its kind's own
 * (`KIND_CARDS`, given when it is shown: `releaseScreened`, `onTheBoard`),
 * or a plain question's (`--option`; the CLI gives no others to a kind
 * that has its own) — with 「はい」 first where its recommendation names
 * none of them. One with none of these still has one: 「OK」
 * (`OK_REPLY`), so every question can be answered in one press.
 */
export function escalationQuickReplies(escalation: {
  readonly question: { readonly options?: readonly string[] };
  readonly recommendation?: { readonly option?: string };
}): readonly string[] {
  const options = escalation.question.options ?? [];
  const replies =
    escalation.recommendation !== undefined &&
    escalation.recommendation.option === undefined
      ? [YES_REPLY, ...options]
      : options;
  return replies.length === 0 ? [OK_REPLY] : replies;
}

/**
 * An escalation's answers by their role (`docs/design-language.md`, "The
 * order of answers"), the one definition every surface draws from: the
 * answer that goes on is the recommended one, else the kind's approving
 * answer (statiolake/project-items#244: 「すすめてよい」 was drawn as one
 * alternative among others, never as the answer that goes on); every
 * other quick reply is an alternative, in its own order.
 */
export function escalationAnswers(escalation: {
  readonly kind?: EscalationKind;
  readonly question: { readonly options?: readonly string[] };
  readonly recommendation?: { readonly option?: string };
}): {
  readonly default: string | undefined;
  readonly alternatives: readonly string[];
} {
  const replies = escalationQuickReplies(escalation);
  const recommended =
    escalation.recommendation === undefined
      ? undefined
      : (escalation.recommendation.option ?? YES_REPLY);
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

/**
 * Pending `escalation` put back to its task's draft (`EscalationDraft.held`):
 * something stronger stands on its task (`under`: a trouble, or a
 * member's live request), and a task shows one thing at a time
 * (`model/forMaster.ts`). Kept as it was — its screening, its release, its
 * premise, its condition — and told to nobody: shown again by the draft's
 * promotion once nothing stands on the task.
 */
export function holdEscalation(
  escalation: Escalation,
  under: HeldUnder,
  now: number,
): Escalation {
  if (!isPending(escalation))
    refuse(
      `!${String(escalation.id)} は ${escalationState(escalation)} です。下書きに戻せるのは未処理のものだけです。`,
    );
  return {
    ...escalation,
    draft: {
      held:
        under.trouble !== undefined
          ? { at: now, trouble: under.trouble }
          : { at: now, escalation: under.escalation },
    },
  };
}

/** The note on an escalation withdrawn with its task (closed or dropped). */
export const TASK_CLOSED_NOTE = "タスクが閉じたので取り下げ";

/** The orchestrator takes it back: the question no longer stands. */
export function withdrawEscalation(
  escalation: Escalation,
  note: string | undefined,
  now: number,
): Escalation {
  if (!isPending(escalation) && !isDraft(escalation))
    refuse(
      `!${String(escalation.id)} is ${escalationState(escalation)} already.`,
    );
  const checked = checkNote(note);
  // Withdrawn, it waits for no screening: its state is what it holds, and
  // one left `screening` was screened again on every pass (sent back, or
  // withdrawn at its hour, it was sent to the leader for ever).
  const { screening: _screening, draft: _draft, ...rest } = escalation;
  void _screening;
  void _draft;
  return {
    ...rest,
    withdrawn: {
      at: now,
      ...(checked === undefined ? {} : { note: checked }),
    },
  };
}

// --- on disk ------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finiteTime(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    refuse(`${what} is not a time.`);
  return value;
}

export function strings(value: unknown, what: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((one) => typeof one !== "string"))
    refuse(`${what} is not a list of strings.`);
  return value as string[];
}

export function labelsFrom(
  value: unknown,
  where: string,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) refuse(`${where}'s link labels are not a record.`);
  return Object.fromEntries(
    Object.entries(value).map(([link, label]) => {
      if (typeof label !== "string")
        refuse(`${where}'s label of ${link} is not text.`);
      return [link, label];
    }),
  );
}

/**
 * One escalation read back from the file; refused when it does not read.
 * One from before the kinds was converted with the file's version 6
 * (`migrateTasksV5`): every one here has its origin and kind.
 */
export function escalationFrom(value: unknown, where: string): Escalation {
  if (!isRecord(value)) refuse(`${where} is not an escalation.`);
  const id = value["id"];
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
    refuse(`${where}'s id is not a positive whole number.`);
  const taskId = value["taskId"];
  if (typeof taskId !== "number" || !Number.isInteger(taskId) || taskId < 1)
    refuse(`${where}'s task is not a positive whole number.`);
  for (const gone of [
    "workflowState",
    "subject",
    "repeats",
    "prompt",
    "rule",
    "addenda",
  ])
    if (value[gone] !== undefined)
      refuse(
        `${where} has \`${gone}\`, which no escalation of this version has (a file of an older DevHub is converted when it is read).`,
      );
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const question = value["question"];
  if (!isRecord(question) || typeof question["markdown"] !== "string")
    refuse(`${where} has no question.`);
  const read = kindOf(value, where);
  const options = checkOptions(
    strings(question["options"], `${where}'s options`),
  );
  const answer = value["answer"];
  if (answer !== undefined && !isRecord(answer))
    refuse(`${where}'s answer is not a record.`);
  const withdrawn = value["withdrawn"];
  if (withdrawn !== undefined && !isRecord(withdrawn))
    refuse(`${where}'s withdrawal is not a record.`);
  return {
    id,
    taskId,
    title: checkTitle(value["title"]),
    question: {
      markdown: checkMarkdown(question["markdown"]),
      at: finiteTime(question["at"], `${where}'s question time`),
      ...(options === undefined ? {} : { options }),
    },
    ...checkLinks(
      strings(value["links"], `${where}'s links`),
      labelsFrom(value["linkLabels"], where),
    ),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    ...(answer === undefined
      ? {}
      : {
          answer: {
            markdown: checkMarkdown(
              typeof answer["markdown"] === "string" ? answer["markdown"] : "",
              `${where}'s answer`,
            ),
            at: finiteTime(answer["at"], `${where}'s answer time`),
            ...(typeof answer["option"] === "string"
              ? { option: answer["option"] }
              : {}),
            ...(answer["accepted"] === true ? { accepted: true as const } : {}),
            ...(answer["quickReply"] === true
              ? { quickReply: true as const }
              : {}),
            ...(typeof answer["executed"] === "string"
              ? { executed: answer["executed"] }
              : {}),
            ...answeredByFrom(answer["by"]),
          },
        }),
    ...(withdrawn === undefined || answer !== undefined
      ? {}
      : {
          withdrawn: {
            at: finiteTime(withdrawn["at"], `${where}'s withdrawal time`),
            ...(typeof withdrawn["note"] === "string" &&
            withdrawn["note"] !== ""
              ? { note: withdrawn["note"] }
              : {}),
          },
        }),
    ...ruleFieldsFrom(value),
    origin: read.origin,
    kind: read.kind,
    // A step is an approval's alone (`checkStep`).
    ...(read.kind === "approval" && typeof value["step"] === "string"
      ? { step: value["step"] }
      : {}),
    ...conditionFieldsFrom(value, where),
  };
}

/** A stored condition (`Escalation.condition`); refused when it does not read. */
function conditionFrom(value: unknown, where: string): EscalationCondition {
  if (
    !isRecord(value) ||
    typeof value["subject"] !== "string" ||
    typeof value["kind"] !== "string" ||
    typeof value["marks"] !== "string"
  )
    refuse(`${where}'s condition is not a subject, a kind and marks.`);
  return {
    subject: value["subject"],
    kind: value["kind"],
    marks: value["marks"],
  };
}

/** The condition, read back; refused when it does not read. */
function conditionFieldsFrom(
  value: Record<string, unknown>,
  where: string,
): Pick<Escalation, "condition"> {
  return value["condition"] === undefined
    ? {}
    : { condition: conditionFrom(value["condition"], where) };
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

/** What a stored escalation is (`escalationFrom`). */
interface ReadKind {
  readonly origin: EscalationOrigin;
  readonly kind: EscalationKind;
}

/**
 * The kinds DevHub kept before an escalation's kind became what its answer
 * does by rule (statiolake/project-items#194), and what each is now —
 * the one place they are read (`kindOf`, on load): a `proceed` that named a
 * step is that step's `approval`; one that named none, a
 * `blocked_by_mechanism`, an `observed`, and DevHub's `sign_in` and
 * `member_failed` (a member's stop, a trouble now: `RETIRED_STOP_CONDITIONS`)
 * are plain `question`s, their buttons kept as they were raised.
 */
export function retiredKind(
  kind: string,
  step: unknown,
): EscalationKind | undefined {
  switch (kind) {
    case "proceed":
      return typeof step === "string" && step !== "" ? "approval" : "question";
    case "blocked_by_mechanism":
    case "observed":
    case "sign_in":
    case "member_failed":
      return "question";
    default:
      return undefined;
  }
}

/**
 * The conditions DevHub raised a member's stop on as an escalation before
 * a stop was a trouble (`sign_in`, `member_failed`): one still open on
 * load is withdrawn (`retireStopEscalations`), and the pass raises the
 * stop as a trouble if it still reads.
 */
export const RETIRED_STOP_CONDITIONS: readonly string[] = [
  "sign_in",
  "member_failed",
];

/** The note on a member's stop escalation withdrawn on load. */
export const RETIRED_STOP_NOTE =
  "メンバーの停止は困りごとで上がるようになったので取り下げ (止まったままなら困りごととして上がる)";

/**
 * A stored escalation's origin and kind, both as this DevHub knows them —
 * a retired kind read as what it is now (`retiredKind`); refused otherwise.
 * What the board held apart before version 7 (the ledger's rows to the
 * person) became escalations with it (`migrateTasksV6`).
 */
function kindOf(value: Record<string, unknown>, where: string): ReadKind {
  const origin = value["origin"];
  if (origin !== "member" && origin !== "leader" && origin !== "devhub")
    refuse(
      `${where}'s origin ${JSON.stringify(origin)} is not one (member, leader, devhub).`,
    );
  const kind = value["kind"];
  if (typeof kind !== "string")
    refuse(`${where}'s kind ${JSON.stringify(kind)} is not one.`);
  const now = isEscalationKind(kind) ? kind : retiredKind(kind, value["step"]);
  if (now === undefined)
    refuse(`${where}'s kind ${JSON.stringify(kind)} is not one.`);
  return { origin, kind: now };
}

/** A stored `Escalation.draft`, read back. */
function draftFrom(value: Record<string, unknown>): EscalationDraft {
  const held = value["held"];
  return {
    ...(typeof value["by"] === "string" ? { by: value["by"] } : {}),
    ...(!isRecord(held) || typeof held["at"] !== "number"
      ? {}
      : typeof held["trouble"] === "number"
        ? { held: { at: held["at"], trouble: held["trouble"] } }
        : typeof held["escalation"] === "number"
          ? { held: { at: held["at"], escalation: held["escalation"] } }
          : {}),
  };
}

/** The recommendation, premise and the rule's fields, read back. */
function ruleFieldsFrom(
  value: Record<string, unknown>,
): Partial<
  Pick<
    Escalation,
    | "recommendation"
    | "premise"
    | "agentId"
    | "cause"
    | "screening"
    | "screener"
    | "summary"
    | "checks"
    | "draft"
    | "screened"
    | "suppress"
    | "notStanding"
    | "leaderCopy"
    | "leaderTold"
  >
> {
  const recommendation = value["recommendation"];
  const premise = value["premise"];
  return {
    ...(isRecord(recommendation) && typeof recommendation["text"] === "string"
      ? {
          recommendation: {
            text: recommendation["text"],
            ...(typeof recommendation["option"] === "string"
              ? { option: recommendation["option"] }
              : {}),
            reversible: recommendation["reversible"] === true,
            ...(typeof recommendation["undo"] === "string"
              ? { undo: recommendation["undo"] }
              : {}),
          },
        }
      : {}),
    ...(isRecord(premise) &&
    isRecord(premise["tasks"]) &&
    isRecord(premise["branches"]) &&
    typeof premise["at"] === "number"
      ? {
          premise: {
            tasks: Object.fromEntries(
              Object.entries(premise["tasks"]).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === "number",
              ),
            ),
            branches: Object.fromEntries(
              Object.entries(premise["branches"]).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            ),
            at: premise["at"],
          },
        }
      : {}),
    ...(isRecord(value["screening"]) &&
    typeof value["screening"]["by"] === "string"
      ? { screening: { by: value["screening"]["by"] } }
      : {}),
    ...screenerFrom(value["screener"]),
    ...(typeof value["summary"] === "string" && value["summary"] !== ""
      ? { summary: value["summary"] }
      : {}),
    ...(textList(value["checks"]).length === 0
      ? {}
      : { checks: textList(value["checks"]) }),
    ...(isRecord(value["draft"]) ? { draft: draftFrom(value["draft"]) } : {}),
    ...suppressFrom(value["suppress"]),
    ...(value["notStanding"] === true ? { notStanding: true as const } : {}),
    ...(isRecord(value["screened"]) &&
    typeof value["screened"]["at"] === "number" &&
    typeof value["screened"]["by"] === "string" &&
    typeof value["screened"]["reason"] === "string"
      ? {
          screened: {
            at: value["screened"]["at"],
            by: value["screened"]["by"],
            reason: value["screened"]["reason"],
          },
        }
      : {}),
    ...(typeof value["agentId"] === "string" && value["agentId"] !== ""
      ? { agentId: value["agentId"] }
      : {}),
    ...causeFrom(value["cause"]),
    ...leaderCopyFrom(value["leaderCopy"]),
    ...(typeof value["leaderTold"] === "number"
      ? { leaderTold: value["leaderTold"] }
      : {}),
  };
}

/**
 * The copy owed to the main leader, read back. Never dropped while it is
 * there at all: a field that does not read is left out of it, and the copy
 * still goes (the escalation's own text is its substance).
 */
function leaderCopyFrom(value: unknown): { leaderCopy?: LeaderCopy } {
  if (!isRecord(value)) return {};
  const words = Array.isArray(value["words"]) ? value["words"] : [];
  return {
    leaderCopy: {
      who: typeof value["who"] === "string" ? value["who"] : "",
      words: words.filter(isRecord).flatMap((one) =>
        typeof one["text"] !== "string"
          ? []
          : [
              {
                text: one["text"],
                ...(typeof one["option"] === "string"
                  ? { option: one["option"] }
                  : {}),
                ...(Array.isArray(one["pictures"])
                  ? { pictures: textList(one["pictures"]) }
                  : {}),
              },
            ],
      ),
    },
  };
}

/** The screener's verdict, read back; one that does not read is left out. */
function screenerFrom(value: unknown): { screener?: EscalationScreener } {
  if (!isRecord(value)) return {};
  const { at, verdict, reason } = value;
  if (typeof at !== "number" || typeof reason !== "string") return {};
  if (typeof verdict !== "string") return {};
  if (verdict !== "failed" && !isScreenerVerdict(verdict)) return {};
  return { screener: { at, verdict, reason } };
}

/** A `suppress_event`'s event and subject, read back; one that does not read is left out. */
function suppressFrom(value: unknown): { suppress?: EventSuppression } {
  if (!isRecord(value)) return {};
  const event = value["event"];
  const subject = value["subject"];
  if (typeof event !== "string" || !isStandingKind(event)) return {};
  if (typeof subject !== "string") return {};
  return { suppress: { event, subject } };
}

/**
 * `cause`, read back; one that does not read is left out, and so is the
 * "unknown" one DevHub once stored where it knew none (it says nothing).
 */
function causeFrom(value: unknown): { cause?: EscalationCause } {
  if (!isRecord(value) || typeof value["words"] !== "string") return {};
  const kinds = textList(value["kinds"]);
  if (
    kinds.length === 0 ||
    kinds.includes("unknown") ||
    value["words"] === "unknown" ||
    value["words"] === ""
  )
    return {};
  return {
    cause: {
      kinds,
      words: value["words"],
      ...(typeof value["fork"] === "string" ? { fork: value["fork"] } : {}),
      ...(value["followUp"] === true ? { followUp: true as const } : {}),
    },
  };
}

/** An answer's `by`, read back; anything that does not read is left out. */
function answeredByFrom(value: unknown): { by?: EscalationAnsweredBy } {
  if (!isRecord(value)) return {};
  const kind = value["kind"];
  const agentId = value["agentId"];
  const reason = value["reason"];
  if (kind !== "handler" && kind !== "router") return {};
  if (typeof agentId !== "string" || agentId === "") return {};
  if (typeof reason !== "string") return {};
  const undo = value["undo"];
  return {
    by: {
      kind,
      agentId,
      reason,
      ...(typeof undo === "string" && undo !== "" ? { undo } : {}),
    },
  };
}

/**
 * The board's buttons of `kind`, as raised or released (`KindCard.options`);
 * undefined: the raiser's own (a DevHub bug's, an observation's).
 */
export function kindOptions(
  kind: EscalationKind,
): readonly string[] | undefined {
  return KIND_CARDS[kind].options;
}

/**
 * The special button `escalation`'s answer `markdown` presses
 * (`KindCard.specials`): 「すすめてよい」 on an `approval`, 「完了」 on a
 * `done`, 「上限回復まで待つ」 or 「閉じて開き直す」 on a `usage_limit`,
 * 「通知を止めてよい」 on a `suppress_event`; undefined: none — the
 * answer is words (and a quick reply) for the leader.
 */
export function specialOf(
  escalation: Escalation,
  markdown: string,
): SpecialEffect | undefined {
  return specialButtonOf(escalation, markdown)?.effect;
}

/** The special button `markdown` is, pressed alone, on `escalation`'s kind. */
function specialButtonOf(
  escalation: Escalation,
  markdown: string,
): SpecialButton | undefined {
  const said = markdown.trim();
  return (KIND_CARDS[escalation.kind].specials ?? []).find(
    (one) => one.button === said,
  );
}

/**
 * Whether the person's answer to `escalation` — the button pressed
 * (`option`), their words (`markdown`) — goes to a leader
 * (statiolake/project-items#376): every answer does but a special button
 * pressed alone, with no words of theirs beside it, whose rule DevHub
 * applied (`applied`: its premise held) and which leaves a leader nothing
 * to act on (`SpecialButton.leaderActs`): DevHub's rule is all of it. One
 * whose rule was not applied (a premise that moved) goes, the leader told
 * what stood.
 */
export function toLeader(
  escalation: Escalation,
  answer: { readonly option?: string; readonly markdown: string },
  applied: boolean,
): boolean {
  if (!applied) return true;
  const special = specialButtonOf(escalation, answer.option ?? answer.markdown);
  if (special === undefined || special.leaderActs) return true;
  const words = answer.markdown.trim();
  return words !== "" && words !== special.button;
}

/**
 * Why the leader may not answer `escalation` (`escalation screen N
 * answer`); undefined: it may. Enforced in the service, not only in the
 * charter (`docs/orchestrator.md`, "The person's answer, and the
 * leader's"): the leader answers what waits for its screening, and nothing
 * on the board.
 */
export function leaderTurnAnswerRefusal(
  escalation: Escalation,
): string | undefined {
  const id = `!${String(escalation.id)}`;
  const state = escalationState(escalation);
  if (state === "screening") return ownScreeningRefusal(escalation);
  if (state !== "open")
    return `${id} は ${state} です。答えられるのは未処理のものだけです。`;
  return `${id} はマスターのボードにあり、答えるのはマスターだけです。それまでにすることをメンバーに伝えるか (agent send)、もう成り立たないなら取り下げてください。`;
}

/**
 * Why a leader turn may not judge `escalation` in screening (`escalation
 * screen N answer|release`); undefined: it may. The leader's own (an
 * outside caller's among them) is the screener's to read on its way to the
 * master: the leader neither answers nor releases what it raised itself
 * (statiolake/project-items#371).
 */
export function ownScreeningRefusal(
  escalation: Escalation,
): string | undefined {
  if (escalation.origin !== "leader") return undefined;
  return `!${String(escalation.id)} はリーダー自身が上げたもので、スクリーナーが読んでいます (マスターにしか決められないものだけがボードに出て、ほかは理由とともにあなたに返ります)。自分で答えたり出したりはしません: 返ってくるのを待つか、もう要らなければ escalation withdraw ${String(escalation.id)} で取り下げてください。`;
}

/** `#12`, `12`, `E12` or `!12`: the id it names, or undefined. */
export function parseEscalationId(text: string): number | undefined {
  const match = /^(?:!|#|e|E|esc=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}
