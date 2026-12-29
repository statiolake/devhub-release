/**
 * Escalations (`docs/orchestrator.md`, "Escalations"): **anything that asks
 * the person for a judgement** — one store, one number space (`!N`), one
 * lifecycle, whoever raises it (a task's member, the leader, `task done`,
 * DevHub) and whatever it is about.
 *
 * **The principles** ("The principles") — every kind and case below is an instance, none an
 * exception:
 *
 * 1. **Level.** What is raised for a condition — DevHub's
 *    (`Escalation.condition`: a CLI's prompt or question, a usage limit, a
 *    browser handover; an event nobody settled, a member's stop, a close
 *    held at a worktree's leftovers, `Trouble.condition`) or an agent's event (`Escalation.suppress`) — stands while it holds and
 *    goes the pass it reads false: shown, in screening, a draft or held
 *    alike, so it is never shown while false (`standsForCondition`;
 *    `ShownEscalations.closeGone`, the one rule). Closed while it still
 *    holds, the next pass raises it again. What is raised for no condition
 *    — an agent's words — goes when its member runs, and at the person's
 *    re-check (「一括再確認」); a
 *    report of what happened (an agent's report, a failure of DevHub's own)
 *    is history and stands until the person handles it.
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
 *   (「一括再確認」, `Escalations.recheck`), withdraws every shown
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
 * The kinds are `escalationKinds.ts`, what may be written in one
 * `escalationChecks.ts`, and one read back from disk `tasksStorage/`.
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import {
  type GitHubItemId,
  linkId,
  parseGitHubItemUrl,
  PULL_URL_FORM,
} from "./github.js";
import { isOneOf } from "./oneOf.js";
import {
  refuse,
  RECOMMENDATION_LIMIT,
  checkNote,
  checkOptions,
  checkTitle,
  checkMarkdown,
  checkLinks,
  type LabelledLinks,
} from "./escalationChecks.js";
import { cutTo, onOneLine } from "./cutText.js";
import { type AgentId } from "./ids.js";
import { type ReportActor, type Reported, unreleased } from "./screening.js";
import { escalationRef } from "./raised.js";
import type { Raised } from "./raised.js";
import { isRowKind, sameCondition, type Condition } from "./condition.js";
import {
  type EscalationId,
  type TaskId,
  isNumbered,
  taskId,
} from "./orchestrationIds.js";
import type { Reason } from "./refusal.js";
import { withoutPictureReference } from "./escalationVisuals.js";
import {
  type EscalationKind,
  type EventSuppression,
  type Suppressing,
  YES_REPLY,
  SUPPRESS_ONLY,
  SUPPRESS_NEEDS,
  suppressRefusal,
  escalationQuickReplies,
  KIND_CARDS,
  type SpecialEffect,
  type SpecialButton,
} from "./escalationKinds.js";
import { textLength, tooLongWords } from "./textLimits.js";

/**
 * The screener's verdicts on a member's escalation (`Escalation.screener`,
 * `SCREENER_CARDS` in `model/ruleCards.ts`): back to its raiser, straight
 * to the person, or to the leader's screening turn.
 */
export const SCREENER_VERDICTS = ["return", "master", "leader"] as const;

export type ScreenerVerdict = (typeof SCREENER_VERDICTS)[number];

/**
 * What the screener said of an agent's escalation: its verdict and its
 * one-sentence reason; `failed`: it gave none (an error, no answer, a
 * reply that did not read), `reason` saying why — a member's then goes
 * to the leader's screening as before, the leader's own to the board
 * (`screenerLine` says where).
 */
export type EscalationScreener =
  | {
      readonly at: number;
      readonly verdict: ScreenerVerdict;
      readonly reason: string;
    }
  | {
      readonly at: number;
      readonly verdict: "failed";
      readonly reason: Reason;
    };

/** One it judged. */
export type ScreenerJudgement = Exclude<
  EscalationScreener,
  { readonly verdict: "failed" }
>;

export function isScreenerVerdict(value: unknown): value is ScreenerVerdict {
  return isOneOf(SCREENER_VERDICTS, value);
}

