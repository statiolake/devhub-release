/**
 * Escalations (`docs/orchestrator.md`, "Escalations"): **anything that asks
 * the person for a judgement** — one store, one number space (`!N`), one
 * lifecycle, whoever raises it (a task's member, the leader, `task done`,
 * DevHub) and whatever it is about.
 *
 * - **Every answer goes to the leader** (a leader turn about its task, or
 *   the main leader for one on a tracking task): the leader digests the
 *   person's words and decides — tells the member, acts itself, records
 *   it. A kind's special button (`KindCard.special`) has DevHub do one
 *   thing by rule first (「完了」 closes the task, 「すすめてよい」 records
 *   the approval, 「リトライ」 runs again what failed); the answer still
 *   goes to the leader.
 * - **Every escalation is on a task** (`Escalation.taskId`): one raised
 *   about no task, or that cannot be shown on its own, is put on a tracking
 *   task made for it (`Task.tracking`), which closes with it. Constructing
 *   one with no task is a DevHub bug (`createEscalation` throws).
 * - **It ends by an answer, at the hour, with its member running, or with
 *   its task** — nothing else takes it off the board: no premise, no
 *   condition read false. Its member running withdraws what its task
 *   shows (a `devhub_bug` goes to a tracking task instead, its number
 *   kept); its task closed or dropped withdraws it. At the hour every kind
 *   but `devhub_bug` is withdrawn (`KindCard.hour`); whatever still needs
 *   the person is raised again by whoever raised it (an agent judging
 *   again, DevHub's rule reading its condition again).
 * - **Two slots per task**: one shown, one draft. What an agent raises is
 *   the task's draft (a second is refused, naming it), shown once its
 *   raiser stops and the slot is free; what DevHub raises is shown at
 *   once, on the task when its slot is free, else on a tracking task of
 *   its own (its condition still naming the task), never dropped. One
 *   stands per DevHub condition (`Escalation.condition`).
 *
 * A member's is held for a leader turn that screens it (`screening`):
 * sent back (withdrawn), answered by the leader, or released to the board
 * as written. Answered or withdrawn, it is closed for good: a follow-up is
 * a new one, and a withdrawn one is raised again with `escalation
 * reraise`.
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import { REQUEST_UPDATED, RETRY_OPTION } from "./devhubEscalation.js";
import { STANDING_KINDS, isStandingKind } from "./standing.js";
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
 * The kinds a member chooses from (`escalation new --kind`): permission to
 * go ahead with a step that is hard to undo, something agents cannot do by
 * construction (a credential, a secret, access), a DevHub bug, muting an
 * event DevHub keeps saying about its pull request (`suppress_event`).
 * `done` is `task done`'s, never `escalation new`'s; `observed` is DevHub's.
 */
export const MEMBER_KINDS = [
  "proceed",
  "blocked_by_mechanism",
  "devhub_bug",
  "suppress_event",
] as const;

export type MemberKind = (typeof MEMBER_KINDS)[number];

/** Every kind of escalation (`KIND_CARDS`). */
export const ESCALATION_KINDS = [
  ...MEMBER_KINDS,
  "done",
  "observed",
  "usage_limit",
  "browser_handover",
] as const;

export type EscalationKind = (typeof ESCALATION_KINDS)[number];

export function isMemberKind(kind: string): kind is MemberKind {
  return (MEMBER_KINDS as readonly string[]).includes(kind);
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
  /** 「リトライ」: DevHub runs again what it raised it on (a failure, a notice the leader's turns did not settle). */
  | "retry"
  /** 「上限回復まで待つ」: the task waits on the reset, holding no slot, and its member is resumed then. */
  | "wait_reset"
  /** 「閉じて開き直す」: the member's agent closed, a member started afresh on a profile chosen by usage. */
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
}

/**
 * A kind's card ("The kinds"): the one place a kind is read from. A kind
 * is a label and two facts — whether the hour reviews it, and its special
 * buttons; everything else about an escalation is the same for every kind.
 */
