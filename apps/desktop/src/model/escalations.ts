/**
 * Escalations (`docs/orchestrator.md`, "Escalations"): **anything that asks the
 * person for a judgement** — one store, one number space (`!N`), one lifecycle,
 * whoever raises it and whatever it is about. Every kind and case is an
 * instance of the five principles there ("The principles"), none an exception.
 *
 * The kinds are `escalationKinds.ts`, what may be written in one
 * `escalationChecks.ts`, and one read back from disk `tasksStorage/`.
 *
 * Pure: no clock (every operation is handed `now`), no I/O. The store that
 * keeps them on disk, with their tasks, is `main/orchestrator/taskStore.ts`.
 */

import type { EscalationNumber, TaskNumber } from "./orchestrationNumbers.js";
import {
  BACK_TO_LEADER,
  BOARD_IS_THE_MASTERS,
  LEADERS_SCREENED,
} from "./ruleCards.js";
import {
  type GitHubItemId,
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
import { isId, type AgentId, type EscalationId, type TaskId } from "./ids.js";
import { type ReportActor, type Reported, unreleased } from "./screening.js";
import { escalationRef, type Raised } from "./raised.js";
import { sameCondition, type Condition } from "./condition.js";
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
  suppressionOf,
  escalationQuickReplies,
  KIND_CARDS,
  type SpecialEffect,
  type SpecialButton,
} from "./escalationKinds.js";
import { textLength, tooLongWords } from "./textLimits.js";

export const NOT_IN_SCREENING = "代理判断待ちではありません";

/**
 * Of an agent's escalation (`SCREENER_CARDS` in `model/ruleCards.ts`): back to
 * its raiser, straight to the person, or to the leader's screening turn.
 */
export const SCREENER_VERDICTS = ["return", "master", "leader"] as const;

export type ScreenerVerdict = (typeof SCREENER_VERDICTS)[number];

/**
 * `reason`: one sentence. `failed`: it gave none (an error, no answer, a reply
 * that did not read), with why; where it goes then, `screenerLine` says.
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

export type ScreenerJudgement = Exclude<
  EscalationScreener,
  { readonly verdict: "failed" }
>;

export function isScreenerVerdict(value: unknown): value is ScreenerVerdict {
  return isOneOf(SCREENER_VERDICTS, value);
}

/** Of one that has not ended: what `escalation list --state` takes. */
export const PENDING_STATES = ["draft", "screening", "open"] as const;
export type PendingState = (typeof PENDING_STATES)[number];

const ESCALATION_STATES = [...PENDING_STATES, "answered", "withdrawn"] as const;
export type EscalationState = (typeof ESCALATION_STATES)[number];

export function isEscalationState(value: unknown): value is EscalationState {
  return isOneOf(ESCALATION_STATES, value);
}

export interface Recommendation {
  readonly text: string;
  /** The quick reply it is, when the question has options. */
  readonly option?: string;
  /** Whether what "yes" does can be undone. */
  readonly reversible: boolean;
  readonly undo?: string;
}

/**
 * As it was shown to the person: a head that is neither of these now is
 * somebody else's push since (`EscalationWire.pullMoved`).
 */
export interface ShownHeads {
  readonly pull: GitHubItemId;
  /** Its head as DevHub had last read it. */
  readonly head: string;
  /**
   * Its member's worktree's `HEAD` as its turn ended: what the member itself
   * pushed last may be read off GitHub only after the question is shown, or git
   * answer after it (`fillOwnHead`). Absent, a new head may be anybody's push.
   */
  readonly own?: string;
}

export interface EscalationQuestion {
  readonly markdown: string;
  /** Ms since the epoch. */
  readonly at: number;
  readonly options?: readonly string[];
}

export interface EscalationAnswer {
  readonly markdown: string;
  readonly at: number;
  /** The quick reply it is, when the person picked one. */
  readonly option?: string;
  /** The option was picked by its button, not typed. */
  readonly quickReply?: true;
  readonly accepted?: true;
  /**
   * Answered by DevHub's leader turn (or the router) for the person, never one
   * of what it may not (`leaderTurnAnswerRefusal`); the person can see it and
   * reverse it.
   */
  readonly by?: EscalationAnsweredBy;
}