/** Where one that has not ended stands: what `escalation list --state` takes. */
export const PENDING_STATES = ["draft", "screening", "open"] as const;
export type PendingState = (typeof PENDING_STATES)[number];

const ESCALATION_STATES = [...PENDING_STATES, "answered", "withdrawn"] as const;
export type EscalationState = (typeof ESCALATION_STATES)[number];

export function isEscalationState(value: unknown): value is EscalationState {
  return isOneOf(ESCALATION_STATES, value);
}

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

/**
 * Where an `approval`'s pull request was as it was shown to the person: a
 * head that is neither of these now is somebody else's push since
 * (`EscalationWire.pullMoved`).
 */
export interface ShownHeads {
  /** The pull request, by its id. */
  readonly pull: GitHubItemId;
  /** Its head as DevHub had last read it. */
  readonly head: string;
  /**
   * Its member's worktree's `HEAD` as its turn ended: what the member itself
   * pushed last may be read off GitHub only after the question is shown.
   * Filled in when git answers (`fillOwnHead`), the question shown
   * meanwhile. Absent, a new head may be anybody's push.
   */
  readonly own?: string;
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
  /** "Yes": the recommendation taken, which DevHub carries out as far as a rule does. */
  readonly accepted?: true;
  /**
   * Answered by DevHub's leader turn (or the router) on the person's behalf, not
   * by the person (`escalation answer`): who, why, and the decision or
   * earlier answer it rests on. Never an irreversible one, a review accepted
   * as complete, a request for a secret or a DevHub bug (`leaderTurnAnswerRefusal`); the person can see
   * it and reverse it.
   */
  readonly by?: EscalationAnsweredBy;
}

/** What the person wrote in one go: carried whole wherever their answer goes. */
export interface PersonWords {
  readonly text: string;
  /** The quick reply it is, when the person picked one of the question's options. */
  readonly option?: string;
  /**
   * Their pictures with it: the copies' paths in the escalation's folder
   * (`personPictures.ts`), sent as the message's image blocks.
   */
  readonly pictures?: readonly string[];
}

/**
 * Up to this many other open escalations are listed with an answer as they
 * are: past it, listing them all costs the leader turn more than a `quick_text`
 * run to pick from them.
 */
export const LISTED_WITHOUT_NARROWING = 5;

/** An open escalation, as an answer names another it may settle. */
export type OtherEscalation = Pick<Escalation, "id" | "taskId" | "title">;

/** Who answered for the person (`EscalationAnswer.by`). */
export interface EscalationAnsweredBy {
  readonly agentId: AgentId;
  /** Why, citing the decision or answer it rests on. */
  readonly reason: string;
  /** The undo, as the question declared it. */
  readonly undo?: string;
}