export interface KindCard {
  readonly kind: EscalationKind;
  /** What it asks the person for, in a phrase. */
  readonly means: Words;
  /** What falls under it. */
  readonly examples?: Words;
  /** Who raises it, in words (the spec's table; nothing branches on it). */
  readonly raisedBy: string;
  /**
   * Withdrawn at the hour (`THE_HOUR_MS`) while unanswered: every kind but
   * `devhub_bug`, which stands until it is answered.
   */
  readonly hour: boolean;
  /**
   * Stands while its task's member runs (docs/orchestrator.md, "An
   * escalation and a running member"): not withdrawn when the member moves
   * on, since it is not about the member being stuck. Absent: withdrawn.
   */
  readonly standsWhileRunning?: true;
  /** The board's buttons as raised; absent: the raiser's own, or none. */
  readonly options?: readonly string[];
  /** Its special buttons and what DevHub does on each by rule, first. */
  readonly specials?: readonly SpecialButton[];
  /** What a member is told besides, raising it (the member's skill). */
  readonly memberNote?: string;
}

/** A `usage_limit`'s 「上限回復まで待つ」: the task waits on the reset. */
export const LIMIT_WAIT = "上限回復まで待つ";
/** A `usage_limit`'s 「閉じて開き直す」: the member started afresh on another profile. */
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
 * The events a `suppress_event` may mute (docs/orchestrator.md, "Muting an
 * event: `suppress_event`"): a closed list, `ci_failing` alone for now. The
 * shape is generic — an event kind and its subject — but muting any news
 * would mostly be wrong and would hide what the member must hear.
 */
export const SUPPRESSIBLE_EVENTS = ["ci_failing"] as const;

export type SuppressibleEvent = (typeof SUPPRESSIBLE_EVENTS)[number];

export function isSuppressibleEvent(event: string): event is SuppressibleEvent {
  return (SUPPRESSIBLE_EVENTS as readonly string[]).includes(event);
}

/**
 * Why `event` may not be muted; undefined: it may (`SUPPRESSIBLE_EVENTS`).
 * Said by name, with why.
 */
export function suppressRefusal(event: string): string | undefined {
  if (isSuppressibleEvent(event)) return undefined;
  return `--event ${JSON.stringify(event)} cannot be muted: only ${SUPPRESSIBLE_EVENTS.join(", ")} can (a CI failure whose cause is outside the work, e.g. an external service, that DevHub would otherwise say on every new head). Other news (review comments, comments, conflicts, mentions, a closed pull request) is about the work itself: handle it, or escalate what blocks you with another kind.`;
}

/** Refused: `--event` or `--pr` on another kind than `suppress_event`. */
export const SUPPRESS_ONLY =
  "--event and --pr go with --kind suppress_event only.";

/** Refused: a `suppress_event` without its event and subject — the command line's and the store's one wording. */
export const SUPPRESS_NEEDS =
  "--kind suppress_event needs --event ci_failing and --pr <the pull request's URL>: which news to mute, about which of your task's pull requests.";

/**
 * What a `suppress_event` asks to mute (`Escalation.suppress`): an event
 * kind and its subject — for `ci_failing`, a pull request of the task by its
 * card key (`https://github.com/o/r/pull/12`).
 */
export interface EventSuppression {
  readonly event: SuppressibleEvent;
  readonly subject: string;
}

/**
 * An event muted for good on a task (`Task.suppressed`): the person's
 * 「通知を止めてよい」 on `suppress_event` `escalation`. It ends with the
 * subject (its pull request closed or merged) or the task.
 */
export interface SuppressedEvent extends EventSuppression {
  readonly escalation: number;
  readonly at: number;
}

/** How an event about a subject stands muted: held by an escalation, or muted. */
export interface EventMute {
  /** `held`: a `suppress_event` about it is pending or a draft; `muted`: approved. */
  readonly state: "held" | "muted";
  readonly escalation: number;
}

/**
 * The subjects whose `event` is not said on a task now, by subject: those
 * the person muted (`suppressed`, `Task.suppressed`), and those a
 * `suppress_event` of the task's still waiting — a draft, screened or on the
 * board — holds (docs/orchestrator.md, "Muting an event: `suppress_event`").
 * Level-triggered: the hold ends the moment that escalation closes, and a
 * condition holding then is said again.
 */
export function eventMutes(
  event: SuppressibleEvent,
  suppressed: readonly SuppressedEvent[] | undefined,
  escalations: readonly Escalation[],
): ReadonlyMap<string, EventMute> {
  const out = new Map<string, EventMute>();
  for (const one of escalations) {
    const asked = one.suppress;
    if (one.kind !== "suppress_event" || asked?.event !== event) continue;
    if (!isPending(one) && !isDraft(one)) continue;
    out.set(asked.subject, { state: "held", escalation: one.id });
  }
  for (const one of suppressed ?? [])
    if (one.event === event)
      out.set(one.subject, { state: "muted", escalation: one.escalation });
  return out;
}

/** Every kind's card: the one table. */
export const KIND_CARDS: Readonly<Record<EscalationKind, KindCard>> = {
  proceed: {
    kind: "proceed",
    means: {
      ja: "取り返しのつかない工程に進んでよいか",
      en: "permission to go ahead with a step that is hard to undo",
    },
    examples: {
      ja: "レビューの公開・マージ・リリース・削除・他人への連絡",
      en: "publishing a review, merging, releasing, deleting, writing to someone",
    },
    raisedBy:
      "a member (`escalation new --kind proceed [--step S]`), the leader",
    hour: true,
    options: ["すすめてよい", "直してほしい"],
    specials: [
      {
        button: "すすめてよい",
        effect: "approve",
        does: 'records the step (`Task.approvals`), its premise unchanged, which lets the task enter the state that needs it ("Workflows")',
      },
    ],
    memberNote:
      'With a workflow, a state marked `approval = "<step>"` (`task show` says which) is entered only with the master\'s 「すすめてよい」 on a `proceed` for that step: `--step <step>` (left out when there is one). Show the evidence (real output, test or CI results, screenshots, the pull request).',
  },
  blocked_by_mechanism: {
    kind: "blocked_by_mechanism",
    means: {
      ja: "エージェントには仕組み上できないこと",
      en: "something agents cannot do by construction",
    },
    examples: {
      ja: "認証情報・秘密・アクセス",
      en: "a login, a credential or secret, an OAuth approval, access",
    },
    raisedBy: "a member, the leader",
    hour: true,
    options: ["済ませた", "できない"],
    memberNote:
      "Say what is needed, where (which machine, which command) and what goes on once done; never the secret itself.",
  },
  devhub_bug: {
    kind: "devhub_bug",
    means: {
      ja: "DevHub の不具合",
      en: "DevHub misbehaving or lacking what the work needs",
    },
    examples: {
      ja: "DevHub が自分で見つけた失敗、リーダーの 2 回の番で片づかない通知、使えるプロファイルがない",
      en: "a failure DevHub found in itself, a notice the leader's two turns did not settle, no usable profile",
    },
    raisedBy: "a member, the leader (or an outside caller), DevHub",
    hour: false,
    specials: [
      {
        button: RETRY_OPTION,
        effect: "retry",
        does: "DevHub runs again what failed (a notice's count starts again; held deliveries are started now); offered when DevHub raised it",
      },
    ],
  },
  done: {
    kind: "done",
    means: {
      ja: "作業が終わり、残りがない",
      en: "the work is finished, nothing left",
    },
    raisedBy: "`task done` (never `escalation new`)",
    hour: true,
    options: ["完了", "直してほしい"],
    specials: [
      {
        button: "完了",
        effect: "close",
        does: 'the task is closed at once, by rule, with the cleanup ("Completion")',
      },
    ],
  },
  observed: {
    kind: "observed",
    means: {
      ja: "DevHub が見ていて、マスターにしか決められないこと",
      en: "something DevHub sees that only the person can settle",
    },
    examples: {
      ja: "メンバーの CLI の権限の確認・質問、黙ったメンバー、読めないカード",
      en: "a member's CLI on a permission prompt or a question, a silent member, cards DevHub cannot read",
    },
    raisedBy: "DevHub; the leader (`agent forward`)",
    hour: true,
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
    // The reset can be hours off: withdrawn at the hour, the person would
    // lose the choice while the task still waits.
    hour: false,
    options: [LIMIT_WAIT, LIMIT_REOPEN],
    specials: [
      {
        button: LIMIT_WAIT,
        effect: "wait_reset",
        does: 'nothing more: the task already waits on the reset holding no slot (`max_running`), and DevHub resumes its member on its session once the limit resets ("Usage limits")',
      },
      {
        button: LIMIT_REOPEN,
        effect: "reopen",
        does: 'DevHub closes the agent and starts the task\'s member afresh in the same Workspace, on the profile of the same purpose usage picks (`[orchestrator.purposes]`, "Usage limits")',
      },
    ],
  },
  suppress_event: {
    kind: "suppress_event",
    means: {
      ja: "DevHub の知らせが誤りなので、その PR について止めてよいか",
      en: "muting news DevHub keeps giving about a pull request, believed wrong",
    },
    examples: {
      ja: "作業の外の原因 (外部サービスの障害など) で落ち続ける CI の ci_failing",
      en: "ci_failing for a CI that fails from a cause outside the work, such as an external service",
    },
    raisedBy:
      "a member (`escalation new --kind suppress_event --event ci_failing --pr URL`), the leader",
    // Nothing outside DevHub settles whether DevHub should go on saying
    // it: withdrawn at the hour, the news would only come back.
    hour: false,
    // Not about the member being stuck: its member working on (other
    // work, other news) leaves it — and its hold — standing.
    standsWhileRunning: true,
    options: [SUPPRESS_YES, SUPPRESS_NO],
    specials: [
      {
        button: SUPPRESS_YES,
        effect: "suppress",
        does: 'the event is no longer said about that pull request (`Task.suppressed`), until it is closed or merged or the task ends; any other answer ends the hold, and a failure standing then is said again ("Muting an event: `suppress_event`")',
      },
    ],
    memberNote:
      "Only `--event ci_failing` is taken, about one of your task's pull requests (`--pr URL`), when you believe its CI fails from a cause outside the work. While it waits, DevHub holds that pull request's `ci_failing`; the master's 「通知を止めてよい」 mutes it until the pull request closes, any other answer brings it back.",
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
    // The member is blocked on exactly this: withdrawn at the hour, it
    // would wait on a request nobody shows.
    hour: false,
    // Its member is in a turn the whole time (the waiting `browser ask`):
    // that is the wait itself, not the member moving on.
    standsWhileRunning: true,
    options: [BROWSER_DECLINE],
    specials: [
      {
        button: BROWSER_DECLINE,
        effect: "decline_browser",
        does: "DevHub declines the agent's `browser ask` with the person's words (any answer does), and the agent goes on at once; handing the browser back in the browser is the other answer: it closes the escalation and the agent resumes (\"Handing the browser to the person\")",
      },
    ],
  },
};

/**
 * The hour (`docs/orchestrator.md`, "The hour"): an escalation of a kind
 * the hour reviews (`KindCard.hour`), open this long of the orchestrator's
 * time from its raise (`createdAt`), is withdrawn by DevHub — what it asks
 * the person ("may I contact X?", "may I merge Y first?") is most often
 * settled outside DevHub within it, which DevHub cannot see. Whoever
 * raised it raises it again if it still needs the person.
 */
export const THE_HOUR_MS = 60 * 60_000;

/** The board's buttons of a `proceed`: go ahead, or redo. */
export const PROCEED_OPTIONS = KIND_CARDS.proceed.options!;
/** The board's buttons of a `blocked_by_mechanism`. */
export const BLOCKED_OPTIONS = KIND_CARDS.blocked_by_mechanism.options!;
/** The board's buttons of a `done`: close it, or redo. */
export const DONE_OPTIONS = KIND_CARDS.done.options!;
/** A `proceed`'s go-ahead. */
export const PROCEED_YES = KIND_CARDS.proceed.specials![0]!.button;
/** A `done`'s 「完了」: the task closed at once. */
export const DONE_YES = KIND_CARDS.done.specials![0]!.button;
/** An agent's DevHub bug that asks for an update: its one button. */
export { REQUEST_UPDATED, RETRY_OPTION };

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
  /** The decision-log id it cites (`decisions show`). */
  readonly decision?: string;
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
   * A `proceed`'s premise, taken at release: read when 「すすめてよい」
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
   */
  readonly draft?: { readonly by?: string };
  /**
   * Raised by a member and not yet on the person's board: a leader turn
   * screens it (`escalation screen`). `by`: the agent that raised it.
   */
  readonly screening?: { readonly by: string };
  /** A `proceed`'s workflow step (`--step`): a state's `approval`. */
  readonly step?: string;
  /** A `suppress_event`'s event and subject (`--event`, `--pr`). */
  readonly suppress?: EventSuppression;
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
   * DevHub's: the condition (or failure) it raised it on — what keeps it
   * from raising the same one again while it is open (`standsFor`).
   */
  readonly condition?: EscalationCondition;
}