export interface PersonWords {
  readonly text: string;
  readonly option?: string;
  /** Their pictures' copies, by path (`personPictures.ts`). */
  readonly pictures?: readonly string[];
}

/**
 * Up to this many other open escalations are listed with an answer as they are:
 * past it, listing them all costs the leader turn more than a `quick_text` run
 * to pick from them.
 */
export const LISTED_WITHOUT_NARROWING = 5;

/** An open escalation that an answer to another may settle. */
export interface OtherEscalation
  extends Pick<Escalation, "id" | "number" | "taskId" | "title"> {
  readonly taskNumber: TaskNumber;
}

export interface EscalationAnsweredBy {
  readonly agentId: AgentId;
  /** Citing the decision or answer it rests on. */
  readonly reason: string;
  readonly undo?: string;
}

/** Its origin decides nothing but the way in. */
export interface Escalation extends Reported, LabelledLinks {
  readonly id: EscalationId;
  /** Shown as `!12`; never reused. */
  readonly number: EscalationNumber;
  /**
   * What names no task (DevHub itself — no usable profile, cards it cannot read
   * — or an agent on no task) is on a tracking task made for it
   * (`Task.tracking`). Open, its task is open: the task closing or dropped
   * withdraws it.
   */
  readonly taskId: TaskId;
  readonly title: string;
  readonly question: EscalationQuestion;
  readonly createdAt: number;
  readonly answer?: EscalationAnswer;
  readonly withdrawn?: {
    readonly at: number;
    readonly note?: string;
  };
  readonly recommendation?: Recommendation;
  readonly kind: EscalationKind;
  /** Not shown yet (`docs/orchestrator.md`, "Raising one: a draft"). */
  readonly draft?: EscalationDraft;
  /**
   * Kept when it is released, withdrawn or answered, so the person and the
   * leader see how it was routed.
   */
  readonly screener?: EscalationScreener;
  /** Oldest first. */
  readonly returns?: readonly ScreenerReturn[];
  /**
   * By the screener (`model/screener.ts`), for the main leader's copy of the
   * answer (`LeaderCopy`): never shown to the person.
   */
  readonly summary?: string;
  /**
   * What DevHub noticed when it was raised and took it anyway, in words (a step
   * that is no approval of its workflow, a link that leads nowhere, a task
   * already done, an event not standing), put to whoever screens it with the
   * pre-checks (`model/escalationBrief.ts`): never a refusal.
   */
  readonly checks?: readonly string[];
  /** Its raiser judged that words are enough for its body (`NO_VISUAL_FLAG`). */
  readonly noVisualAppropriate?: true;
  /** Set exactly on an `approval`: a state's `approval` or `exit_approval`. */
  readonly step?: string;
  readonly shownHeads?: ShownHeads;
  readonly suppress?: EventSuppression;
  /**
   * A `suppress_event` raised while its event did not stand on the task (said
   * in `checks`): it stands for no condition, so it is not withdrawn as gone
   * (`docs/orchestrator.md`, "The principles", 1).
   */
  readonly notStanding?: true;
  /**
   * The agent it is from (or about, DevHub's): one of the task's (`escalation
   * new --agent`). Its pill is the one it shows.
   */
  readonly agentId?: AgentId;
  readonly cause?: EscalationCause;
  /**
   * Owed to the main leader and not delivered yet: kept here until it goes, so
   * a restart meanwhile still delivers it.
   */
  readonly leaderCopy?: LeaderCopy;
  /**
   * When the main leader got the master's answer to it: its copy, or the
   * answer's delivery itself when the main leader carried it. Set, no copy goes
   * to it again.
   */
  readonly leaderTold?: number;
  /**
   * DevHub's: the condition (or failure) it raised it on, which keeps it from
   * raising the same one again while it is open (`standsFor`).
   */
  readonly condition?: Condition;
}