/** Shown on the board; its origin decides nothing but the way in (a member's is screened by a leader turn first). */
export interface Escalation extends Reported, LabelledLinks {
  /** A small number, shown as `!12`; unique per profile, never reused. */
  readonly id: EscalationId;
  /**
   * The task it is on: always one. What names no task (DevHub itself — no
   * usable profile, cards it cannot read — or an agent on no task) is on a
   * tracking task made for it (`Task.tracking`). Open, its task is open:
   * the task closing or dropped withdraws it.
   */
  readonly taskId: TaskId;
  readonly title: string;
  readonly question: EscalationQuestion;
  readonly createdAt: number;
  readonly answer?: EscalationAnswer;
  /** Taken back: when, and why. */
  readonly withdrawn?: {
    readonly at: number;
    readonly note?: string;
  };
  /** What "yes" means: the raiser's recommendation. */
  readonly recommendation?: Recommendation;
  /** Its kind (`KIND_CARDS`). */
  readonly kind: EscalationKind;
  /**
   * The task's draft: raised by an agent (`escalation new`, `task done`)
   * whose turn has not stopped yet — not shown, its raiser amending it
   * (`escalation edit`). The first pass that finds its raiser stopped
   * (`raisedBy` idle or gone; none: an outside caller, at once) and the task's
   * escalation slot empty makes it the task's escalation (`promoteDraft`).
   * `held`: one that was shown (or in screening), put back to the task's
   * draft because something stronger stands on its task — a trouble, or
   * a member's live request (`holdEscalation`, `model/forMaster.ts`) — kept
   * as it was, not amended, shown again by the same promotion once nothing
   * stands on the task.
   */
  readonly draft?: EscalationDraft;
  /**
   * The screener's verdict on a member's escalation, recorded once it gave
   * one (or failed): kept when it is released, withdrawn or answered, so
   * the person and the leader see how it was routed.
   */
  readonly screener?: EscalationScreener;
  /**
   * How it was sent back before and what its raiser said to that, oldest
   * first (`ScreenerReturn`): all the screener is shown of what came before,
   * never the earlier words themselves, so it still judges this text alone.
   */
  readonly returns?: readonly ScreenerReturn[];
  /**
   * The escalation summarised by the screener in its verdict's reply
   * (`model/screener.ts`): internal, never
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
   * raiser judged that words are enough for it (`escalationVisuals.ts`).
   * Shown to the master over the body.
   */
  readonly noVisualAppropriate?: true;
  /** An `approval`'s workflow step (`--step`): a state's `approval` or `exit_approval`; set exactly on that kind. */
  readonly step?: string;
  /** An `approval`'s, taken as it is first shown (`promoteDraft`); absent: the head was not known then. */
  readonly shownHeads?: ShownHeads;
  /** A `suppress_event`'s event and subject (`--event`, `--pr`). */
  readonly suppress?: EventSuppression;
  /**
   * A `suppress_event` raised while its event did not stand on the task
   * (said in `checks`, never refused): it stands for no condition, so the
   * level rule (principle 1) does not withdraw it as gone; whoever screens
   * it and the master judge it.
   */
  readonly notStanding?: true;
  /**
   * The agent it is from (or about, DevHub's): one of the task's
   * (`escalation new --agent`). Its pill is the one it shows.
   */
  readonly agentId?: AgentId;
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
   * again to another leader turn.
   */
  readonly leaderTold?: number;
  /**
   * DevHub's: the condition (or failure) it raised it on — what keeps it
   * from raising the same one again while it is open (`standsFor`).
   */
  readonly condition?: Condition;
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
   * message.
   */
  readonly words: readonly PersonWords[];
}

/** One time the screener sent an escalation back, and its raiser's reply. */
export interface ScreenerReturn {
  /** The screener's reason, in its words. */
  readonly reason: string;
  /** What the raiser said to it when raising again (`--reply`). */
  readonly reply: string;
}