/**
 * What DevHub raised an escalation on (`Escalation.condition`): its rule's
 * condition — subject, kind and marks, as the ledger keys one — or a
 * failure (kind `devhub_bug`, marked `<what failed> <subject>`).
 */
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

/** Whether pending `one` stands for `condition`: DevHub raised it on it. */
export function standsFor(
  one: Escalation,
  condition: EscalationCondition,
): boolean {
  return isPending(one) && raisedOn(one, condition);
}

/**
 * Whether `condition` is a row of the ledger turned to the person: a
 * notice to the leader its turns did not settle (`then: "devhub_bug"`), or
 * a member's question no leader turn answered (`then: "forward"`). It is
 * that row said, never a fact the row's own condition reads (the
 * service's `#escalated` with `turned` false).
 */
export function fromLedger(condition: EscalationCondition): boolean {
  return isStandingKind(condition.kind);
}

/**
 * Whether 「リトライ」 has something to run again for `condition`: a
 * failure (`devhub_bug`: the rule that found it tries again), a notice
 * to the leader its turns did not settle (counted afresh for the leader),
 * or deliveries held for no usable profile (`no_profile`: started now).
 */
export function retryable(condition: EscalationCondition): boolean {
  return (
    condition.kind === "devhub_bug" ||
    condition.kind === "no_profile" ||
    (isStandingKind(condition.kind) &&
      STANDING_KINDS[condition.kind].then === "devhub_bug")
  );
}