export interface LeaderCopy {
  /** What the main leader is to do with the answer, in a sentence. */
  readonly who: string;
  /** The master's, quoted after the summary as theirs. */
  readonly words: readonly PersonWords[];
}

export interface ScreenerReturn {
  /** The screener's, in its words. */
  readonly reason: string;
  /** Its raiser's, when raising again (`--reply`). */
  readonly reply: string;
}

export interface EscalationDraft {
  /**
   * It was shown (or in screening) before, and put back at `at` under what
   * stood on its task (`model/forMaster.ts`).
   */
  readonly held?: { readonly at: number; readonly under: Raised };
}

/**
 * Whether it is ruled by what it is about (`docs/orchestrator.md`, "The
 * principles", 1): DevHub's, raised on a condition, or an agent's asking to
 * mute an event. One that stands for none — an agent's words, which nothing can
 * read again — goes when its member runs (the agent moved on: what it asked may
 * no longer be what it needs) and at the person's re-check.
 */
export function standsForCondition(
  one: Pick<Escalation, "condition" | "suppress">,
): boolean {
  return one.condition !== undefined || one.suppress !== undefined;
}

export function raisedOn(one: Escalation, condition: Condition): boolean {
  return sameCondition(one.condition, condition);
}

export function standsFor(one: Escalation, condition: Condition): boolean {
  return isUnsettled(one) && raisedOn(one, condition);
}

/**
 * Recorded by DevHub when an escalation is made, never declared by the
 * orchestrator: the delivery the fork that raised it was handling, or, raised
 * by the router itself, what was last delivered to it (else the person's
 * conversation with it). Absent when it cannot be told (a member's, DevHub's
 * own); never a guess.
 */
export interface EscalationCause {
  /** The event or state types (`gate.check`, `task.notice`), or `router`. */
  readonly kinds: readonly string[];
  /** As a line says it: `gate.check (gate 5 「Bob の承認」)`. */
  readonly words: string;
  /** The fork that raised it: `fork-12`. */
  readonly fork?: string;
  /** Raised in the follow-up to a state still holding. */
  readonly followUp?: true;
}

/** The most of a cause's `words` that a line says. */
export const CAUSE_WORDS_LIMIT = 160;

/**
 * On one line: a delivery's own text (a custom event's whole prompt, hundreds
 * of characters) is cut at its first sentence; `…` where it was cut.
 */
function shortCause(words: string): string {
  const flat = onOneLine(words);
  const end = flat.indexOf("。");
  const first = end === -1 ? flat : flat.slice(0, end);
  const cut = cutTo(first, CAUSE_WORDS_LIMIT);
  return cut === first && first.length < flat.length ? `${first} …` : cut;
}

/** As `escalation list` and `escalation show` head it. */
export const causeLine = (cause: EscalationCause): string =>
  `起票のきっかけ: ${causeWords(cause)}`;

export function causeWords(cause: EscalationCause): string {
  return `${cause.followUp === true ? "追跡 (" : ""}${shortCause(cause.words)}${cause.followUp === true ? " のまま)" : ""}${cause.fork === undefined ? "" : ` — リーダー (${cause.fork})`}`;
}

/** Whether `text` says yes to the recommendation. */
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

export function isPending(escalation: Escalation): boolean {
  const state = escalationState(escalation);
  return state === "open" || state === "screening";
}

/**
 * The one fact every "has the member escalated?" reads: the loop's
 * `no_progress`, an event on its way, the notices' pending.
 *
 * A draft counts: its raiser has said its part, and the next move is DevHub's
 * (showing it once its raiser and the member stop,
 * `ShownEscalations.promoteDrafts`) or the leader's, never the member's — a
 * member told `no_progress` over its own `task done` waits on nothing.
 *
 * One the screener sends back is withdrawn, so it does not count: the return is
 * a delivery to the member (it works on it, or its run waits behind
 * `max_running`), and once its turn ends without raising again the ordinary nag
 * applies.
 */
export function escalatedOn(escalations: readonly Escalation[]): boolean {
  return escalations.some(isUnsettled);
}