/** `Escalation.draft`: whether it was shown before (`held`). */
export interface EscalationDraft {
  /**
   * Put back from the board (or screening) at `at`, under what stood on its
   * task (`model/forMaster.ts`): a trouble, or a member's live request.
   */
  readonly held?: { readonly at: number; readonly under: Raised };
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

/** Whether `one` was raised by DevHub on `condition`. */
export function raisedOn(one: Escalation, condition: Condition): boolean {
  return sameCondition(one.condition, condition);
}

/**
 * Whether `one` stands for `condition`: DevHub raised it on it, and it is
 * pending — or a draft, held under something stronger on its task
 * (`isHeld`): the same request, shown again once that is over, never
 * raised twice.
 */
export function standsFor(one: Escalation, condition: Condition): boolean {
  return isUnsettled(one) && raisedOn(one, condition);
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
  const flat = onOneLine(words);
  const end = flat.indexOf("。");
  const first = end === -1 ? flat : flat.slice(0, end);
  const cut = cutTo(first, CAUSE_WORDS_LIMIT);
  return cut === first && first.length < flat.length ? `${first} …` : cut;
}

/** `起票のきっかけ: …`, as a view and `escalation show` say it. */
export function causeWords(cause: EscalationCause): string {
  return `${cause.followUp === true ? "追跡 (" : ""}${shortCause(cause.words)}${cause.followUp === true ? " のまま)" : ""}${cause.fork === undefined ? "" : ` — リーダー (${cause.fork})`}`;
}

/** Whether the person's answer is "yes" to its recommendation. */
export function isYes(escalation: Escalation, text: string): boolean {
  const said = text.trim().toLowerCase();
  if (said === YES_REPLY.toLowerCase()) return true;
  if (/^(?:yes|y|ok|はい|うん|推奨どおり|推奨で)[。.!！]?$/u.test(said))
    return true;
  const option = escalation.recommendation?.option;
  return option !== undefined && said === option.toLowerCase();
}

export function escalationState(escalation: Escalation): EscalationState {
  if (escalation.answer !== undefined) return "answered";
  if (escalation.withdrawn !== undefined) return "withdrawn";
  if (escalation.draft !== undefined) return "draft";
  if (unreleased(escalation)) return "screening";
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
 * raiser and the member stop, `ShownEscalations.promoteDrafts`) or the leader's, never the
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
  return escalations.some(isUnsettled);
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

/** Neither answered nor withdrawn: pending, or a draft. */
export function isUnsettled(escalation: Escalation): boolean {
  return closedAt(escalation) === undefined;
}

/** What the person has been asked and is not over: pending, or held back since (`isHeld`). */
export function isAsked(escalation: Escalation): boolean {
  return isPending(escalation) || isHeld(escalation);
}

/** Whether it is read before the person sees it: by the screener, or the leader. */
export function isScreened(escalation: Escalation): boolean {
  return escalationState(escalation) === "screening";
}

/** Whether the screener is to read it first: what it hands on is the leader's to judge. */
export function awaitsScreener(escalation: Escalation): boolean {
  return isScreened(escalation) && escalation.screener === undefined;
}

export function isOpen(escalation: Escalation): boolean {
  return escalationState(escalation) === "open";
}

/** Whether a leader's turn answered it for the person: never their own judgment. */
export function answeredByLeader(
  escalation: Pick<Escalation, "answer">,
): boolean {
  return escalation.answer?.by !== undefined;
}

/** When it was closed (answered or withdrawn), or undefined while open. */
export function closedAt(escalation: Escalation): number | undefined {
  return escalation.answer?.at ?? escalation.withdrawn?.at;
}

/** Orders answered ones, the one answered last first. */
export function answeredLastFirst(a: Escalation, b: Escalation): number {
  return (b.answer?.at ?? 0) - (a.answer?.at ?? 0);
}

// --- what can happen to one ---------------------------------------------------

export interface NewEscalation
  extends Reported,
    Omit<EscalationQuestion, "at">,
    Partial<LabelledLinks>,
    Pick<
      Escalation,
      | "taskId"
      | "title"
      | "recommendation"
      | "kind"
      | "step"
      | "notStanding"
      | "agentId"
      | "cause"
      | "draft"
      | "checks"
      | "returns"
      | "noVisualAppropriate"
    > {
  readonly suppress?: Suppressing;
  /** DevHub's: what it raised it on (`Escalation.condition`). */
  readonly condition?: Condition;
}

/** A recommendation, checked: refused when it is not one. */
function checkRecommendation(
  recommendation: Recommendation | undefined,
  options: readonly string[] | undefined,
): Recommendation {
  if (recommendation === undefined || recommendation.text.trim() === "")
    refuse(
      "エスカレーションには推奨 (「はい」ですること) が要ります。単独で安全に実行できるものにしてください。安全なものがなければ問いはまだ早いので、先に調査を計画するか (task new --title '調査: …' --before <task>)、タスクを分けてください。",
    );
  const text = recommendation.text.trim();
  if (textLength(text) > RECOMMENDATION_LIMIT)
    refuse(tooLongWords("推奨", RECOMMENDATION_LIMIT));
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
 * `raw`, the task escalation `what` is on: every escalation is on one
 * (`Escalation.taskId`). One with none is a DevHub bug, never the caller's
 * mistake to refuse: thrown as such, loudly.
 */
export function requireEscalationTask(raw: unknown, what: string): TaskId {
  if (!isNumbered(raw))
    throw new Error(
      `DevHub bug: escalation ${what} is on no task (${String(raw)}). Every escalation is on a task: what names none goes on a tracking task made for it.`,
    );
  return taskId(raw);
}

/**
 * A `suppress_event`'s event and subject, checked: required on that kind,
 * refused on any other; what is no event kind is refused by name, and a
 * subject given (the event of one pull request alone) that is not the URL of one.
 */
export function checkSuppression(
  kind: EscalationKind,
  suppress: Suppressing | undefined,
): { suppress?: EventSuppression } {
  if (kind !== "suppress_event") {
    if (suppress !== undefined) refuse(SUPPRESS_ONLY);
    return {};
  }
  if (suppress === undefined) refuse(SUPPRESS_NEEDS);
  const { event } = suppress;
  if (!isRowKind(event)) refuse(suppressRefusal(event)!);
  const subject = suppress.subject.trim();
  if (subject !== "" && parseGitHubItemUrl(subject)?.kind !== "pull")
    refuse(
      `--pr ${JSON.stringify(subject)} は pull request の URL ではありません (${PULL_URL_FORM})。`,
    );
  return {
    suppress: { event, subject: subject === "" ? "" : linkId(subject) },
  };
}

/** Refused: an `approval` that names no step. */
export const STEP_NEEDED =
  "工程の承認には --step <工程> が要ります。工程の承認でなければ、ふつうの問いとして上げてください。";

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
  if (step === undefined || step.trim() === "") refuse(STEP_NEEDED);
  return { step: step.trim() };
}

/** Make an escalation, held for screening if a member raised it. */
export function createEscalation(
  id: EscalationId,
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
    taskId: requireEscalationTask(request.taskId, escalationRef(id)),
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
    ...(request.raisedBy === undefined ? {} : { raisedBy: request.raisedBy }),
    ...(request.screening === undefined
      ? {}
      : { screening: request.screening }),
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
    ...(request.returns === undefined ? {} : { returns: request.returns }),
  };
}