/** Whether 「リトライ」 is offered on `one`: its condition is `retryable`. */
export function offersRetry(one: Escalation): boolean {
  return one.condition !== undefined && retryable(one.condition);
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
 * member's — a member nagged over its own `task done` stalls on nothing.
 * The one fact every "has the member escalated?" reads: the loop's nag and
 * `stalled`, a nag on its way, the notices' pending.
 *
 * A report the leader sends back is withdrawn, so it does not count: the
 * send-back is a delivery to the member (it works on it, or its run waits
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

export function checkTitle(title: string, what = "an escalation"): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) refuse(`${what} needs a title.`);
  if ([...trimmed].length > TITLE_LIMIT)
    refuse(`a title is at most ${String(TITLE_LIMIT)} characters.`);
  if (CONTROL.test(trimmed)) refuse("a title is one line of text.");
  return trimmed;
}

export function checkMarkdown(markdown: string, what = "the body"): string {
  if (markdown.trim().length === 0) refuse(`${what} is empty.`);
  if (markdown.length > MARKDOWN_LIMIT)
    refuse(`${what} is longer than ${String(MARKDOWN_LIMIT)} characters.`);
  return markdown.replace(/\s+$/u, "");
}

export function checkOptions(
  options: readonly string[] | undefined,
): readonly string[] | undefined {
  if (options === undefined || options.length === 0) return undefined;
  if (options.length > OPTIONS_MAX)
    refuse(`at most ${String(OPTIONS_MAX)} options.`);
  const checked = options.map((option) => {
    const trimmed = option.trim();
    if (trimmed.length === 0) refuse("an option is empty.");
    if ([...trimmed].length > OPTION_LIMIT)
      refuse(`an option is at most ${String(OPTION_LIMIT)} characters.`);
    if (CONTROL.test(trimmed)) refuse("an option is one line of text.");
    return trimmed;
  });
  if (new Set(checked).size !== checked.length)
    refuse("the same option is given twice.");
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
        `${JSON.stringify(link)} is not a devhub: link: ${parsed.problem}`,
      );
    return formatDevhubLink(parsed.link);
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    refuse(`${JSON.stringify(link)} is not a URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    refuse(
      `a link is an http(s) URL or a devhub: link, not ${JSON.stringify(link)}.`,
    );
  return url.toString();
}

export function checkLinkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "") refuse("a link's label is empty.");
  if ([...trimmed].length > LINK_LABEL_LIMIT)
    refuse(`a link's label is at most ${String(LINK_LABEL_LIMIT)} characters.`);
  if (CONTROL.test(trimmed)) refuse("a link's label is one line of text.");
  return trimmed;
}