/** Not shown, not closed. */
export function isDraft(escalation: Escalation): boolean {
  return escalationState(escalation) === "draft";
}

/** One that was shown before (`EscalationDraft.held`). */
export function isHeld(escalation: Escalation): boolean {
  return isDraft(escalation) && escalation.draft?.held !== undefined;
}

/** Pending, or a draft. */
export function isUnsettled(escalation: Escalation): boolean {
  return closedAt(escalation) === undefined;
}

/** What the person has been asked and is not over: pending, or held back since. */
export function isAsked(escalation: Escalation): boolean {
  return isPending(escalation) || isHeld(escalation);
}

/** Read before the person sees it: by the screener, or the leader. */
export function isScreened(escalation: Escalation): boolean {
  return escalationState(escalation) === "screening";
}

/** The screener reads it first: what it hands on is the leader's to judge. */
export function awaitsScreener(escalation: Escalation): boolean {
  return isScreened(escalation) && escalation.screener === undefined;
}

export function isOpen(escalation: Escalation): boolean {
  return escalationState(escalation) === "open";
}

export function answeredByLeader(
  escalation: Pick<Escalation, "answer">,
): boolean {
  return escalation.answer?.by !== undefined;
}

/** Answered or withdrawn. Undefined: it is not over. */
export function closedAt(escalation: Escalation): number | undefined {
  return escalation.answer?.at ?? escalation.withdrawn?.at;
}

/** The one answered last first. */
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
  readonly condition?: Condition;
}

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
 * One with none is a DevHub bug, never the caller's mistake to refuse: thrown
 * as such, loudly.
 */
export function requireEscalationTask(raw: unknown, what: string): TaskId {
  if (!isId<TaskId>(raw))
    throw new Error(
      `DevHub bug: escalation ${what} is on no task (${String(raw)}). Every escalation is on a task: what names none goes on a tracking task made for it.`,
    );
  return raw;
}

/**
 * Required on a `suppress_event`, refused on any other. A subject: the event of
 * one pull request alone, by its URL.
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
  const unknown = suppressRefusal(suppress.event);
  if (unknown !== undefined) refuse(unknown);
  const subject = suppress.subject.trim();
  if (subject !== "" && parseGitHubItemUrl(subject)?.kind !== "pull")
    refuse(
      `--pr ${JSON.stringify(subject)} は pull request の URL ではありません (${PULL_URL_FORM})。`,
    );
  return { suppress: suppressionOf(suppress.event, subject)! };
}

/** What is raised that is no step's approval. */
export const PLAIN_QUESTION = "ふつうの問いとして上げてください。";

/** Refused: an `approval` that names no step. */
export const STEP_NEEDED = `工程の承認には --step <工程> が要ります。工程の承認でなければ、${PLAIN_QUESTION}`;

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