/**
 * The leader's screening turn passes a report to the person: it is open
 * now (`releaseScreened` in the rules gives it its kind's buttons).
 */
export function screenEscalation(
  escalation: Escalation,
  by: ReportActor,
  reason: string,
  now: number,
): Escalation {
  if (!unreleased(escalation))
    refuse(`${escalationRef(escalation.id)} は代理判断待ちではありません。`);
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason を付けてください: なぜマスターにしか決められないかです。");
  return {
    ...escalation,
    screening: { released: { at: now, by, reason: checked } },
  };
}

/**
 * The person's answer: closes it. **The window's only.** No command line
 * path reaches this (`tell/ports.ts` has no port that can).
 */
export function answerEscalation(
  escalation: Escalation,
  markdown: string,
  now: number,
  choice?: string,
): Escalation {
  if (!isPending(escalation))
    refuse(
      `${escalationRef(escalation.id)} は ${escalationState(escalation)} です。続きは新しいエスカレーションにしてください。`,
    );
  const text = checkMarkdown(markdown, "答え");
  if (
    choice !== undefined &&
    !escalationQuickReplies(escalation).includes(choice)
  )
    refuse("選んだ答えは、このエスカレーションのクイック返信にありません。");
  const option =
    choice ?? escalation.question.options?.find((one) => one === text.trim());
  const { buttonsOnly } = KIND_CARDS[escalation.kind];
  if (buttonsOnly !== undefined && text.trim() !== option)
    refuse(
      `${escalationRef(escalation.id)} の答えは記録していません。${buttonsOnly}`,
    );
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

/**
 * Pending `escalation` put back to its task's draft (`EscalationDraft.held`):
 * something stronger stands on its task (`under`: a trouble, or a
 * member's live request), and a task shows one thing at a time
 * (`model/forMaster.ts`). Kept as it was — its screening, its release, its
 * condition — and told to nobody: shown again by the draft's
 * promotion once nothing stands on the task.
 */
export function holdEscalation(
  escalation: Escalation,
  under: Raised,
  now: number,
): Escalation {
  if (!isPending(escalation))
    refuse(
      `${escalationRef(escalation.id)} は ${escalationState(escalation)} です。下書きに戻せるのは未処理のものだけです。`,
    );
  return {
    ...escalation,
    draft: { held: { at: now, under } },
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
  if (!isUnsettled(escalation))
    refuse(
      `${escalationRef(escalation.id)} はもう${escalation.answer === undefined ? "取り下げられています" : "回答済みです"}。何も変えていません。`,
    );
  const checked = checkNote(note);
  const { draft: _draft, ...rest } = escalation;
  void _draft;
  return {
    ...rest,
    withdrawn: {
      at: now,
      ...(checked === undefined ? {} : { note: checked }),
    },
  };
}

/** What of an answer the person said: a button, and words. */
export type SaidAnswer = Pick<EscalationAnswer, "option" | "markdown">;

/** What `answer` presses: its button, or the words that may be one's alone. */
export function pressedOf(answer: SaidAnswer): string {
  return answer.option ?? answer.markdown.trim();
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
  return specialButtonOf(escalation.kind, markdown)?.effect;
}

/** The special button `markdown` is, pressed alone, on an escalation of `kind`. */
function specialButtonOf(
  kind: EscalationKind,
  markdown: string,
): SpecialButton | undefined {
  const said = markdown.trim();
  return (KIND_CARDS[kind].specials ?? []).find((one) => one.button === said);
}

/**
 * Whether the person's answer to an escalation of `kind` — the button pressed
 * (`option`), their words (`markdown`) — goes to a leader:
 * every answer does but a special button
 * pressed alone, with no words of theirs beside it, whose rule DevHub
 * applied (`applied`) and which leaves a leader nothing to act on
 * (`SpecialButton.leaderActs`): DevHub's rule is all of it.
 */
export function toLeader(
  kind: EscalationKind,
  answer: SaidAnswer,
  applied: boolean,
): boolean {
  if (!applied) return true;
  const special = specialButtonOf(kind, pressedOf(answer));
  if (special === undefined || special.leaderActs) return true;
  const words = answer.markdown.trim();
  return words !== "" && words !== special.button;
}

/**
 * The person's words with the places of the pictures `names` taken out: a
 * button with pictures alone is still the button alone.
 */
export function wordsBesidePictures(
  markdown: string,
  names: readonly string[],
): string {
  return names.reduce(withoutPictureReference, markdown);
}

/**
 * Why the pictures `names` may not go with an answer to an escalation of
 * `kind`: DevHub carries it out by rule and no leader is told (`toLeader`),
 * so nobody would read them. Undefined: they may. The page asks as the
 * button is pressed, and main as the answer arrives.
 */
export function picturesUnread(
  kind: EscalationKind,
  answer: SaidAnswer,
  names: readonly string[],
): string | undefined {
  if (names.length === 0) return undefined;
  const markdown = wordsBesidePictures(answer.markdown, names);
  return toLeader(kind, { ...answer, markdown }, true)
    ? undefined
    : `「${pressedOf({ ...answer, markdown })}」は DevHub が決まったとおりに済ませるので、画像はだれにも読まれません。画像を外すか、ほかのボタンか言葉で答えてください。`;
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
  const id = escalationRef(escalation.id);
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
 * master: the leader neither answers nor releases what it raised itself.
 *
 */
export function ownScreeningRefusal(
  escalation: Escalation,
): string | undefined {
  if (escalation.origin !== "leader") return undefined;
  return `${escalationRef(escalation.id)} はリーダー自身が上げたもので、スクリーナーが読んでいます (マスターにしか決められないものだけがボードに出て、ほかは理由とともにあなたに返ります)。自分で答えたり出したりはしません: 返ってくるのを待つか、もう要らなければ escalation withdraw ${String(escalation.id)} で取り下げてください。`;
}

/** What the screener judged of an escalation; none where its turn failed. */
export function screenerJudged({
  screener,
}: Pick<Escalation, "screener">): ScreenerJudgement | undefined {
  return screener?.verdict === "failed" ? undefined : screener;
}