export function checkNote(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > NOTE_LIMIT)
    refuse(`a note is at most ${String(NOTE_LIMIT)} characters.`);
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
  if (all.length > LINKS_MAX) refuse(`at most ${String(LINKS_MAX)} links.`);
  const next: Record<string, string> = { ...before.linkLabels };
  for (const [link, label] of Object.entries(labels ?? {})) {
    const stored = checkLink(link);
    if (!all.includes(stored))
      refuse(`${JSON.stringify(link)} is labelled and not one of its links.`);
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
  /** What "yes" does: DevHub's own kinds' (deny, リトライ); absent on a member's. */
  readonly recommendation?: Recommendation;
  /** Who raised it: always said, never guessed. */
  readonly origin: EscalationOrigin;
  readonly kind: EscalationKind;
  /** A `proceed`'s step (a state's `approval`). */
  readonly step?: string;
  /** A `suppress_event`'s event and subject. */
  readonly suppress?: EventSuppression;
  /** The contact agent (`--agent`): one of the task's. */
  readonly agentId?: string;
  /** What it was raised in, as DevHub found it. */
  readonly cause?: EscalationCause;
  /** A member's: held for the leader's screening (`Escalation.screening`). */
  readonly screeningBy?: string;
  /**
   * An agent's (`escalation new`, `task done`): the task's draft until its
   * raiser stops (`Escalation.draft`); `by` the raiser, absent for an
   * outside caller.
   */
  readonly draft?: { readonly by?: string };
  /** DevHub's: what it raised it on (`Escalation.condition`). */
  readonly condition?: EscalationCondition;
}