export function createEscalation(
  id: EscalationId,
  number: EscalationNumber,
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
    number,
    taskId: requireEscalationTask(request.taskId, escalationRef(number)),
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

/** Without its kind's buttons: `releaseScreened` gives it those. */
export function screenEscalation(
  escalation: Escalation,
  by: ReportActor,
  reason: string,
  now: number,
): Escalation {
  if (!unreleased(escalation))
    refuse(`${escalationRef(escalation.number)} は${NOT_IN_SCREENING}。`);
  const checked = checkNote(reason);
  if (checked === undefined)
    refuse("--reason を付けてください: なぜマスターにしか決められないかです。");
  return {
    ...escalation,
    screening: { released: { at: now, by, reason: checked } },
  };
}

/**
 * The person's answer: closes it. **The window's, and a leader turn's in
 * screening.** No command line path reaches this for one on the board
 * (`leaderTurnAnswerRefusal`).
 */
export function answerEscalation(
  escalation: Escalation,
  markdown: string,
  now: number,
  choice?: string,
): Escalation {
  if (!isPending(escalation))
    refuse(
      `${escalationRef(escalation.number)} は ${escalationState(escalation)} です。続きは新しいエスカレーションにしてください。`,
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
      `${escalationRef(escalation.number)} の答えは記録していません。${buttonsOnly}`,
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
 * Put back to its task's draft under what is stronger there. Kept as it was —
 * its screening, its release, its condition — and told to nobody: shown again
 * by the draft's promotion once nothing stands on the task.
 */
export function holdEscalation(
  escalation: Escalation,
  under: Raised,
  now: number,
): Escalation {
  if (!isPending(escalation))
    refuse(
      `${escalationRef(escalation.number)} は ${escalationState(escalation)} です。下書きに戻せるのは未処理のものだけです。`,
    );
  return {
    ...escalation,
    draft: { held: { at: now, under } },
  };
}

/** The note on an escalation withdrawn with its task (closed or dropped). */
export const TASK_CLOSED_NOTE = "タスクが閉じたので取り下げ";

export function withdrawEscalation(
  escalation: Escalation,
  note: string | undefined,
  now: number,
): Escalation {
  if (!isUnsettled(escalation))
    refuse(
      `${escalationRef(escalation.number)} はもう${escalation.answer === undefined ? "取り下げられています" : "回答済みです"}。何も変えていません。`,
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

export type SaidAnswer = Pick<EscalationAnswer, "option" | "markdown">;

/** Its button, or the words that may be one's alone. */
export function pressedOf(answer: SaidAnswer): string {
  return answer.option ?? answer.markdown.trim();
}

/** Undefined: none — the answer is words (and a quick reply) for the leader. */
export function specialOf(
  escalation: Escalation,
  markdown: string,
): SpecialEffect | undefined {
  return specialButtonOf(escalation.kind, markdown)?.effect;
}

/** The special button that `markdown` is, pressed alone. */
function specialButtonOf(
  kind: EscalationKind,
  markdown: string,
): SpecialButton | undefined {
  const said = markdown.trim();
  return (KIND_CARDS[kind].specials ?? []).find((one) => one.button === said);
}

/**
 * `docs/orchestrator.md`, "What reaches the main leader". `applied`: DevHub did
 * the button's rule.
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

/** A button with pictures alone is still the button alone. */
export function wordsBesidePictures(
  markdown: string,
  names: readonly string[],
): string {
  return names.reduce(withoutPictureReference, markdown);
}

/**
 * No leader is told of such an answer (`toLeader`), so nobody would read them.
 * Undefined: they may go with it. The page asks as the button is pressed, and
 * main as the answer arrives.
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

export const MEANWHILE =
  "それまでにすることをメンバーに伝えてください (agent send)。";

/**
 * Undefined: it may. Enforced in the service, not only in the charter
 * (`docs/orchestrator.md`, "The person's answer, and the leader's"): the leader
 * answers what waits for its screening, and nothing on the board.
 */
export function leaderTurnAnswerRefusal(
  escalation: Escalation,
): string | undefined {
  const id = escalationRef(escalation.number);
  const state = escalationState(escalation);
  if (state === "screening") return ownScreeningRefusal(escalation);
  if (state !== "open")
    return `${id} は ${state} です。答えられるのは未処理のものだけです。`;
  return `${id} はマスターのボードにあります。${BOARD_IS_THE_MASTERS}${MEANWHILE}もう成り立たないなら、取り下げてください。`;
}

/**
 * Undefined: it may. The leader's own (an outside caller's among them) is the
 * screener's to read on its way to the master: the leader neither answers nor
 * releases what it raised itself.
 */
export function ownScreeningRefusal(
  escalation: Escalation,
): string | undefined {
  if (escalation.origin !== "leader") return undefined;
  return `${escalationRef(escalation.number)} はリーダー自身が上げたもので、いまスクリーナーが見ています (${LEADERS_SCREENED}。${BACK_TO_LEADER})。自分で答えたり出したりはしません: 返ってくるのを待つか、もう要らなければ escalation withdraw ${String(escalation.number)} で取り下げてください。`;
}

export function screenerJudged({
  screener,
}: Pick<Escalation, "screener">): ScreenerJudgement | undefined {
  return screener?.verdict === "failed" ? undefined : screener;
}