/** A recommendation, checked: refused when it is not one. */
export function checkRecommendation(
  recommendation: Recommendation | undefined,
  options: readonly string[] | undefined,
): Recommendation {
  if (recommendation === undefined || recommendation.text.trim() === "")
    refuse(
      "an escalation needs a recommendation (--recommend: what \"yes\" does), safe to carry out on its own. With no safe one the question is not ready: plan an investigation first (task new --title '調査: …' --before <task>), or split the task.",
    );
  const text = recommendation.text.trim();
  if (text.length > RECOMMENDATION_LIMIT)
    refuse(
      `a recommendation is at most ${String(RECOMMENDATION_LIMIT)} characters.`,
    );
  if (
    recommendation.option !== undefined &&
    !(options ?? []).includes(recommendation.option)
  )
    refuse(
      `--recommend-option ${JSON.stringify(recommendation.option)} is not one of the --option given.`,
    );
  // With options, "yes" is one of them: the person sees one button that
  // does what is recommended, never a separate 推奨 beside them.
  if (recommendation.option === undefined && (options ?? []).length > 0)
    refuse(
      `--recommend-option is required with --option: name which of ${(options ?? []).map((one) => JSON.stringify(one)).join(", ")} you recommend ("yes" is that option).`,
    );
  const undo = checkNote(recommendation.undo);
  if (!recommendation.reversible && undo !== undefined)
    refuse(
      "--undo says how to undo a reversible one; this one is --irreversible.",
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
 * refused on any other; an event not in `SUPPRESSIBLE_EVENTS` is refused by
 * name.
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
  if (suppress.subject.trim() === "")
    refuse("--pr names the pull request whose news to mute.");
  return { suppress: { event: suppress.event, subject: suppress.subject } };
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
    ...(request.step === undefined ? {} : { step: request.step }),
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
  };
}

/**
 * The leader's screening turn passes a report to the person: it is open
 * now. The caller (`releaseScreened` in the rules) gives a `proceed` its
 * premise.
 */
export function screenEscalation(
  escalation: Escalation,
  by: string,
  reason: string,
  now: number,
): Escalation {
  if (escalation.screening === undefined)
    refuse(`!${String(escalation.id)} is not waiting for screening.`);
  const { screening: _screening, ...rest } = escalation;
  void _screening;
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason is required: why only the person can settle this one.");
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
      `!${String(escalation.id)} is ${escalationState(escalation)}: a follow-up is a new escalation.`,
    );
  const text = checkMarkdown(markdown, "the answer");
  if (
    choice !== undefined &&
    !escalationQuickReplies(escalation).includes(choice)
  )
    refuse("The selected answer is not a quick reply on this escalation.");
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

export function escalationQuickReplies(escalation: {
  readonly question: { readonly options?: readonly string[] };
  readonly recommendation?: { readonly option?: string };
}): readonly string[] {
  const options = escalation.question.options ?? [];
  return escalation.recommendation !== undefined &&
    escalation.recommendation.option === undefined
    ? [YES_REPLY, ...options]
    : options;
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
 * A stored escalation's origin and kind, both as this DevHub knows them;
 * refused otherwise. What the board held apart before version 7 (the
 * ledger's rows to the person) became escalations with it
 * (`migrateTasksV6`).
 */
function kindOf(value: Record<string, unknown>, where: string): ReadKind {
  const origin = value["origin"];
  if (origin !== "member" && origin !== "leader" && origin !== "devhub")
    refuse(
      `${where}'s origin ${JSON.stringify(origin)} is not one (member, leader, devhub).`,
    );
  const kind = value["kind"];
  if (
    typeof kind !== "string" ||
    !(ESCALATION_KINDS as readonly string[]).includes(kind)
  )
    refuse(`${where}'s kind ${JSON.stringify(kind)} is not one.`);
  return { origin, kind: kind as EscalationKind };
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
    | "draft"
    | "screened"
    | "step"
    | "suppress"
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
    ...(isRecord(value["draft"])
      ? {
          draft:
            typeof value["draft"]["by"] === "string"
              ? { by: value["draft"]["by"] }
              : {},
        }
      : {}),
    ...(typeof value["step"] === "string" && value["step"] !== ""
      ? { step: value["step"] }
      : {}),
    ...suppressFrom(value["suppress"]),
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
  };
}

/** A `suppress_event`'s event and subject, read back; one that does not read is left out. */
function suppressFrom(value: unknown): { suppress?: EventSuppression } {
  if (!isRecord(value)) return {};
  const event = value["event"];
  const subject = value["subject"];
  if (typeof event !== "string" || !isSuppressibleEvent(event)) return {};
  if (typeof subject !== "string" || subject === "") return {};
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
  const decision = value["decision"];
  const undo = value["undo"];
  return {
    by: {
      kind,
      agentId,
      reason,
      ...(typeof decision === "string" && decision !== "" ? { decision } : {}),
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
 * (`KindCard.specials`): 「すすめてよい」 on a `proceed`, 「完了」 on a
 * `done`, 「上限回復まで待つ」 or 「閉じて開き直す」 on a `usage_limit`,
 * 「通知を止めてよい」 on a `suppress_event`, 「リトライ」 on one that offers it (`offersRetry`); undefined: none — the
 * answer is words (and a quick reply) for the leader.
 */
export function specialOf(
  escalation: Escalation,
  markdown: string,
): SpecialEffect | undefined {
  const said = markdown.trim();
  const special = (KIND_CARDS[escalation.kind].specials ?? []).find(
    (one) => one.effect !== "retry" && one.button === said,
  );
  if (special !== undefined) return special.effect;
  return said === RETRY_OPTION && offersRetry(escalation) ? "retry" : undefined;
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
  if (state === "screening") return undefined;
  if (state !== "open")
    return `${id} is ${state}: only a pending one is answered.`;
  return `${id} is on the person's board: only they answer it. Tell the member what to do meanwhile (agent send), or withdraw it if it no longer stands.`;
}

/** `#12`, `12`, `E12` or `!12`: the id it names, or undefined. */
export function parseEscalationId(text: string): number | undefined {
  const match = /^(?:!|#|e|E|esc=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}
